import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import { MongoRepository } from 'typeorm';
import { PaymentTransactionEntity } from '../entities/payment';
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
      where: { status: 'PENDING' },
    });

    return payments
      .filter(
        (payment) =>
          payment.approvalDeadline instanceof Date &&
          payment.approvalDeadline.getTime() < now.getTime(),
      )
      .map((payment) => this.toPayment(payment));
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
