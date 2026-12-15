import { currentSubscription, invalidateCurrent } from '../utils/current-subscription-cache';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import {
  AdminSubscriptionListItemDto,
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
import { RejectionReason, roleGroup } from '../enum';
import { SubscriptionRepository } from '../repository/subscription.repository';
import { RabbitMQService } from '../utils/rabbitmq.service';
import { RedisService } from '../utils/redis.service';
import { errorMessage } from '../utils/error.util';
import { OneSignalService } from '../utils/one-signal.service';
import { PlanService } from './plan.service';
import { PaymentService } from './payment.service';
import { TransactionService } from './transaction.service';

const CACHE_TTL_SECONDS = 60;
/** How long the per-user create lock lives if it is never released (crash). */
const CREATE_LOCK_SECONDS = 10;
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
    private readonly planService: PlanService,
    private readonly transactionService: TransactionService,
    private readonly paymentService: PaymentService,
    private readonly rabbitMQService: RabbitMQService,
    private readonly oneSignalService: OneSignalService,
  ) {}

  async getPlans(user: CurrentUserDto | undefined): Promise<PlanDto[]> {
    return this.planService.getPlans(user);
  }

  async getPlan(planId: string, user?: CurrentUserDto): Promise<PlanDto> {
    return this.planService.getPlan(planId, user);
  }

  /**
   * One open subscription per user:
   * - ACTIVE  → 409 unless retrying the same Free activation.
   * - PENDING → 409: the payment is waiting for the admin.
   * - DRAFT   → reused with the plan asked for, so pressing "Subscribe" again
   *             never piles up drafts and transactions.
   * - Free plans activate immediately. Paid plans start as DRAFT.
   * A short Redis lock per user stops two creates at the same moment (on any
   * instance) from both passing the check.
   */
  async createSubscription(
    user: CurrentUserDto,
    input: CreateSubscriptionDto,
  ): Promise<SubscriptionDto> {
    const plan = await this.planService.getVerifiedPlan(
      this.requirePlanId(input),
      user,
      input,
    );

    return this.withCreateLock(user.id, async () => {
      const open =
        await this.subscriptionRepository.findOpenSubscriptionForUser(user.id);
      const free = plan.tier === 'Free' && plan.price === 0;
      if (open?.status === 'ACTIVE' && !this.isFreeActivationRetry(open, plan)) {
        throw new ConflictException(
          'You already have an active subscription; renew or change plan instead',
        );
      }
      if (open?.status === 'PENDING') {
        throw new ConflictException('Your payment is waiting for approval');
      }

      const waitsForProfile =
        roleGroup(user.role) === 'CUSTOMER' && user.profileVerified !== true;
      if (free && waitsForProfile && open?.status !== 'ACTIVE') {
        await this.assertFreeEligible(user.id);
      }
      const base = free && (!waitsForProfile || open?.status === 'ACTIVE')
        ? await this.activateFreePlan(user, plan, open)
        : open
          ? await this.applyPlanToDraft(open, plan)
          : await this.createDraft(user, plan);

      return {
        ...base,
        planName: plan.name,
        planDescription: plan.description,
        features: planFeatures(plan),
        amount: plan.price,
        currency: plan.currency,
        tokenCredit: plan.tokenCredit,
        ...(free ? {} : { qrImage: plan.qrImage, deepLink: plan.deepLink }),
      };
    });
  }

  private async withCreateLock(
    userId: string,
    work: () => Promise<SubscriptionDto>,
  ): Promise<SubscriptionDto> {
    const lockKey = `subscription:create-lock:${userId}`;
    const locked = await this.redisService.setIfAbsent(
      lockKey,
      1,
      CREATE_LOCK_SECONDS,
    );
    if (!locked) {
      throw new ConflictException(
        'A subscription is already being created, please try again',
      );
    }

    try {
      return await work();
    } finally {
      await this.redisService
        .del(lockKey)
        .catch((error: unknown) =>
          this.logger.warn(
            `Could not release ${lockKey}; it expires within ${CREATE_LOCK_SECONDS}s: ${errorMessage(error)}`,
          ),
        );
    }
  }

  private isFreeActivationRetry(subscription: SubscriptionDto, plan: PlanDto): boolean {
    return plan.tier === 'Free' &&
      plan.price === 0 &&
      subscription.status === 'ACTIVE' &&
      subscription.planId === plan.id &&
      !subscription.transactionId &&
      !subscription.approvedBy &&
      !!subscription.expAt &&
      Date.parse(subscription.expAt) > Date.now();
  }

  private async assertFreeEligible(userId: string): Promise<void> {
    if (await this.subscriptionRepository.hasPaidSubscription(userId)) {
      throw new BadRequestException('The Free plan is unavailable after a paid subscription.');
    }
  }

  private async activateFreePlan(
    user: CurrentUserDto,
    plan: PlanDto,
    existing?: SubscriptionDto,
  ): Promise<SubscriptionDto> {
    await this.assertFreeEligible(user.id);
    const currency = plan.currency;
    if (!currency) {
      throw new BadRequestException('The Free plan must have a currency configured');
    }

    const startAt = new Date();
    const period = { startAt, expAt: this.calculateExpiration(startAt, plan.billingCycle) };
    const subscription = existing?.status === 'ACTIVE'
      ? existing
      : existing
        ? await this.subscriptionRepository.activateFreeDraft(existing, plan, period)
        : await this.subscriptionRepository.createSubscription({
            userId: user.id,
            userRole: user.role,
            planId: plan.id,
            tier: plan.tier,
            tokenBalance: plan.tokenCredit ?? 0,
            freePeriod: period,
          });

    if (!subscription?.startAt || !subscription.expAt) {
      throw new ConflictException('The subscription changed while activating the Free plan');
    }

    await this.invalidateCache(subscription.id, subscription.userId);
    const event: SubscriptionApprovedEventDto = {
      eventType: 'subscription.approved',
      eventId: `free-activation:${subscription.id}`,
      subscriptionId: subscription.id,
      userId: subscription.userId,
      userRole: subscription.userRole,
      planId: subscription.planId,
      tier: subscription.tier,
      state: subscription.state,
      amount: plan.price,
      currency,
      startAt: subscription.startAt,
      expAt: subscription.expAt,
      approvedBy: '',
      approvedAt: subscription.startAt,
      tokensGranted: plan.tokenCredit ?? 0,
    };
    this.rabbitMQService.publish(event.eventType, event);
    return subscription;
  }

  /** A new DRAFT subscription with its transaction, linked together. */
  private async createDraft(
    user: CurrentUserDto,
    plan: PlanDto,
  ): Promise<SubscriptionDto> {
    const subscription = await this.subscriptionRepository.createSubscription({
      userId: user.id,
      userRole: user.role,
      planId: plan.id,
      tier: plan.tier,
      tokenBalance: plan.tokenCredit,
    });

    await invalidateCurrent(this.redisService, user.id);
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

  /**
   * Puts a plan on an existing DRAFT: its transaction (the price the user is
   * asked to pay) and the subscription's plan, tier and tokens.
   */
  private async applyPlanToDraft(
    draft: SubscriptionDto,
    plan: PlanDto,
  ): Promise<SubscriptionDto> {
    // The draft's transaction carries the price the user is asked to pay; it
    // must follow the plan, otherwise the payment would use the OLD plan's amount.
    if (draft.transactionId) {
      await this.transactionService.updateTransactionPlan(draft.transactionId, {
        planId: plan.id,
        amount: plan.price,
        currency: plan.currency ?? 'USD',
      });
    }

    const updated = await this.subscriptionRepository.updateSubscriptionPlan(
      draft.id,
      plan.id,
      plan.tier,
      plan.tokenCredit,
    );

    if (!updated) {
      throw new NotFoundException(`Subscription with id ${draft.id} not found`);
    }

    await this.invalidateCache(draft.id, draft.userId);
    return updated;
  }

  async changeSubscriptionPlan(
    user: CurrentUserDto,
    subscriptionId: string,
    input: ChangeSubscriptionPlanDto,
  ): Promise<SubscriptionDto> {
    this.assertObjectId(subscriptionId, 'subscriptionId');
    const planId = this.requirePlanId(input);

    const plan = await this.planService.getVerifiedPlan(planId, user, input);
    return this.withCreateLock(user.id, async () => {
      const subscription = await this.getOwnedSubscription(user, subscriptionId);
      if (this.isFreeActivationRetry(subscription, plan)) {
        return this.activateFreePlan(user, plan, subscription);
      }
      if (subscription.status !== 'DRAFT') {
        throw new BadRequestException(
          'Plan can only be changed before payment is submitted',
        );
      }

      if (plan.tier === 'Free' && plan.price === 0) {
        return this.activateFreePlan(user, plan, subscription);
      }
      return this.applyPlanToDraft(subscription, plan);
    });
  }

  async getCurrentSubscription(
    user: CurrentUserDto,
  ): Promise<SubscriptionDto & { qrImage?: string; deepLink?: string }> {
    return currentSubscription(this.redisService, user, () =>
      this.loadCurrentSubscription(user),
    );
  }

  private async loadCurrentSubscription(user: CurrentUserDto) {
    let subscription =
      await this.subscriptionRepository.findLatestSubscriptionForUser(user.id);

    if (!subscription) {
      throw new NotFoundException('Current subscription not found');
    }

    if (
      user.profileVerified === true &&
      roleGroup(user.role) === 'CUSTOMER' &&
      subscription.status === 'DRAFT' &&
      subscription.tier === 'Free'
    ) {
      subscription = await this.withCreateLock(user.id, async () => {
        const current =
          await this.subscriptionRepository.findLatestSubscriptionForUser(user.id);
        if (!current) throw new NotFoundException('Current subscription not found');
        if (current.status !== 'DRAFT' || current.tier !== 'Free') return current;

        const plan = await this.getPlan(current.planId, user);
        return plan.tier === 'Free' && plan.price === 0
          ? this.activateFreePlan(user, plan, current)
          : current;
      });
    }

    const [plan, payment] = await Promise.all([
      this.getPlan(subscription.planId, user),
      this.paymentService.findLatestPaymentForSubscription(subscription.id),
    ]);

    return {
      ...subscription,
      planName: plan.name,
      // The plan's text and feature list, so the payment / my-plan screen
      // needs no second call for the plan.
      planDescription: plan.description,
      features: planFeatures(plan),
      amount: plan.price,
      currency: plan.currency,
      tokenCredit: plan.tokenCredit,
      qrImage: plan.qrImage,
      deepLink: plan.deepLink,
      paymentId: payment?.id,
      receiptUrl: payment?.receiptUrl,
      paidAt: payment?.paidAt ?? null,
    };
  }

  async listAdminSubscriptions(
    status?: SubscriptionDto['status'],
  ): Promise<AdminSubscriptionListItemDto[]> {
    const subscriptions =
      await this.subscriptionRepository.findSubscriptionsByStatus(status);
    if (subscriptions.length === 0) {
      return subscriptions;
    }

    // One catalogue read and one payment query for the whole list, never one
    // per row. Unlike the plans, a failed payment lookup fails the list:
    // showing a submitted payment as "none" would mislead the reviewing admin.
    const [planIndex, payments] = await Promise.all([
      this.indexPlanCatalogue(),
      this.paymentService.findLatestPaymentsForSubscriptions(
        subscriptions.map((subscription) => subscription.id),
      ),
    ]);

    return subscriptions.map((subscription) => {
      // getPlan's lookup: the trimmed plan id, where an empty one never matches.
      const planId = subscription.planId.trim();
      const plan = planId ? planIndex?.get(planId) : undefined;
      const payment = payments.get(subscription.id);

      // Keys are only ever added, and only when there is a value: the billing
      // gateway relays this JSON raw (see AdminSubscriptionListItemDto).
      return {
        ...subscription,
        ...(plan && { plan }),
        ...(payment && { payment }),
      };
    });
  }

  async getAdminSubscriptionDetail(
    subscriptionId: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    const subscription = await this.getSubscription(subscriptionId);
    const [plan, payment] = await Promise.all([
      this.getPlan(subscription.planId),
      this.paymentService.findLatestPaymentForSubscription(subscription.id),
    ]);

    return { subscription, plan, payment };
  }

  async approveSubscription(
    adminId: string | undefined,
    subscriptionId: string,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    const detail = await this.getAdminSubscriptionDetail(subscriptionId);
    if (detail.subscription.status !== 'PENDING') {
      throw new BadRequestException(
        'Only pending subscriptions can be approved',
      );
    }

    if (!detail.payment) {
      throw new BadRequestException('Pending payment transaction not found');
    }

    const now = new Date();

    // Atomic claim FIRST. Of several concurrent approvals / rejections exactly
    // one moves the subscription out of PENDING; every other caller stops here,
    // before touching the payment or transaction and before publishing anything.
    const claimed =
      await this.subscriptionRepository.transitionSubscriptionStatus(
        detail.subscription,
        {
          status: 'ACTIVE',
          state: 'APPROVED',
          approvedBy: adminId,
          approvedAt: now,
          tokenBalance: detail.plan.tokenCredit || undefined,
          startAt: now,
          expAt: this.calculateExpiration(now, detail.plan.billingCycle),
        },
      );
    if (!claimed) {
      throw new BadRequestException(
        'Only pending subscriptions can be approved',
      );
    }

    let activeSubscription = claimed;
    let updatedTransaction: TransactionDto | undefined;
    let payment: PaymentTransactionDto | undefined;

    try {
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

      payment = await this.paymentService.updatePaymentStatus(
        detail.payment.id,
        'SUCCESS',
        now,
      );
      if (!payment) {
        throw new NotFoundException('Subscription or payment was not found');
      }

      if (updatedTransaction?.transactionHash) {
        await this.subscriptionRepository.setSubscriptionTransactionHash(
          claimed.id,
          updatedTransaction.transactionHash,
        );
        activeSubscription = {
          ...claimed,
          transactionHash: updatedTransaction.transactionHash,
        };
      }

      await this.invalidateCache(activeSubscription.id, activeSubscription.userId);

      this.publishApproved(activeSubscription, detail.plan, updatedTransaction);
    } catch (error) {
      // The decision was claimed but could not be completed (storage or broker
      // failure). Put everything back so the admin can simply retry, instead of
      // leaving a committed approval whose event was never sent.
      await this.revertDecision(claimed, detail);
      throw error;
    }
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

    return {
      subscription: activeSubscription,
      plan: detail.plan,
      payment: payment as PaymentTransactionDto,
    };
  }

  async rejectSubscription(
    adminId: string | undefined,
    subscriptionId: string,
    input: RejectSubscriptionDto,
  ): Promise<AdminSubscriptionDetail> {
    this.assertObjectId(subscriptionId, 'subscriptionId');

    if (!REJECTION_REASONS.includes(input?.reason as RejectionReason)) {
      throw new BadRequestException(
        `reason must be one of: ${REJECTION_REASONS.join(', ')}`,
      );
    }

    const detail = await this.getAdminSubscriptionDetail(subscriptionId);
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

    // Atomic claim FIRST (see approveSubscription): only the caller that wins
    // the PENDING -> REJECTED transition goes on to touch payment/transaction.
    const rejectedSubscription =
      await this.subscriptionRepository.transitionSubscriptionStatus(
        detail.subscription,
        {
          status: 'REJECTED',
          state: 'REJECTED',
          approvedBy: adminId,
          approvedAt: new Date(),
          rejectionReason: input.reason,
        },
      );
    if (!rejectedSubscription) {
      throw new BadRequestException(
        'Only pending subscriptions can be rejected',
      );
    }

    let payment: PaymentTransactionDto | undefined;
    try {
      // The two remaining writes hit different documents, so they run concurrently.
      const transactionId = detail.subscription.transactionId;
      [, payment] = await Promise.all([
        transactionId
          ? this.transactionService.updateTransactionStatus(
              transactionId,
              'FAILED',
            )
          : Promise.resolve<TransactionDto | undefined>(undefined),
        detail.payment
          ? this.paymentService.updatePaymentStatus(detail.payment.id, 'FAILED')
          : Promise.resolve<PaymentTransactionDto | undefined>(undefined),
      ]);

      await this.invalidateCache(rejectedSubscription.id, rejectedSubscription.userId);

      this.publishRejected(rejectedSubscription, detail.plan, payment);
    } catch (error) {
      await this.revertDecision(rejectedSubscription, detail);
      throw error;
    }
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

  /**
   * Best-effort compensation for a decision (approve / reject) that was claimed
   * but could not be completed: restores the payment and transaction to
   * PENDING and then the subscription to PENDING, in that order, so that nobody
   * can act on a half-reverted subscription.
   */
  private async revertDecision(
    decided: SubscriptionDto,
    detail: AdminSubscriptionDetail,
  ): Promise<void> {
    const transactionId = decided.transactionId;

    await Promise.allSettled([
      transactionId
        ? this.transactionService.updateTransactionStatus(
            transactionId,
            'PENDING',
          )
        : undefined,
      detail.payment
        ? this.paymentService.updatePaymentStatus(detail.payment.id, 'PENDING')
        : undefined,
    ]);

    await this.subscriptionRepository
      .transitionSubscriptionStatus(decided, {
        status: 'PENDING',
        state: 'PAYMENT_PENDING_APPROVAL',
      })
      .catch((error: unknown) =>
        this.logger.error(
          `Could not revert subscriptionId=${decided.id} to PENDING: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );

    await this.invalidateCache(decided.id, decided.userId);
  }

  /**
   * The plan catalogue indexed by id, key and slug for the admin list.
   * PlanService.getPlan takes the first plan in catalogue order whose id, key
   * or slug matches, so a value two plans share keeps the earlier plan here too.
   *
   * Best effort: the list worked without plans before and must keep working
   * while the plan service is down, so a failure only drops the plans.
   */
  private async indexPlanCatalogue(): Promise<
    Map<string, PlanDto> | undefined
  > {
    let plans: PlanDto[];
    try {
      plans = await this.planService.getPlans(undefined);
    } catch (error) {
      this.logger.warn(
        `Listing subscriptions without plans; the plan catalogue is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }

    const index = new Map<string, PlanDto>();
    for (const plan of plans) {
      for (const value of [plan.id, plan.key, plan.slug]) {
        if (typeof value === 'string' && !index.has(value)) {
          index.set(value, plan);
        }
      }
    }

    return index;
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
      userRole: subscription.userRole,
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

  /** The body is untrusted JSON (or absent): planId must really be a string. */
  private requirePlanId(input: { planId?: unknown } | undefined): string {
    const planId = input?.planId;
    if (typeof planId !== 'string') {
      throw new BadRequestException('planId must be a string');
    }

    return planId;
  }

  private assertObjectId(value: string, field: string): void {
    if (!ObjectId.isValid(value)) {
      throw new BadRequestException(`${field} must be a valid ObjectId`);
    }
  }

  /**
   * The cache is a 60s read-through copy; the write already committed. A Redis
   * failure here must not turn a committed change into an error response (the
   * atomic status transition keeps a stale copy from enabling a second approve).
   */
  private async invalidateCache(id: string, userId: string): Promise<void> {
    await invalidateCurrent(this.redisService, userId);
    try {
      await this.redisService.del(this.subscriptionCacheKey(id));
    } catch (error) {
      this.logger.warn(
        `Cache invalidation failed for subscription ${id}; entry expires within ${CACHE_TTL_SECONDS}s: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private subscriptionCacheKey(id: string): string {
    return `subscription:${id}`;
  }
}

function planFeatures(plan: PlanDto): { items: Record<string, string> } {
  return {
    items: Object.fromEntries(
      (plan.features ?? []).map(({ displayOrder, feature }) => [
        String(displayOrder),
        feature,
      ]),
    ),
  };
}
