import { storeDates, readIso } from '../utils/response.util';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MongoRepository } from 'typeorm';
import { ObjectId } from 'mongodb';
import { SubscriptionEntity } from '../entities/subscription.entity';
import { SubscriptionDto } from '../dto';
import {
  PlanTier,
  RejectionReason,
  SubscriptionState,
  SubscriptionStatus,
  UserRole,
} from '../enum';

@Injectable()
export class SubscriptionRepository {
  constructor(
    @InjectRepository(SubscriptionEntity)
    private readonly subscriptionRepository: MongoRepository<SubscriptionEntity>,
  ) {}

  async createSubscription(input: {
    userId: string;
    userRole: UserRole;
    planId: string;
    tier: PlanTier;
    tokenBalance?: number;
    freePeriod?: { startAt: Date; expAt: Date };
  }): Promise<SubscriptionDto> {
    const subscription = this.subscriptionRepository.create({
      ...storeDates({ createdAt: new Date() }),
      userId: input.userId,
      userRole: input.userRole,
      planId: input.planId,
      tier: input.tier,
      tokenBalance: input.tokenBalance,
      status: input.freePeriod ? 'ACTIVE' : 'DRAFT',
      state: input.freePeriod ? 'APPROVED' : 'CREATED',
      ...storeDates({ ...input.freePeriod, updatedAt: new Date() }),
    });

    const saved = await this.subscriptionRepository.save(subscription);
    return this.toSubscription(saved);
  }

  // Creation format is immutable. Keep BSON dates on pre-rollout documents.
  private async usesLegacyDates(id: string): Promise<boolean> {
    const row = await this.findSubscriptionEntityById(id);
    return row?.createdAt instanceof Date;
  }

  async activateFreeDraft(
    draft: SubscriptionDto,
    plan: { id: string; tokenCredit?: number },
    period: { startAt: Date; expAt: Date },
  ): Promise<SubscriptionDto | undefined> {
    const result = await this.subscriptionRepository.updateOne(
      { _id: this.toObjectId(draft.id), status: 'DRAFT' },
      {
        $set: {
          planId: plan.id,
          tier: 'Free',
          tokenBalance: plan.tokenCredit ?? 0,
          status: 'ACTIVE',
          state: 'APPROVED',
          ...storeDates({ ...period, updatedAt: new Date() }, await this.usesLegacyDates(draft.id)),
        },
        $unset: { transactionId: '', transactionHash: '' },
      },
    );
    return result.matchedCount ? this.findSubscriptionById(draft.id) : undefined;
  }

  async findSubscriptionById(id: string): Promise<SubscriptionDto | undefined> {
    const subscription = await this.subscriptionRepository.findOneBy(
      this.byObjectId<SubscriptionEntity>(id),
    );

    return subscription ? this.toSubscription(subscription) : undefined;
  }

  async findSubscriptionEntityById(
    id: string,
  ): Promise<SubscriptionEntity | undefined> {
    const subscription = await this.subscriptionRepository.findOneBy(
      this.byObjectId<SubscriptionEntity>(id),
    );

    return subscription ?? undefined;
  }

  async hasPaidSubscription(userId: string): Promise<boolean> {
    return !!(await this.subscriptionRepository.findOneBy({
      userId,
      status: { $in: ['ACTIVE', 'EXPIRED'] },
      tier: { $ne: 'Free' },
    } as unknown as Partial<SubscriptionEntity>));
  }

  async findLatestSubscriptionForUser(
    userId: string,
  ): Promise<SubscriptionDto | undefined> {
    const [latest] = await this.subscriptionRepository.find({
      where: { userId },
      order: { createdAtMs: 'DESC', createdAt: 'DESC' },
      take: 1,
    });

    return latest ? this.toSubscription(latest) : undefined;
  }

  /**
   * The user's newest subscription that is still open - DRAFT, PENDING or
   * ACTIVE. A user may hold only one at a time (see createSubscription).
   */
  async findOpenSubscriptionForUser(
    userId: string,
  ): Promise<SubscriptionDto | undefined> {
    const [open] = await this.subscriptionRepository.find({
      where: {
        userId,
        status: { $in: ['DRAFT', 'PENDING', 'ACTIVE'] },
      } as unknown as Partial<SubscriptionEntity>,
      order: { createdAtMs: 'DESC', createdAt: 'DESC' },
      take: 1,
    });

    return open ? this.toSubscription(open) : undefined;
  }

  async updateSubscriptionPlan(
    id: string,
    planId: string,
    tier: PlanTier,
    tokenBalance?: number,
  ): Promise<SubscriptionDto | undefined> {
    const subscription = await this.findSubscriptionEntityById(id);
    if (!subscription) {
      return undefined;
    }

    const updated = this.subscriptionRepository.merge(subscription, {
      ...storeDates({ updatedAt: new Date() }, subscription.createdAt instanceof Date),
      planId,
      tier,
      ...(tokenBalance !== undefined && { tokenBalance }),
    });

    const saved = await this.subscriptionRepository.save(updated);
    return this.toSubscription(saved);
  }

