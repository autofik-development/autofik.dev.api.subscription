import { invalidateCurrent } from '../utils/current-subscription-cache';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import { ObjectId } from 'mongodb';
import { randomUUID } from 'crypto';
import type { BillingState } from '../enum';
import {
  CurrentUserDto,
  SubscriptionDto,
  CreatePaymentDto,
  PaymentTransactionDto,
  PaymentApprovalRequestedEventDto,
  SubscriptionPendingApprovalEventDto,
} from '../dto';
import { PaymentRepository } from '../repository/payment.repository';
import { SubscriptionRepository } from '../repository/subscription.repository';
import { RedisService } from '../utils/redis.service';
import { S3Service, UploadableFile } from '../utils/s3.service';
import {
  validateReceipt,
  assertTrustedReceiptReference,
} from '../utils/receipt-validation.util';
import { TransactionService } from './transaction.service';
import { RabbitMQService } from '../utils/rabbitmq.service';
import { PlanService } from './plan.service';
import { TelegramService } from './telegram.service';

export interface CreatePaymentRecordInput {
  subscriptionId: string;
  userId: string;
  amount: number;
  currency: string;
  transactionHash?: string;
  receiptUrl?: string;
  receiptKey?: string;
  status: PaymentTransactionDto['status'];
  billingState: BillingState;
  paidAt: Date;
}

export interface PaymentSubmission {
  subscription: SubscriptionDto;
  payment: PaymentTransactionDto;
}

