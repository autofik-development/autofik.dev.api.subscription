import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ObjectId } from 'mongodb';
import {
  ChangeSubscriptionPlanInput,
  CreatePaymentInput,
  CreateSubscriptionInput,
  CurrentUser,
  PaymentTransaction,
  Plan,
  RejectSubscriptionInput,
  Subscription,
  Transaction,
} from '../entities/subscription';
import { SubscriptionRepository } from '../repository/subscription';
import { RedisService } from '../utils/redisUtils';
import { MedusaPlanService } from './medusaPlan';

const CACHE_TTL_SECONDS = 60;

export interface AdminSubscriptionDetail {
  subscription: Subscription;
  plan: Plan;
  payment?: PaymentTransaction;
}

export interface PaymentSubmission {
  subscription: Subscription;
  payment: PaymentTransaction;
}

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);

  constructor(
    private readonly subscriptionRepository: SubscriptionRepository,
    private readonly redisService: RedisService,
    private readonly medusaPlanService: MedusaPlanService,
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

    const transaction = await this.subscriptionRepository.createTransaction({
      subscriptionId: subscription.id,
      userId: user.id,
      planId: plan.id,
      amount: plan.price,
      currency: plan.currency ?? 'USD',
      status: 'PENDING',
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

  async getCurrentSubscription(user: CurrentUser): Promise<Subscription> {
    const subscription =
      await this.subscriptionRepository.findLatestSubscriptionForUser(user.id);

    if (!subscription) {
      throw new NotFoundException('Current subscription not found');
    }

    return subscription;
  }

  async submitPayment(
    user: CurrentUser,
    input: CreatePaymentInput,
  ): Promise<PaymentSubmission> {
    this.assertObjectId(input.subscriptionId, 'subscriptionId');

    const subscription = await this.getOwnedSubscription(
      user,
      input.subscriptionId,
    );

    if (subscription.status !== 'DRAFT') {
      throw new BadRequestException(
        'Payment can only be submitted for a draft subscription',
      );
    }

    if (!subscription.transactionId) {
      throw new NotFoundException(
        `Transaction for subscription ${subscription.id} not found`,
      );
    }

    const transaction = await this.subscriptionRepository.findTransactionById(
      subscription.transactionId,
    );

    if (!transaction) {
      throw new NotFoundException(
        `Transaction with id ${subscription.transactionId} not found`,
      );
    }

    const payment = await this.subscriptionRepository.createPayment({
      subscriptionId: subscription.id,
      userId: subscription.userId,
      amount: transaction.amount,
      currency: transaction.currency,
      receiptUrl: input.receiptUrl,
      receiptKey: input.receiptKey,
      status: 'SUCCESS',
      paidAt: new Date(),
    });

    const pendingSubscription =
      await this.subscriptionRepository.updateSubscriptionStatus(
        subscription.id,
        { status: 'PENDING' },
      );

    if (!pendingSubscription) {
      throw new NotFoundException(
        `Subscription with id ${subscription.id} not found`,
      );
    }

    await this.redisService.del(this.subscriptionCacheKey(subscription.id));
    this.publishPaymentCreated(payment, pendingSubscription);

    return { subscription: pendingSubscription, payment };
  }

  async getPayment(
    user: CurrentUser,
    paymentId: string,
  ): Promise<PaymentTransaction> {
    this.assertObjectId(paymentId, 'paymentId');

    const payment =
      await this.subscriptionRepository.findPaymentById(paymentId);
    if (!payment) {
      throw new NotFoundException(`Payment with id ${paymentId} not found`);
    }

    if (payment.userId !== user.id) {
      throw new ForbiddenException('Payment belongs to another user');
    }

    return payment;
  }

  async listAdminSubscriptions(
    status?: Subscription['status'],
  ): Promise<Subscription[]> {
    return this.subscriptionRepository.findSubscriptionsByStatus(status);
  }

  async getTransaction(transactionId: string): Promise<Transaction> {
    this.assertObjectId(transactionId, 'transactionId');

    const transaction =
      await this.subscriptionRepository.findTransactionById(transactionId);

    if (!transaction) {
      throw new NotFoundException(
        `Transaction with id ${transactionId} not found`,
      );
    }

    return transaction;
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
    const payment =
      await this.subscriptionRepository.findLatestPaymentForSubscription(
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
        await this.subscriptionRepository.updateTransactionStatus(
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
          approvedBy: adminId,
          approvedAt: now,
          tokenBalance: detail.plan.tokenCredit || undefined,
          rejectionReason: undefined,
          startAt: now,
          expAt: this.calculateExpiration(now, detail.plan.billingCycle),
          transactionHash: updatedTransaction?.transactionHash,
        },
      );

    const payment = await this.subscriptionRepository.updatePaymentStatus(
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

    return { subscription: activeSubscription, plan: detail.plan, payment };
  }

  async rejectSubscription(
    adminId: string,
    subscriptionId: string,
    input: RejectSubscriptionInput,
    publishableKey?: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    if (!input.reason?.trim()) {
      throw new BadRequestException('Rejection reason is required');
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
      await this.subscriptionRepository.updateTransactionStatus(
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
          approvedBy: adminId,
          approvedAt: new Date(),
          rejectionReason: input.reason.trim(),
        },
      );

    const payment = detail.payment
      ? await this.subscriptionRepository.updatePaymentStatus(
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

  private publishPaymentCreated(
    payment: PaymentTransaction,
    subscription: Subscription,
  ): void {
    this.logger.log(
      `payment.created paymentId=${payment.id} subscriptionId=${subscription.id}`,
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
