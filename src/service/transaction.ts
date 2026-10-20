import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { CurrentUserDto, TransactionDto } from '../dto';
import { TransactionRepository } from '../repository/transaction';

export interface CreateTransactionInput {
  subscriptionId: string;
  userId: string;
  planId: string;
  amount: number;
  currency: string;
  status: TransactionDto['status'];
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

  async createTransaction(
    input: CreateTransactionInput,
  ): Promise<TransactionDto> {
    return this.transactionRepository.createTransaction(input);
  }

  async createSubscriptionTransaction(
    input: CreateSubscriptionTransactionInput,
  ): Promise<TransactionDto> {
    return this.createTransaction({
      ...input,
      status: 'DRAFT',
    });
  }

  async getTransaction(transactionId: string): Promise<TransactionDto> {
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

  async getOwnedTransaction(
    user: CurrentUserDto,
    transactionId: string,
  ): Promise<TransactionDto> {
    const transaction = await this.getTransaction(transactionId);
    if (transaction.userId !== user.id) {
      throw new ForbiddenException('Transaction belongs to another user');
    }

    return transaction;
  }

  async updateTransactionPlan(
    transactionId: string,
    input: { planId: string; amount: number; currency: string },
  ): Promise<TransactionDto | undefined> {
    return this.transactionRepository.updateTransactionPlan(
      transactionId,
      input,
    );
  }

  async findTransactionById(
    transactionId: string,
  ): Promise<TransactionDto | undefined> {
    return this.transactionRepository.findTransactionById(transactionId);
  }

  async updateTransactionStatus(
    transactionId: string,
    status: TransactionDto['status'],
    updatedAt?: Date,
  ): Promise<TransactionDto | undefined> {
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
