import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import { MongoRepository } from 'typeorm';
import {
  PaymentTransaction,
  PaymentTransactionEntity,
  Subscription,
  SubscriptionEntity,
  Transaction,
  TransactionEntity,
} from '../entities/subscription';
import { PaymentStatus, PlanTier, SubscriptionStatus, UserRole } from '../enum';

@Injectable()
export class SubscriptionRepository {
  constructor(
    @InjectRepository(SubscriptionEntity)
    private readonly subscriptionRepository: MongoRepository<SubscriptionEntity>,
    @InjectRepository(PaymentTransactionEntity)
    private readonly paymentRepository: MongoRepository<PaymentTransactionEntity>,
    @InjectRepository(TransactionEntity)
    private readonly transactionRepository: MongoRepository<TransactionEntity>,
  ) {}

  async createSubscription(input: {
    userId: string;
    userRole: UserRole;
    planId: string;
    tier: PlanTier;
  }): Promise<Subscription> {
    const subscription = this.subscriptionRepository.create({
      userId: input.userId,
      userRole: input.userRole,
      planId: input.planId,
      tier: input.tier,
      status: 'DRAFT',
    });

    const saved = await this.subscriptionRepository.save(subscription);
    return this.toSubscription(saved);
  }

  async findSubscriptionById(id: string): Promise<Subscription | undefined> {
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
  ): Promise<Subscription | undefined> {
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
  ): Promise<Subscription | undefined> {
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
  ): Promise<Subscription | undefined> {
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
      approvedBy?: string;
      approvedAt?: Date;
      tokenBalance?: number;
      rejectionReason?: string;
      startAt?: Date;
      expAt?: Date;
      transactionHash?: string;
    },
  ): Promise<Subscription | undefined> {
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
  ): Promise<Subscription[]> {
    const subscriptions = status
      ? await this.subscriptionRepository.find({ where: { status } })
      : await this.subscriptionRepository.find();

    return subscriptions
      .sort(
        (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
      )
      .map((subscription) => this.toSubscription(subscription));
  }

  async createPayment(input: {
    subscriptionId: string;
    userId: string;
    amount: number;
    currency: string;
    transactionHash?: string;
    receiptUrl?: string;
    receiptKey?: string;
    status: PaymentStatus;
    paidAt?: Date;
  }): Promise<PaymentTransaction> {
    const payment = this.paymentRepository.create({
      subscriptionId: this.toObjectId(input.subscriptionId),
      userId: input.userId,
      amount: input.amount,
      currency: input.currency,
      transactionHash: input.transactionHash ?? randomUUID(),
      receiptUrl: input.receiptUrl,
      receiptKey: input.receiptKey,
      status: input.status,
      paidAt: input.paidAt,
    });

    const saved = await this.paymentRepository.save(payment);
    return this.toPayment(saved);
  }

  async findPaymentById(id: string): Promise<PaymentTransaction | undefined> {
    const payment = await this.paymentRepository.findOneBy(
      this.byObjectId<PaymentTransactionEntity>(id),
    );

    return payment ? this.toPayment(payment) : undefined;
  }

  async findLatestPaymentForSubscription(
    subscriptionId: string,
  ): Promise<PaymentTransaction | undefined> {
    const payments = await this.paymentRepository.find({
      where: { subscriptionId: this.toObjectId(subscriptionId) },
    });

    const latest = payments.sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
    )[0];

    return latest ? this.toPayment(latest) : undefined;
  }

  async updatePaymentStatus(
    id: string,
    status: PaymentStatus,
    paidAt?: Date,
  ): Promise<PaymentTransaction | undefined> {
    const payment = await this.paymentRepository.findOneBy(
      this.byObjectId<PaymentTransactionEntity>(id),
    );

    if (!payment) {
      return undefined;
    }

    const updated = this.paymentRepository.merge(payment, { status, paidAt });
    const saved = await this.paymentRepository.save(updated);
    return this.toPayment(saved);
  }

  async createTransaction(input: {
    subscriptionId: string;
    userId: string;
    planId: string;
    amount: number;
    currency: string;
    status: PaymentStatus;
  }): Promise<Transaction> {
    const transaction = this.transactionRepository.create({
      subscriptionId: this.toObjectId(input.subscriptionId),
      userId: input.userId,
      planId: input.planId,
      amount: input.amount,
      currency: input.currency,
      status: input.status,
    });

    const saved = await this.transactionRepository.save(transaction);
    return this.toTransaction(saved);
  }

  async findTransactionById(id: string): Promise<Transaction | undefined> {
    const transaction = await this.transactionRepository.findOneBy(
      this.byObjectId<TransactionEntity>(id),
    );

    return transaction ? this.toTransaction(transaction) : undefined;
  }

  async updateTransactionStatus(
    id: string,
    status: PaymentStatus,
    paidAt?: Date,
    transactionHash?: string,
  ): Promise<Transaction | undefined> {
    const transaction = await this.transactionRepository.findOneBy(
      this.byObjectId<TransactionEntity>(id),
    );

    if (!transaction) {
      return undefined;
    }

    const resolvedHash =
      transactionHash ??
      transaction.transactionHash ??
      (status === 'SUCCESS' ? randomUUID() : undefined);

    const updated = this.transactionRepository.merge(transaction, {
      status,
      paidAt,
      transactionHash: resolvedHash,
    });

    const saved = await this.transactionRepository.save(updated);
    return this.toTransaction(saved);
  }

  private toSubscription(subscription: SubscriptionEntity): Subscription {
    return {
      id: subscription.id.toHexString(),
      userId: subscription.userId,
      planId: this.formatStoredId(subscription.planId),
      approvedBy: subscription.approvedBy,
      approvedAt: this.toOptionalISOString(subscription.approvedAt),
      userRole: subscription.userRole,
      tier: subscription.tier,
      status: subscription.status,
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

  private toPayment(payment: PaymentTransactionEntity): PaymentTransaction {
    return {
      id: payment.id.toHexString(),
      subscriptionId: payment.subscriptionId.toHexString(),
      userId: payment.userId,
      amount: payment.amount,
      currency: payment.currency,
      transactionHash: payment.transactionHash,
      receiptUrl: payment.receiptUrl,
      receiptKey: payment.receiptKey,
      status: payment.status,
      paidAt: this.toOptionalISOString(payment.paidAt),
      createdAt: this.toISOString(payment.createdAt),
    };
  }

  private toTransaction(transaction: TransactionEntity): Transaction {
    return {
      id: transaction.id.toHexString(),
      subscriptionId: transaction.subscriptionId.toHexString(),
      userId: transaction.userId,
      planId: this.formatStoredId(transaction.planId),
      amount: transaction.amount,
      currency: transaction.currency,
      status: transaction.status,
      transactionHash: transaction.transactionHash,
      paidAt: this.toOptionalISOString(transaction.paidAt),
      createdAt: this.toISOString(transaction.createdAt),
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
