import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import {
  ChangeSubscriptionPlanInput,
  CreateSubscriptionInput,
  CurrentUser,
  Plan,
  RejectSubscriptionInput,
  Subscription,
} from '../entities/subscription';
import { PaymentTransaction } from '../entities/payment';
import { Transaction } from '../entities/transaction';
import {
  SubscriptionApprovedEvent,
  SubscriptionRejectedEvent,
} from '../entities/subscriptionEvent';
import { RejectionReason } from '../enum';
import { SubscriptionRepository } from '../repository/subscription';
import { RabbitMQService } from '../utils/rabbitmqUtils';
import { RedisService } from '../utils/redisUtils';
import { MedusaPlanService } from './medusaPlan';
import { PaymentService } from './payment';
import { TransactionService } from './transaction';

const CACHE_TTL_SECONDS = 60;
const REJECTION_REASONS: RejectionReason[] = [
  'INVALID_RECEIPT',
  'AMOUNT_MISMATCH',
  'DUPLICATE_RECEIPT',
  'SUSPECTED_FRAUD',
];

export interface AdminSubscriptionDetail {
  subscription: Subscription;
  plan: Plan;
  payment?: PaymentTransaction;
}

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);

  constructor(
    private readonly subscriptionRepository: SubscriptionRepository,
    private readonly redisService: RedisService,
    private readonly medusaPlanService: MedusaPlanService,
    private readonly transactionService: TransactionService,
    private readonly paymentService: PaymentService,
    private readonly rabbitMQService: RabbitMQService,
  ) {}

  async getPlans(user: CurrentUser, publishableKey?: string): Promise<Plan[]> {
    return this.medusaPlanService.getPlans(
      user,
      this.requirePublishableKey(publishableKey),
    );
  }

  async getPlan(
    planId: string,
    user?: CurrentUser,
    publishableKey?: string,
  ): Promise<Plan> {
    return this.medusaPlanService.getPlan(
      planId,
      this.requirePublishableKey(publishableKey),
      user,
    );
  }

  async createSubscription(
    user: CurrentUser,
    input: CreateSubscriptionInput,
    publishableKey?: string,
  ): Promise<Subscription> {
    const plan = await this.getPlan(input.planId, user, publishableKey);

    const subscription = await this.subscriptionRepository.createSubscription({
      userId: user.id,
      userRole: user.role,
      planId: plan.id,
      tier: plan.tier,
    });

    const transaction =
      await this.transactionService.createSubscriptionTransaction({
        subscriptionId: subscription.id,
        userId: user.id,
        planId: plan.id,
        amount: plan.price,
        currency: plan.currency ?? 'USD',
      });

    const linkedSubscription =
      await this.subscriptionRepository.updateSubscriptionTransactionId(
        subscription.id,
        transaction.id,
      );

    return linkedSubscription ?? subscription;
  }

  async changeSubscriptionPlan(
    user: CurrentUser,
    subscriptionId: string,
    input: ChangeSubscriptionPlanInput,
    publishableKey?: string,
  ): Promise<Subscription> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    const subscription = await this.getOwnedSubscription(user, subscriptionId);
    if (subscription.status !== 'DRAFT') {
      throw new BadRequestException(
        'Plan can only be changed before payment is submitted',
      );
    }

    const plan = await this.getPlan(input.planId, user, publishableKey);
    const updated = await this.subscriptionRepository.updateSubscriptionPlan(
      subscriptionId,
      plan.id,
      plan.tier,
    );

    if (!updated) {
      throw new NotFoundException(
        `Subscription with id ${subscriptionId} not found`,
      );
    }

    await this.redisService.del(this.subscriptionCacheKey(subscriptionId));
    return updated;
  }

  async getCurrentSubscription(
    user: CurrentUser,
    publishableKey?: string,
  ): Promise<Subscription & { qrImage?: string; deepLink?: string }> {
    const subscription =
      await this.subscriptionRepository.findLatestSubscriptionForUser(user.id);

    if (!subscription) {
      throw new NotFoundException('Current subscription not found');
    }

    const plan = await this.getPlan(subscription.planId, user, publishableKey);

    return {
      ...subscription,
      qrImage: plan.qrImage,
      deepLink: plan.deepLink,
    };
  }

  async listAdminSubscriptions(
    status?: Subscription['status'],
  ): Promise<Subscription[]> {
    return this.subscriptionRepository.findSubscriptionsByStatus(status);
  }

  async getAdminSubscriptionDetail(
    subscriptionId: string,
    publishableKey?: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    const subscription = await this.getSubscription(subscriptionId);
    const plan = await this.getPlan(
      subscription.planId,
      undefined,
      publishableKey,
    );
    const payment = await this.paymentService.findLatestPaymentForSubscription(
      subscription.id,
    );

    return { subscription, plan, payment };
  }

  async approveSubscription(
    adminId: string,
    subscriptionId: string,
    publishableKey?: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    const detail = await this.getAdminSubscriptionDetail(
      subscriptionId,
      publishableKey,
    );
    if (detail.subscription.status !== 'PENDING') {
      throw new BadRequestException(
        'Only pending subscriptions can be approved',
      );
    }

    if (!detail.payment) {
      throw new BadRequestException('Pending payment transaction not found');
    }

    const now = new Date();
    let updatedTransaction: Transaction | undefined;
    if (detail.subscription.transactionId) {
      updatedTransaction =
        await this.transactionService.updateTransactionStatus(
          detail.subscription.transactionId,
          'SUCCESS',
          now,
        );
    } else {
      this.logger.warn(
        `transactions row not found for subscriptionId=${detail.subscription.id}; skipping transaction sync`,
      );
    }

    const activeSubscription =
      await this.subscriptionRepository.updateSubscriptionStatus(
        detail.subscription.id,
        {
          status: 'ACTIVE',
          state: 'APPROVED',
          approvedBy: adminId,
          approvedAt: now,
          tokenBalance: detail.plan.tokenCredit || undefined,
          rejectionReason: undefined,
          startAt: now,
          expAt: this.calculateExpiration(now, detail.plan.billingCycle),
          transactionHash: updatedTransaction?.transactionHash,
        },
      );

    const payment = await this.paymentService.updatePaymentStatus(
      detail.payment.id,
      'SUCCESS',
      now,
    );

    if (!activeSubscription || !payment) {
      throw new NotFoundException('Subscription or payment was not found');
    }

    await this.redisService.del(
      this.subscriptionCacheKey(activeSubscription.id),
    );

    this.publishApproved(activeSubscription, detail.plan, updatedTransaction);
    return { subscription: activeSubscription, plan: detail.plan, payment };
  }

  async rejectSubscription(
    adminId: string,
    subscriptionId: string,
    input: RejectSubscriptionInput,
    publishableKey?: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    if (!REJECTION_REASONS.includes(input.reason)) {
      throw new BadRequestException(
        `reason must be one of: ${REJECTION_REASONS.join(', ')}`,
      );
    }

    const detail = await this.getAdminSubscriptionDetail(
      subscriptionId,
      publishableKey,
    );
    if (detail.subscription.status !== 'PENDING') {
      throw new BadRequestException(
        'Only pending subscriptions can be rejected',
      );
    }

    if (detail.subscription.transactionId) {
      await this.transactionService.updateTransactionStatus(
        detail.subscription.transactionId,
        'FAILED',
      );
    } else {
      this.logger.warn(
        `transactions row not found for subscriptionId=${detail.subscription.id}; skipping transaction sync`,
      );
    }

    const rejectedSubscription =
      await this.subscriptionRepository.updateSubscriptionStatus(
        detail.subscription.id,
        {
          status: 'REJECTED',
          state: 'REJECTED',
          approvedBy: adminId,
          approvedAt: new Date(),
          rejectionReason: input.reason,
        },
      );

    const payment = detail.payment
      ? await this.paymentService.updatePaymentStatus(
          detail.payment.id,
          'FAILED',
        )
      : undefined;

    if (!rejectedSubscription) {
      throw new NotFoundException(
        `Subscription with id ${detail.subscription.id} not found`,
      );
    }

    await this.redisService.del(
      this.subscriptionCacheKey(rejectedSubscription.id),
    );

    this.publishRejected(rejectedSubscription, detail.plan, payment);

    return {
      subscription: rejectedSubscription,
      plan: detail.plan,
      payment,
    };
  }

  private async getOwnedSubscription(
    user: CurrentUser,
    subscriptionId: string,
  ): Promise<Subscription> {
    const subscription = await this.getSubscription(subscriptionId);
    if (subscription.userId !== user.id) {
      throw new ForbiddenException('Subscription belongs to another user');
    }

    return subscription;
  }

  private async getSubscription(subscriptionId: string): Promise<Subscription> {
    const cached = await this.redisService.get<Subscription>(
      this.subscriptionCacheKey(subscriptionId),
    );
    if (cached) {
      return cached;
    }

    const subscription =
      await this.subscriptionRepository.findSubscriptionById(subscriptionId);

    if (!subscription) {
      throw new NotFoundException(
        `Subscription with id ${subscriptionId} not found`,
      );
    }

    await this.redisService.set(
      this.subscriptionCacheKey(subscriptionId),
      subscription,
      CACHE_TTL_SECONDS,
    );

    return subscription;
  }

  private calculateExpiration(startAt: Date, billingCycle: string): Date {
    const expAt = new Date(startAt);
    if (billingCycle === 'YEARLY') {
      expAt.setFullYear(expAt.getFullYear() + 1);
      return expAt;
    }

    expAt.setMonth(expAt.getMonth() + 1);
    return expAt;
  }

  private publishApproved(
    subscription: Subscription,
    plan: Plan,
    transaction: Transaction | undefined,
  ): void {
    if (!transaction) {
      this.logger.warn(
        `Skipping subscription.approved publish for subscriptionId=${subscription.id}: no transaction to report`,
      );
      return;
    }

    if (!subscription.startAt || !subscription.expAt) {
      this.logger.warn(
        `Skipping subscription.approved publish for subscriptionId=${subscription.id}: missing startAt/expAt`,
      );
      return;
    }

    const event: SubscriptionApprovedEvent = {
      eventType: 'subscription.approved',
      eventId: randomUUID(),
      subscriptionId: subscription.id,
      userId: subscription.userId,
      planId: subscription.planId,
      tier: subscription.tier,
      state: subscription.state,
      amount: transaction.amount,
      currency: transaction.currency,
      transactionId: transaction.id,
      transactionHash: transaction.transactionHash,
      startAt: subscription.startAt,
      expAt: subscription.expAt,
      approvedBy: subscription.approvedBy ?? '',
      approvedAt: subscription.approvedAt ?? new Date().toISOString(),
      tokensGranted: plan.tokenCredit,
    };

    this.rabbitMQService.publish(event.eventType, event);
  }

  private publishRejected(
    subscription: Subscription,
    plan: Plan,
    payment: PaymentTransaction | undefined,
  ): void {
    if (!payment) {
      this.logger.warn(
        `Skipping subscription.rejected publish for subscriptionId=${subscription.id}: no payment record`,
      );
      return;
    }

    const event: SubscriptionRejectedEvent = {
      eventType: 'subscription.rejected',
      eventId: randomUUID(),
      subscriptionId: subscription.id,
      userId: subscription.userId,
      planId: subscription.planId,
      tier: subscription.tier,
      state: subscription.state,
      amount: payment.amount,
      currency: payment.currency,
      rejectionReason: subscription.rejectionReason ?? 'UNKNOWN',
      rejectedBy: subscription.approvedBy ?? '',
      rejectedAt: subscription.approvedAt ?? new Date().toISOString(),
    };

    this.rabbitMQService.publish(event.eventType, event);
    this.logger.log(
      `subscription.rejected published subscriptionId=${subscription.id} userId=${subscription.userId} reason=${event.rejectionReason}`,
    );
  }

  private assertObjectId(value: string, field: string): void {
    if (!ObjectId.isValid(value)) {
      throw new BadRequestException(`${field} must be a valid ObjectId`);
    }
  }

  private requirePublishableKey(publishableKey?: string): string {
    const resolved =
      publishableKey?.trim() || process.env.MEDUSA_PUBLISHABLE_API_KEY?.trim();

    if (!resolved) {
      throw new BadRequestException(
        'x-publishable-api-key header is required (or set MEDUSA_PUBLISHABLE_API_KEY in env)',
      );
    }

    return resolved;
  }

  private subscriptionCacheKey(id: string): string {
    return `subscription:${id}`;
  }
}