const CACHE_TTL_SECONDS = 60;

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly paymentRepository: PaymentRepository,
    private readonly subscriptionRepository: SubscriptionRepository,
    private readonly transactionService: TransactionService,
    private readonly redisService: RedisService,
    private readonly s3Service: S3Service,
    private readonly rabbitMQService: RabbitMQService,
    private readonly telegram: TelegramService,
    @Optional() private readonly planService?: PlanService,
  ) {}

  async submitPayment(
    user: CurrentUserDto,
    input: CreatePaymentDto,
    receipt?: UploadableFile,
  ): Promise<PaymentSubmission> {
    this.assertObjectId(input.subscriptionId, 'subscriptionId');

    const subscription = await this.getOwnedSubscription(
      user,
      input.subscriptionId,
    );

    if (subscription.status !== 'DRAFT') {
      throw new BadRequestException(
        'Payment can only be submitted for a draft subscription',
      );
    }

    if (!subscription.transactionId) {
      throw new NotFoundException(
        `Transaction for subscription ${subscription.id} not found`,
      );
    }

    const transaction = await this.transactionService.getTransaction(
      subscription.transactionId,
    );

    if (subscription.tier === 'Free' && transaction.amount === 0) {
      throw new BadRequestException('Free subscriptions do not require payment');
    }

    const hasReceipt = Boolean(
      receipt || input.receiptUrl || input.receiptKey || input.transactionHash,
    );
    if (!hasReceipt) {
      throw new BadRequestException('A receipt is required to confirm payment');
    }

    // Without a file, a receiptUrl / receiptKey sent as text must point at our
    // storage (checked before anything changes).
    if (!receipt) {
      assertTrustedReceiptReference(input);
    }

    const validatedReceipt = receipt ? validateReceipt(receipt) : undefined;

    const claimed =
      await this.subscriptionRepository.transitionSubscriptionStatus(
        subscription,
        { status: 'PENDING', state: 'PAYMENT_PENDING_APPROVAL' },
      );
    if (!claimed) {
      throw new BadRequestException(
        'Payment can only be submitted for a draft subscription',
      );
    }

    try {
      const uploadedReceipt =
        receipt && validatedReceipt
          ? await this.s3Service.uploadPaymentReceipt({
              ...receipt,
              originalname: `receipt.${validatedReceipt.extension}`,
              mimetype: validatedReceipt.mimetype,
            })
          : undefined;

      const receiptUrl = uploadedReceipt?.receiptUrl ?? input.receiptUrl;
      const receiptKey = uploadedReceipt?.receiptKey ?? input.receiptKey;
      const transactionHash = input.transactionHash;

      const payment = await this.createPayment({
        subscriptionId: subscription.id,
        userId: subscription.userId,
        amount: transaction.amount,
        currency: transaction.currency,
        transactionHash,
        receiptUrl,
        receiptKey,
        status: 'PENDING',
        billingState: 'PAYMENT_SUBMITTED',
        paidAt: new Date(),
      });

      this.publishPaymentApprovalRequested(payment);

      await this.transactionService.updateTransactionStatus(
        subscription.transactionId,
        'PENDING',
      );

      await this.paymentRepository.updateBillingState(
        payment.id,
        'PENDING_APPROVAL',
      );

      this.publishSubscriptionPendingApproval(claimed, payment);

      //after usersubmit store in notifyPayment function and handover to telegramservice to send noti
      void this.telegram.notifyPayment({
        subscriptionId: claimed.id,
        userId: claimed.userId,
        paymentId: payment.id,
        amount: payment.amount,
        currency: payment.currency,
        planName: claimed.tier,
        tokens: claimed.tokenBalance,
        receipt:
          receipt && validatedReceipt
            ? {
                buffer: receipt.buffer,
                mimetype: validatedReceipt.mimetype,
                filename: `receipt.${validatedReceipt.extension}`,
              }
            : undefined,
      });

      return { subscription: claimed, payment };
    } catch (error) {
      await this.subscriptionRepository
        .transitionSubscriptionStatus(claimed, {
          status: 'DRAFT',
          state: 'CREATED',
        })
        .catch(() => undefined);
      throw error;
    } finally {
      await invalidateCurrent(this.redisService, subscription.userId);
      await this.invalidateCache(subscription.id);
    }
  }

  async createPayment(
    input: CreatePaymentRecordInput,
  ): Promise<PaymentTransactionDto> {
    const payment = await this.paymentRepository.createPayment(input);
    this.publishPaymentCreated(payment, input.subscriptionId);
    return payment;
  }

  async getPayment(
    user: CurrentUserDto,
    paymentId: string,
  ): Promise<PaymentTransactionDto> {
    this.assertObjectId(paymentId, 'paymentId');

    const payment = await this.paymentRepository.findPaymentById(paymentId);
    if (!payment) {
      throw new NotFoundException(`Payment with id ${paymentId} not found`);
    }

    if (payment.userId !== user.id) {
      throw new ForbiddenException('Payment belongs to another user');
    }

    if (this.planService && payment.subscriptionId) {
      const subscription =
        await this.subscriptionRepository.findSubscriptionById(
          payment.subscriptionId,
        );
      if (subscription?.planId) {
        try {
          const plan = await this.planService.getPlan(
            subscription.planId,
            user,
          );
          return {
            ...payment,
            planName: plan.name,
            tier: plan.tier,
            tokenCredit: plan.tokenCredit,
            qrImage: plan.qrImage,
            deepLink: plan.deepLink,
          };
        } catch {
          return payment;
        }
      }
    }

    return payment;
  }

  async findLatestPaymentForSubscription(
    subscriptionId: string,
  ): Promise<PaymentTransactionDto | undefined> {
    return this.paymentRepository.findLatestPaymentForSubscription(
      subscriptionId,
    );
  }

  async findLatestPaymentsForSubscriptions(
    subscriptionIds: string[],
  ): Promise<Map<string, PaymentTransactionDto>> {
    return this.paymentRepository.findLatestPaymentsForSubscriptions(
      subscriptionIds,
    );
  }

  async updatePaymentStatus(
    paymentId: string,
    status: PaymentTransactionDto['status'],
    paidAt?: Date,
  ): Promise<PaymentTransactionDto | undefined> {
    return this.paymentRepository.updatePaymentStatus(
      paymentId,
      status,
      paidAt,
    );
  }

  private publishPaymentCreated(
    payment: PaymentTransactionDto,
    subscriptionId: string,
  ): void {
    this.logger.log(
      `payment.created paymentId=${payment.id} subscriptionId=${subscriptionId}`,
    );
  }

  private publishPaymentApprovalRequested(payment: PaymentTransactionDto): void {
    const event: PaymentApprovalRequestedEventDto = {
      eventType: 'payment.approval.requested',
      paymentId: payment.id,
      subscriptionId: payment.subscriptionId,
      userId: payment.userId,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      requestedAt: payment.createdAt,
    };

    this.rabbitMQService.publish(event.eventType, event);
    this.logger.log(
      `payment.approval.requested paymentId=${payment.id} subscriptionId=${payment.subscriptionId}`,
    );
  }

  private publishSubscriptionPendingApproval(
    subscription: SubscriptionDto,
    payment: PaymentTransactionDto,
  ): void {
    const event: SubscriptionPendingApprovalEventDto = {
      eventType: 'subscription.pending_approval',
      eventId: randomUUID(),
      subscriptionId: subscription.id,
      userId: subscription.userId,
      paymentId: payment.id,
      state: subscription.state,
      amount: payment.amount,
      currency: payment.currency,
      submittedAt: payment.createdAt,
    };

    this.rabbitMQService.publish(event.eventType, event);
    this.logger.log(
      `subscription.pending_approval published subscriptionId=${subscription.id} userId=${subscription.userId}`,
    );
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

  private async invalidateCache(id: string): Promise<void> {
    try {
      await this.redisService.del(this.subscriptionCacheKey(id));
    } catch (error) {
      this.logger.warn(
        `Cache invalidation failed for subscription ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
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
