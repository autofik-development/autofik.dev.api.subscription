import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ObjectId } from 'mongodb';
import {
  CurrentUser,
  Subscription,
} from '../entities/subscription';
import {
  CreatePaymentInput,
  PaymentTransaction,
} from '../entities/payment';
import { PaymentRepository } from '../repository/payment';
import { SubscriptionRepository } from '../repository/subscription';
import { RedisService } from '../utils/redisUtils';
import { S3Service, UploadableFile } from '../utils/s3Utils';
import { TransactionService } from './transaction';

export interface CreatePaymentRecordInput {
  subscriptionId: string;
  userId: string;
  amount: number;
  currency: string;
  receiptUrl?: string;
  receiptKey?: string;
  status: PaymentTransaction['status'];
  paidAt: Date;
}

export interface PaymentSubmission {
  subscription: Subscription;
  payment: PaymentTransaction;
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly paymentRepository: PaymentRepository,
    private readonly subscriptionRepository: SubscriptionRepository,
    private readonly transactionService: TransactionService,
    private readonly redisService: RedisService,
    private readonly s3Service: S3Service,
  ) {}

  async submitPayment(
    user: CurrentUser,
    input: CreatePaymentInput,
    receipt?: UploadableFile,
  ): Promise<PaymentSubmission> {
    this.assertObjectId(input.subscriptionId, 'subscriptionId');

    const subscription = await this.getOwnedSubscription(user, input.subscriptionId);

    if (subscription.status !== 'DRAFT') {
      throw new BadRequestException('Payment can only be submitted for a draft subscription');
    }

    if (!subscription.transactionId) {
      throw new NotFoundException(`Transaction for subscription ${subscription.id} not found`);
    }

    const transaction = await this.transactionService.getTransaction(subscription.transactionId);

    const uploadedReceipt = receipt
      ? await this.s3Service.uploadPaymentReceipt(receipt)
      : undefined;

    const receiptUrl = input.receiptUrl ?? uploadedReceipt?.receiptUrl;
    const receiptKey = input.receiptKey ?? uploadedReceipt?.receiptKey;

    const paymentStatus: PaymentTransaction['status'] = receiptUrl || receiptKey ? 'PENDING' : 'DRAFT';

    const payment = await this.createPayment({
      subscriptionId: subscription.id,
      userId: subscription.userId,
      amount: transaction.amount,
      currency: transaction.currency,
      receiptUrl,
      receiptKey,
      status: paymentStatus,
      paidAt: new Date(),
    });

    // Only move subscription/transaction to PENDING when a receipt exists.
    let updatedSubscription: Subscription = subscription;
    if (receiptUrl || receiptKey) {
      // update transaction to PENDING
      if (subscription.transactionId) {
        await this.transactionService.updateTransactionStatus(
          subscription.transactionId,
          'PENDING',
        );
      }

      const pendingSubscription = await this.subscriptionRepository.updateSubscriptionStatus(subscription.id, { status: 'PENDING' });
      if (!pendingSubscription) {
        throw new NotFoundException(`Subscription with id ${subscription.id} not found`);
      }
      updatedSubscription = pendingSubscription;
    }

    await this.redisService.del(this.subscriptionCacheKey(subscription.id));
    return { subscription: updatedSubscription, payment };
  }

  async createPayment(
    input: CreatePaymentRecordInput,
  ): Promise<PaymentTransaction> {
    const payment = await this.paymentRepository.createPayment(input);
    this.publishPaymentCreated(payment, input.subscriptionId);
    return payment;
  }

  async getPayment(
    user: CurrentUser,
    paymentId: string,
  ): Promise<PaymentTransaction> {
    this.assertObjectId(paymentId, 'paymentId');

    const payment =
      await this.paymentRepository.findPaymentById(paymentId);
    if (!payment) {
      throw new NotFoundException(`Payment with id ${paymentId} not found`);
    }

    if (payment.userId !== user.id) {
      throw new ForbiddenException('Payment belongs to another user');
    }

    return payment;
  }

  async findLatestPaymentForSubscription(
    subscriptionId: string,
  ): Promise<PaymentTransaction | undefined> {
    return this.paymentRepository.findLatestPaymentForSubscription(
      subscriptionId,
    );
  }

  async updatePaymentStatus(
    paymentId: string,
    status: PaymentTransaction['status'],
    paidAt?: Date,
  ): Promise<PaymentTransaction | undefined> {
    return this.paymentRepository.updatePaymentStatus(
      paymentId,
      status,
      paidAt,
    );
  }

  private publishPaymentCreated(
    payment: PaymentTransaction,
    subscriptionId: string,
  ): void {
    this.logger.log(
      `payment.created paymentId=${payment.id} subscriptionId=${subscriptionId}`,
    );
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
    );

    return subscription;
  }

  private subscriptionCacheKey(id: string): string {
    return `subscription:${id}`;
  }

  private assertObjectId(value: string, field: string): void {
    if (!ObjectId.isValid(value)) {
      throw new BadRequestException(`${field} must be a valid ObjectId`);
    }
  }
}