  async updateSubscriptionTransactionId(
    id: string,
    transactionId: string,
  ): Promise<SubscriptionDto | undefined> {
    const subscription = await this.findSubscriptionEntityById(id);
    if (!subscription) {
      return undefined;
    }

    const updated = this.subscriptionRepository.merge(subscription, {
      ...storeDates({ updatedAt: new Date() }, subscription.createdAt instanceof Date),
      transactionId: this.toObjectId(transactionId),
    });

    const saved = await this.subscriptionRepository.save(updated);
    return this.toSubscription(saved);
  }

  async updateSubscriptionStatus(
    id: string,
    input: {
      status: SubscriptionStatus;
      state?: SubscriptionState;
      approvedBy?: string;
      approvedAt?: Date;
      tokenBalance?: number;
      rejectionReason?: RejectionReason;
      startAt?: Date;
      expAt?: Date;
      transactionHash?: string;
    },
  ): Promise<SubscriptionDto | undefined> {
    const subscription = await this.findSubscriptionEntityById(id);
    if (!subscription) {
      return undefined;
    }

    const updated = this.subscriptionRepository.merge(subscription, storeDates({ ...input, updatedAt: new Date() }, subscription.createdAt instanceof Date));
    const saved = await this.subscriptionRepository.save(updated);
    return this.toSubscription(saved);
  }

  /**
   * Atomic compare-and-set on the status: the update is applied only if the
   * subscription is STILL in `before.status`. Of several concurrent callers
   * racing for the same transition exactly one gets the updated subscription
   * back; the rest get undefined and must not perform any side effect.
   *
   * The result is merged from `before` instead of being re-read, so a winner
   * is never left uncertain about whether it won because a follow-up read
   * failed.
   */
  async transitionSubscriptionStatus(
    before: SubscriptionDto,
    input: {
      status: SubscriptionStatus;
      state: SubscriptionState;
      approvedBy?: string;
      approvedAt?: Date;
      tokenBalance?: number;
      rejectionReason?: RejectionReason;
      startAt?: Date;
      expAt?: Date;
    },
  ): Promise<SubscriptionDto | undefined> {
    const now = new Date();
    const changes = storeDates({ ...input, updatedAt: now }, await this.usesLegacyDates(before.id));

    const result = await this.subscriptionRepository.updateOne(
      { _id: this.toObjectId(before.id), status: before.status },
      { $set: changes },
    );

    if (!result.matchedCount) {
      return undefined;
    }

    return {
      ...before,
      status: input.status,
      state: input.state,
      approvedBy: input.approvedBy ?? before.approvedBy,
      approvedAt:
        readIso(input.approvedAt) ?? before.approvedAt,
      tokenBalance: input.tokenBalance ?? before.tokenBalance,
      rejectionReason: input.rejectionReason ?? before.rejectionReason,
      startAt: readIso(input.startAt) ?? before.startAt,
      expAt: readIso(input.expAt) ?? before.expAt,
      updatedAt: now.toISOString(),
    };
  }

  /** Single-field write: unlike a status update it can never undo a concurrent transition. */
  async setSubscriptionTransactionHash(
    id: string,
    transactionHash: string,
  ): Promise<void> {
    await this.subscriptionRepository.updateOne(
      { _id: this.toObjectId(id) },
      { $set: { transactionHash } },
    );
  }

  async activateFreeFallback(
    id: string,
    input: {
      userId: string;
      previousExpAt: Date;
      billingId: string;
      planId: string;
      startAt: Date;
      expAt: Date;
      tokenBalance: number;
    },
  ): Promise<SubscriptionDto | undefined> {
    const legacy = await this.usesLegacyDates(id);
    const previousPlan = {
      _id: this.toObjectId(id),
      userId: input.userId,
      status: { $in: ['ACTIVE', 'EXPIRED'] },
      ...(legacy ? { expAt: input.previousExpAt } : { expAtMs: input.previousExpAt.getTime() }),
    };
    // A delayed fallback event can expire a paid period, never replace it.
    const expired = await this.subscriptionRepository.updateOne(
      { ...previousPlan, tier: { $ne: 'Free' } },
      { $set: { status: 'EXPIRED', state: 'EXPIRED', ...storeDates({ updatedAt: new Date() }, legacy) } },
    );
    if (expired.matchedCount) return this.findSubscriptionById(id);
    const nextPlan = storeDates({
      planId: input.planId,
      tier: 'Free',
      status: 'ACTIVE',
      state: 'APPROVED',
      startAt: input.startAt,
      expAt: input.expAt,
      updatedAt: new Date(),
    }, legacy);
    const result = await this.subscriptionRepository.updateOne(
      { ...previousPlan, tier: 'Free', tokenBalanceBillingId: { $ne: input.billingId } },
      {
        $set: {
          ...nextPlan,
          tokenBalance: input.tokenBalance,
          ...storeDates({ tokenBalanceAt: input.startAt }, legacy),
          tokenBalanceBillingId: input.billingId,
        },
      },
    );
    if (!result.matchedCount) {
      // A token cut for the new billing can reach Subscription before activation.
      await this.subscriptionRepository.updateOne(
        { ...previousPlan, tier: 'Free', tokenBalanceBillingId: input.billingId },
        { $set: nextPlan },
      );
    }
    return this.findSubscriptionById(id);
  }

