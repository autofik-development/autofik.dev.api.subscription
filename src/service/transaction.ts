import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { Transaction } from '../entities/transaction';
import { TransactionRepository } from '../repository/transaction';

export interface CreateTransactionInput {
  subscriptionId: string;
  userId: string;
  planId: string;
  amount: number;
  currency: string;
  status: Transaction['status'];
}

export interface CreateSubscriptionTransactionInput {
  subscriptionId: string;
  userId: string;
  planId: string;
  amount: number;
  currency: string;
}

@Injectable()
export class TransactionService {
  constructor(private readonly transactionRepository: TransactionRepository) {}

  async createTransaction(input: CreateTransactionInput): Promise<Transaction> {
    return this.transactionRepository.createTransaction(input);
  }

  async createSubscriptionTransaction(
    input: CreateSubscriptionTransactionInput,
  ): Promise<Transaction> {
    return this.createTransaction({
      ...input,
      status: 'DRAFT',
    });
  }

  async getTransaction(transactionId: string): Promise<Transaction> {
    this.assertObjectId(transactionId, 'transactionId');

    const transaction =
      await this.transactionRepository.findTransactionById(transactionId);

    if (!transaction) {
      throw new NotFoundException(
        `Transaction with id ${transactionId} not found`,
      );
    }

    return transaction;
  }

  async findTransactionById(
    transactionId: string,
  ): Promise<Transaction | undefined> {
    return this.transactionRepository.findTransactionById(transactionId);
  }

  async updateTransactionStatus(
    transactionId: string,
    status: Transaction['status'],
    updatedAt?: Date,
  ): Promise<Transaction | undefined> {
    return this.transactionRepository.updateTransactionStatus(
      transactionId,
      status,
      updatedAt,
    );
  }

  private assertObjectId(value: string, field: string): void {
    if (!ObjectId.isValid(value)) {
      throw new BadRequestException(`${field} must be a valid ObjectId`);
    }
  }
}
