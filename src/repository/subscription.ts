import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MongoRepository } from 'typeorm';
import { ObjectId } from 'mongodb';
import { SubscriptionEntity } from '../entities/subscription';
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
  }): Promise<SubscriptionDto> {
    const subscription = this.subscriptionRepository.create({
      userId: input.userId,
      userRole: input.userRole,
      planId: input.planId,
      tier: input.tier,
      status: 'DRAFT',
      state: 'CREATED',
    });

    const saved = await this.subscriptionRepository.save(subscription);
    return this.toSubscription(saved);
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

  async findLatestSubscriptionForUser(
    userId: string,
  ): Promise<SubscriptionDto | undefined> {
    const subscriptions = await this.subscriptionRepository.find({
      where: { userId },
    });

    const latest = subscriptions.sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
    )[0];

    return latest ? this.toSubscription(latest) : undefined;
  }

  async updateSubscriptionPlan(
    id: string,
    planId: string,
    tier: PlanTier,
  ): Promise<SubscriptionDto | undefined> {
    const subscription = await this.findSubscriptionEntityById(id);
    if (!subscription) {
      return undefined;
    }

    const updated = this.subscriptionRepository.merge(subscription, {
      planId,
      tier,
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

    const updated = this.subscriptionRepository.merge(subscription, input);
    const saved = await this.subscriptionRepository.save(updated);
    return this.toSubscription(saved);
  }

  async updateFromBillingEvent(
    id: string,
    input: {
      planId?: string;
      tier?: PlanTier;
      status?: SubscriptionStatus;
      state?: SubscriptionState;
      expAt?: Date;
      tokenBalance?: number;
    },
  ): Promise<SubscriptionDto | undefined> {
    const subscription = await this.findSubscriptionEntityById(id);
    if (!subscription) {
      return undefined;
    }

    const updated = this.subscriptionRepository.merge(subscription, input);
    const saved = await this.subscriptionRepository.save(updated);
    return this.toSubscription(saved);
  }

  async findSubscriptionsByStatus(
    status?: SubscriptionStatus,
  ): Promise<SubscriptionDto[]> {
    const subscriptions = status
      ? await this.subscriptionRepository.find({ where: { status } })
      : await this.subscriptionRepository.find();

    return subscriptions
      .sort(
        (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
      )
      .map((subscription) => this.toSubscription(subscription));
  }

  private toSubscription(subscription: SubscriptionEntity): SubscriptionDto {
    return {
      id: subscription.id.toHexString(),
      userId: subscription.userId,
      planId: this.formatStoredId(subscription.planId),
      approvedBy: subscription.approvedBy,
      approvedAt: this.toOptionalISOString(subscription.approvedAt),
      userRole: subscription.userRole,
      tier: subscription.tier,
      status: subscription.status,
      state: subscription.state,
      tokenBalance: subscription.tokenBalance,
      rejectionReason: subscription.rejectionReason,
      startAt: this.toOptionalISOString(subscription.startAt),
      expAt: this.toOptionalISOString(subscription.expAt),
      transactionHash: subscription.transactionHash,
      transactionId: subscription.transactionId?.toHexString(),
      createdAt: this.toISOString(subscription.createdAt),
      updatedAt: this.toISOString(subscription.updatedAt),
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

  private toISOString(value: Date | undefined): string {
    return (value ?? new Date()).toISOString();
  }

  private toOptionalISOString(value: Date | undefined): string | undefined {
    return value ? value.toISOString() : undefined;
  }
}