  /**
   * Writes only the event's own fields ($set), never a stale copy of the whole
   * row. A token cut newer than the event keeps its balance.
   */
  async updateFromBillingEvent(
    id: string,
    input: {
      planId?: string;
      tier?: PlanTier;
      status?: SubscriptionStatus;
      state?: SubscriptionState;
      expAt?: Date;
      approvedAt?: Date;
      approvedBy?: string;
      tokenBalance?: number;
      tokenBalanceAt?: Date;
    },
  ): Promise<SubscriptionDto | undefined> {
    const { tokenBalance, tokenBalanceAt, ...fields } = input;
    const now = new Date();
    const legacy = await this.usesLegacyDates(id);
    const changes = storeDates({ ...fields, updatedAt: now }, legacy);

    const result = await this.subscriptionRepository.updateOne(
      { _id: this.toObjectId(id), ...(fields.tier === 'Free' && { tier: 'Free' }) },
      { $set: changes },
    );
    if (!result.matchedCount) {
      return undefined;
    }

    if (tokenBalance !== undefined) {
      const at = tokenBalanceAt ?? now;
      await this.subscriptionRepository.updateOne(
        {
          _id: this.toObjectId(id),
          $or: [{ tokenBalanceAt: null }, legacy ? { tokenBalanceAt: { $lte: at } } : { tokenBalanceAtMs: { $lte: at.getTime() } }],
        },
        {
          // A new billing period: later cuts compare with it by time only.
          $set: {
            tokenBalance,
            ...storeDates({ tokenBalanceAt: at }, legacy),
            tokenBalanceBillingId: null,
          },
        },
      );
    }

    return this.findSubscriptionById(id);
  }

  /**
   * Mirrors Billing's balance after one token cut, keeping only the newest
   * value. RabbitMQ does not keep order, so a later cut can arrive first:
   * - same billing: the balance only goes down, so a lower balance is newer
   *   (exact, even across billing instances whose clocks differ);
   * - another billing, or after a renewal: the later `at` wins.
   * Single-field write, like setSubscriptionTransactionHash: it never touches
   * status/state. Returns false when the stored balance is newer (skipped).
   */
  async setTokenBalance(
    id: string,
    input: { tokenBalance: number; billingId: string; at: Date },
  ): Promise<boolean> {
    const legacy = await this.usesLegacyDates(id);
    const result = await this.subscriptionRepository.updateOne(
      {
        _id: this.toObjectId(id),
        $or: [
          { tokenBalanceAt: null },
          {
            tokenBalanceBillingId: input.billingId,
            tokenBalance: { $gt: input.tokenBalance },
          },
          {
            tokenBalanceBillingId: { $ne: input.billingId },
            ...(legacy ? { tokenBalanceAt: { $lt: input.at } } : { tokenBalanceAtMs: { $lt: input.at.getTime() } }),
          },
        ],
      },
      {
        $set: {
          tokenBalance: input.tokenBalance,
          ...storeDates({ tokenBalanceAt: input.at, updatedAt: new Date() }, legacy),
          tokenBalanceBillingId: input.billingId,
        },
      },
    );

    return result.matchedCount > 0;
  }

  async findSubscriptionsByStatus(
    status?: SubscriptionStatus,
  ): Promise<SubscriptionDto[]> {
    const subscriptions = await this.subscriptionRepository.find({
      where: status ? { status } : {},
      order: { createdAtMs: 'DESC', createdAt: 'DESC' },
    });

    return subscriptions.map((subscription) =>
      this.toSubscription(subscription),
    );
  }

  private toSubscription(subscription: SubscriptionEntity): SubscriptionDto {
    return {
      id: subscription.id.toHexString(),
      userId: subscription.userId,
      planId: this.formatStoredId(subscription.planId),
      approvedBy: subscription.approvedBy,
      approvedAt: readIso(subscription.approvedAt, subscription.approvedAtMs),
      userRole: subscription.userRole,
      tier: subscription.tier,
      status: subscription.status,
      state: subscription.state,
      tokenBalance: subscription.tokenBalance,
      rejectionReason: subscription.rejectionReason,
      startAt: readIso(subscription.startAt, subscription.startAtMs),
      expAt: readIso(subscription.expAt, subscription.expAtMs),
      transactionHash: subscription.transactionHash,
      transactionId: subscription.transactionId?.toHexString(),
      createdAt: readIso(subscription.createdAt, subscription.createdAtMs),
      updatedAt: readIso(subscription.updatedAt, subscription.updatedAtMs),
    };
  }

  private toObjectId(id: string): ObjectId {
    return new ObjectId(id);
  }

  private byObjectId<T>(id: string | ObjectId): Partial<T> {
    const objectId = typeof id === 'string' ? this.toObjectId(id) : id;
    return { _id: objectId } as unknown as Partial<T>;
  }

  private formatStoredId(value: string | ObjectId): string {
    return value instanceof ObjectId ? value.toHexString() : String(value);
  }
}
