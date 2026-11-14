import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import { MongoRepository } from 'typeorm';
import { PaymentTransactionEntity } from '../entities/payment.entity';
import { PaymentTransactionDto } from '../dto';
import { BillingState, PaymentStatus } from '../enum';

@Injectable()
export class PaymentRepository {
  constructor(
    @InjectRepository(PaymentTransactionEntity)
    private readonly paymentRepository: MongoRepository<PaymentTransactionEntity>,
  ) {}

  async createPayment(input: {
    subscriptionId: string;
    userId: string;
    amount: number;
    currency: string;
    transactionHash?: string;
    receiptUrl?: string;
    receiptKey?: string;
    approvalDeadline?: Date;
    status: PaymentStatus;
    billingState: BillingState;
    paidAt?: Date;
  }): Promise<PaymentTransactionDto> {
    const payment = this.paymentRepository.create({
      subscriptionId: this.toObjectId(input.subscriptionId),
      userId: input.userId,
      amount: input.amount,
      currency: input.currency,
      transactionHash: input.transactionHash ?? randomUUID(),
      receiptUrl: input.receiptUrl,
      receiptKey: input.receiptKey,
      approvalDeadline: input.approvalDeadline,
      status: input.status,
      billingState: input.billingState,
      paidAt: input.paidAt,
    });

    const saved = await this.paymentRepository.save(payment);
    return this.toPayment(saved);
  }

  async findPaymentById(
    id: string,
  ): Promise<PaymentTransactionDto | undefined> {
    const payment = await this.paymentRepository.findOneBy(
      this.byObjectId<PaymentTransactionEntity>(id),
    );

    return payment ? this.toPayment(payment) : undefined;
  }

  async findLatestPaymentForSubscription(
    subscriptionId: string,
  ): Promise<PaymentTransactionDto | undefined> {
    const [latest] = await this.paymentRepository.find({
      where: { subscriptionId: this.toObjectId(subscriptionId) },
      order: { createdAt: 'DESC' },
      take: 1,
    });

    return latest ? this.toPayment(latest) : undefined;
  }

  /**
   * findLatestPaymentForSubscription for a whole admin list in ONE query
   * instead of one per row; "latest" means the same: the newest createdAt.
   * Keyed by subscription id in toHexString() form, as SubscriptionDto.id is.
   */
  async findLatestPaymentsForSubscriptions(
    subscriptionIds: string[],
  ): Promise<Map<string, PaymentTransactionDto>> {
    const latest = new Map<string, PaymentTransactionDto>();
    const objectIds = subscriptionIds
      .filter((id) => ObjectId.isValid(id))
      .map((id) => this.toObjectId(id));
    if (objectIds.length === 0) {
      return latest;
    }

    const payments = await this.paymentRepository.find({
      where: { subscriptionId: { $in: objectIds } as unknown as ObjectId },
      order: { createdAt: 'DESC' },
    });

    // Newest first, so the first payment seen for a subscription is its latest.
    for (const payment of payments) {
      const subscriptionId = payment.subscriptionId.toHexString();
      if (!latest.has(subscriptionId)) {
        latest.set(subscriptionId, this.toPayment(payment));
      }
    }

    return latest;
  }

  async updatePaymentStatus(
    id: string,
    status: PaymentStatus,
    paidAt?: Date,
  ): Promise<PaymentTransactionDto | undefined> {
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

  async updatePaymentApproval(
    id: string,
    input: {
      status?: PaymentStatus;
      approvalDeadline?: Date;
    },
  ): Promise<PaymentTransactionDto | undefined> {
    const payment = await this.paymentRepository.findOneBy(
      this.byObjectId<PaymentTransactionEntity>(id),
    );

    if (!payment) {
      return undefined;
    }

    const updated = this.paymentRepository.merge(payment, input);
    const saved = await this.paymentRepository.save(updated);
    return this.toPayment(saved);
  }

  async findPendingPaymentsPastDeadline(
    now: Date,
  ): Promise<PaymentTransactionDto[]> {
    const payments = await this.paymentRepository.find({
      where: {
        status: 'PENDING',
        approvalDeadline: { $lt: now } as unknown as Date,
      },
    });

    return payments.map((payment) => this.toPayment(payment));
  }

  async updateBillingState(
    id: string,
    billingState: BillingState,
  ): Promise<PaymentTransactionDto | undefined> {
    const payment = await this.paymentRepository.findOneBy(
      this.byObjectId<PaymentTransactionEntity>(id),
    );

    if (!payment) {
      return undefined;
    }

    const updated = this.paymentRepository.merge(payment, { billingState });
    const saved = await this.paymentRepository.save(updated);
    return this.toPayment(saved);
  }

  private toPayment(payment: PaymentTransactionEntity): PaymentTransactionDto {
    return {
      id: payment.id.toHexString(),
      subscriptionId: payment.subscriptionId.toHexString(),
      userId: payment.userId,
      amount: payment.amount,
      currency: payment.currency,
      transactionHash: payment.transactionHash,
      receiptUrl: payment.receiptUrl,
      receiptKey: payment.receiptKey,
      approvalDeadline: this.toOptionalISOString(payment.approvalDeadline),
      status: payment.status,
      billingState: payment.billingState,
      paidAt: this.toOptionalISOString(payment.paidAt),
      createdAt: this.toISOString(payment.createdAt),
    };
  }

  private toObjectId(id: string): ObjectId {
    return new ObjectId(id);
  }

  private byObjectId<T>(id: string | ObjectId): Partial<T> {
    const objectId = typeof id === 'string' ? this.toObjectId(id) : id;
    return { _id: objectId } as unknown as Partial<T>;
  }

  private toISOString(value: Date | undefined): string {
    return (value ?? new Date()).toISOString();
  }

  private toOptionalISOString(value: Date | undefined): string | undefined {
    return value ? value.toISOString() : undefined;
  }
}
