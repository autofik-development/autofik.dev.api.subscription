import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import { MongoRepository } from 'typeorm';
import { TransactionEntity } from '../entities/transaction.entity';
import { TransactionDto } from '../dto';
import { PaymentStatus } from '../enum';

@Injectable()
export class TransactionRepository {
  constructor(
    @InjectRepository(TransactionEntity)
    private readonly transactionRepository: MongoRepository<TransactionEntity>,
  ) {}

  async createTransaction(input: {
    subscriptionId: string;
    userId: string;
    planId: string;
    amount: number;
    currency: string;
    status: PaymentStatus;
  }): Promise<TransactionDto> {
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

  async findTransactionById(id: string): Promise<TransactionDto | undefined> {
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
  ): Promise<TransactionDto | undefined> {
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

  async updateTransactionPlan(
    id: string,
    input: { planId: string; amount: number; currency: string },
  ): Promise<TransactionDto | undefined> {
    const transaction = await this.transactionRepository.findOneBy(
      this.byObjectId<TransactionEntity>(id),
    );

    if (!transaction) {
      return undefined;
    }

    const updated = this.transactionRepository.merge(transaction, input);
    const saved = await this.transactionRepository.save(updated);
    return this.toTransaction(saved);
  }

  private toTransaction(transaction: TransactionEntity): TransactionDto {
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
