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
  ChangeSubscriptionPlanDto,
  CreateSubscriptionDto,
  CurrentUserDto,
  PlanDto,
  RejectSubscriptionDto,
  SubscriptionDto,
  PaymentTransactionDto,
  TransactionDto,
  SubscriptionApprovedEventDto,
  SubscriptionExpiredEventDto,
} from '../dto';
import { RejectionReason } from '../enum';
import { SubscriptionRepository } from '../repository/subscription';
import { RabbitMQService } from '../utils/rabbitmqUtils';
import { RedisService } from '../utils/redisUtils';
import { OneSignalService } from '../utils/oneSignalUtils';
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
  subscription: SubscriptionDto;
  plan: PlanDto;
  payment?: PaymentTransactionDto;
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
    private readonly oneSignalService: OneSignalService,
  ) {}

  async getPlans(
    user: CurrentUserDto | undefined,
    publishableKey?: string,
  ): Promise<PlanDto[]> {
    return this.medusaPlanService.getPlans(
      user,
      this.requirePublishableKey(publishableKey),
    );
  }

  async getPlan(
    planId: string,
    user?: CurrentUserDto,
    publishableKey?: string,
  ): Promise<PlanDto> {
    return this.medusaPlanService.getPlan(
      planId,
      this.requirePublishableKey(publishableKey),
      user,
    );
  }

  async createSubscription(
    user: CurrentUserDto,
    input: CreateSubscriptionDto,
    publishableKey?: string,
  ): Promise<SubscriptionDto> {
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
    user: CurrentUserDto,
    subscriptionId: string,
    input: ChangeSubscriptionPlanDto,
    publishableKey?: string,
  ): Promise<SubscriptionDto> {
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
    user: CurrentUserDto,
    publishableKey?: string,
  ): Promise<SubscriptionDto & { qrImage?: string; deepLink?: string }> {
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
    status?: SubscriptionDto['status'],
  ): Promise<SubscriptionDto[]> {
    return this.subscriptionRepository.findSubscriptionsByStatus(status);
  }

  async getAdminSubscriptionDetail(
    subscriptionId: string,
    publishableKey?: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    const subscription = await this.getSubscription(subscriptionId);
    const [plan, payment] = await Promise.all([
      this.getPlan(subscription.planId, undefined, publishableKey),
      this.paymentService.findLatestPaymentForSubscription(subscription.id),
    ]);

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

    // Independent of the subscription status update below - runs concurrently.
    const paymentUpdatePromise = this.paymentService.updatePaymentStatus(
      detail.payment.id,
      'SUCCESS',
      now,
    );

    let updatedTransaction: TransactionDto | undefined;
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

    const [activeSubscription, payment] = await Promise.all([
      this.subscriptionRepository.updateSubscriptionStatus(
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
      ),
      paymentUpdatePromise,
    ]);

    if (!activeSubscription || !payment) {
      throw new NotFoundException('Subscription or payment was not found');
    }

    await this.redisService.del(
      this.subscriptionCacheKey(activeSubscription.id),
    );

    this.publishApproved(activeSubscription, detail.plan, updatedTransaction);
    void this.oneSignalService.notify({
      externalUserId: activeSubscription.userId,
      heading: 'Payment approved',
      content: `Your payment has already been approved by admin. Your ${detail.plan.tier} plan is now active.`,
      data: {
        type: 'subscription_status',
        status: 'APPROVED',
        subscriptionId: activeSubscription.id,
        tier: detail.plan.tier,
      },
    });

    return { subscription: activeSubscription, plan: detail.plan, payment };
  }

  async rejectSubscription(
    adminId: string,
    subscriptionId: string,
    input: RejectSubscriptionDto,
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

    if (!detail.subscription.transactionId) {
      this.logger.warn(
        `transactions row not found for subscriptionId=${detail.subscription.id}; skipping transaction sync`,
      );
    }

    // All three writes below are independent - different documents, no
    // data dependency - so they run concurrently instead of sequentially.
    const transactionId = detail.subscription.transactionId;
    const transactionUpdatePromise: Promise<TransactionDto | undefined> =
      transactionId
        ? this.transactionService.updateTransactionStatus(
            transactionId,
            'FAILED',
          )
        : Promise.resolve<TransactionDto | undefined>(undefined);

    const subscriptionUpdatePromise =
      this.subscriptionRepository.updateSubscriptionStatus(
        detail.subscription.id,
        {
          status: 'REJECTED',
          state: 'REJECTED',
          approvedBy: adminId,
          approvedAt: new Date(),
          rejectionReason: input.reason,
        },
      );

    const paymentUpdatePromise: Promise<PaymentTransactionDto | undefined> =
      detail.payment
        ? this.paymentService.updatePaymentStatus(detail.payment.id, 'FAILED')
        : Promise.resolve<PaymentTransactionDto | undefined>(undefined);

    const [, rejectedSubscription, payment] = await Promise.all([
      transactionUpdatePromise,
      subscriptionUpdatePromise,
      paymentUpdatePromise,
    ]);

    if (!rejectedSubscription) {
      throw new NotFoundException(
        `Subscription with id ${detail.subscription.id} not found`,
      );
    }

    await this.redisService.del(
      this.subscriptionCacheKey(rejectedSubscription.id),
    );

    this.publishRejected(rejectedSubscription, detail.plan, payment);
    void this.oneSignalService.notify({
      externalUserId: rejectedSubscription.userId,
      heading: 'Subscription payment rejected',
      content: `Your payment for the ${detail.plan.tier} plan was rejected: ${input.reason}.`,
      data: {
        type: 'subscription_status',
        status: 'REJECTED',
        subscriptionId: rejectedSubscription.id,
        reason: input.reason,
      },
    });

    return {
      subscription: rejectedSubscription,
      plan: detail.plan,
      payment,
    };
  }

  private async getOwnedSubscription(
    user: CurrentUserDto,
    subscriptionId: string,
  ): Promise<SubscriptionDto> {
    const subscription = await this.getSubscription(subscriptionId);
    if (subscription.userId !== user.id) {
      throw new ForbiddenException('Subscription belongs to another user');
    }

    return subscription;
  }

  private async getSubscription(
    subscriptionId: string,
  ): Promise<SubscriptionDto> {
    const cached = await this.redisService.get<SubscriptionDto>(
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
    subscription: SubscriptionDto,
    plan: PlanDto,
    transaction: TransactionDto | undefined,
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

    const event: SubscriptionApprovedEventDto = {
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
    subscription: SubscriptionDto,
    plan: PlanDto,
    payment: PaymentTransactionDto | undefined,
  ): void {
    if (!payment) {
      this.logger.warn(
        `Skipping subscription.rejected publish for subscriptionId=${subscription.id}: no payment record`,
      );
      return;
    }

    const event: SubscriptionExpiredEventDto = {
      eventType: 'subscription.expired',
      eventId: randomUUID(),
      subscriptionId: subscription.id,
      userId: subscription.userId,
      state: subscription.state,
      expiredAt: subscription.approvedAt ?? new Date().toISOString(),
    };

    this.rabbitMQService.publish(event.eventType, event);
    this.logger.log(
      `subscription.expired published subscriptionId=${subscription.id} userId=${subscription.userId}`,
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
