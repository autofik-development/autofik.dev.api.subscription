import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  CurrentUserDto,
  PaymentTransactionDto,
  SubscriptionDto,
  TransactionDto,
} from '../../../src/dto';
import type { PaymentRepository } from '../../../src/repository/payment.repository';
import type { SubscriptionRepository } from '../../../src/repository/subscription.repository';
import { PaymentService } from '../../../src/service/payment.service';
import type { PlanService } from '../../../src/service/plan.service';
import type { TelegramService } from '../../../src/service/telegram.service';
import type { TransactionService } from '../../../src/service/transaction.service';
import type { RabbitMQService } from '../../../src/utils/rabbitmq.service';
import type { RedisService } from '../../../src/utils/redis.service';
import type { S3Service, UploadableFile } from '../../../src/utils/s3.service';

describe('PaymentService', () => {
  const subId = '507f1f77bcf86cd799439011';
  const txId = '507f1f77bcf86cd799439022';
  const payId = '507f1f77bcf86cd799439033';
  const user: CurrentUserDto = { id: 'user-1', role: 'MECHANIC' };
  const validJpeg: UploadableFile = {
    originalname: 'photo.heic',
    mimetype: 'application/octet-stream',
    buffer: Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(16, 1),
    ]),
    size: 20,
  };

  const baseSub = (
    overrides: Partial<SubscriptionDto> = {},
  ): SubscriptionDto => ({
    id: subId,
    userId: 'user-1',
    planId: 'plan_mech_pro',
    userRole: 'MECHANIC',
    tier: 'Pro',
    status: 'DRAFT',
    state: 'CREATED',
    tokenBalance: 1200,
    transactionId: txId,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const baseTx = (): TransactionDto => ({
    id: txId,
    subscriptionId: subId,
    userId: 'user-1',
    planId: 'plan_mech_pro',
    amount: 99,
    currency: 'USD',
    status: 'DRAFT',
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  const basePayment = (
    overrides: Partial<PaymentTransactionDto> = {},
  ): PaymentTransactionDto => ({
    id: payId,
    subscriptionId: subId,
    userId: 'user-1',
    amount: 99,
    currency: 'USD',
    receiptKey: 'payment-receipts/2026-01-01/abc.jpg',
    receiptUrl:
      'https://cdn.test.invalid/receipts/payment-receipts/2026-01-01/abc.jpg',
    approvalDeadline: '2026-01-02T00:00:00.000Z',
    status: 'PENDING',
    billingState: 'PAYMENT_SUBMITTED',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const createDeps = () => {
    const paymentRepository = {
      createPayment: jest.fn(),
      findPaymentById: jest.fn(),
      findLatestPaymentForSubscription: jest.fn(),
      findLatestPaymentsForSubscriptions: jest.fn(),
      updatePaymentStatus: jest.fn(),
      updatePaymentApproval: jest.fn(),
      findPendingPaymentsPastDeadline: jest.fn(),
      updateBillingState: jest.fn(),
    };
    const subscriptionRepository = {
      findSubscriptionById: jest.fn(),
      transitionSubscriptionStatus: jest.fn(),
    };
    const transactionService = {
      getTransaction: jest.fn(),
      updateTransactionStatus: jest.fn(),
    };
    const redisService = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    const s3Service = {
      uploadPaymentReceipt: jest.fn(),
    };
    const rabbitMQService = {
      publish: jest.fn(),
      subscribe: jest.fn<
        Promise<void>,
        [string, string, (payload: unknown) => Promise<void>]
      >(() => Promise.resolve()),
    };
    const telegram = {
      notifyPayment: jest.fn().mockResolvedValue(undefined),
    };
    const planService = {
      getPlan: jest.fn(),
    };

    const service = new PaymentService(
      paymentRepository as unknown as PaymentRepository,
      subscriptionRepository as unknown as SubscriptionRepository,
      transactionService as unknown as TransactionService,
      redisService as unknown as RedisService,
      s3Service as unknown as S3Service,
      rabbitMQService as unknown as RabbitMQService,
      telegram as unknown as TelegramService,
      planService as unknown as PlanService,
    );

    return {
      service,
      paymentRepository,
      subscriptionRepository,
      transactionService,
      redisService,
      s3Service,
      rabbitMQService,
      telegram,
      planService,
    };
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('subscribes to approval queue on init and clears timer on destroy', async () => {
    const { service, rabbitMQService } = createDeps();
    await service.onModuleInit();

    expect(rabbitMQService.subscribe).toHaveBeenCalledWith(
      'payment.approval.requested.queue',
      'payment.approval.requested',
      expect.any(Function),
    );

    service.onModuleDestroy();
  });

  it('submitPayment uploads validated receipt, creates PENDING payment, publishes events, and notifies Telegram', async () => {
    const {
      service,
      subscriptionRepository,
      transactionService,
      s3Service,
      paymentRepository,
      rabbitMQService,
      telegram,
      redisService,
    } = createDeps();

    const pendingSub = baseSub({
      status: 'PENDING',
      state: 'PAYMENT_PENDING_APPROVAL',
    });
    const createdPayment = basePayment();

    subscriptionRepository.findSubscriptionById.mockResolvedValue(baseSub());
    transactionService.getTransaction.mockResolvedValue(baseTx());
    subscriptionRepository.transitionSubscriptionStatus.mockResolvedValue(
      pendingSub,
    );
    s3Service.uploadPaymentReceipt.mockResolvedValue({
      receiptKey: createdPayment.receiptKey,
      receiptUrl: createdPayment.receiptUrl,
    });
    paymentRepository.createPayment.mockResolvedValue(createdPayment);

    const res = await service.submitPayment(
      user,
      { subscriptionId: subId },
      validJpeg,
    );

    expect(s3Service.uploadPaymentReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        originalname: 'receipt.jpg',
        mimetype: 'image/jpeg',
      }),
    );
    expect(paymentRepository.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionId: subId,
        userId: 'user-1',
        amount: 99,
        currency: 'USD',
        status: 'PENDING',
        billingState: 'PAYMENT_SUBMITTED',
      }),
    );
    expect(transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      txId,
      'PENDING',
    );
    expect(paymentRepository.updateBillingState).toHaveBeenCalledWith(
      payId,
      'PENDING_APPROVAL',
    );
    expect(rabbitMQService.publish).toHaveBeenCalledWith(
      'payment.approval.requested',
      expect.objectContaining({ paymentId: payId, subscriptionId: subId }),
    );
    expect(rabbitMQService.publish).toHaveBeenCalledWith(
      'subscription.pending_approval',
      expect.objectContaining({ paymentId: payId, subscriptionId: subId }),
    );
    expect(telegram.notifyPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionId: subId,
        paymentId: payId,
        receipt: expect.objectContaining({
          filename: 'receipt.jpg',
        }) as unknown,
      }),
    );
    expect(redisService.del).toHaveBeenCalledWith(`subscription:${subId}`);
    expect(res).toEqual({ subscription: pendingSub, payment: createdPayment });
  });

  it('submitPayment validates id, ownership, DRAFT status, transaction, receipt presence, and rolls back on failure', async () => {
    const {
      service,
      subscriptionRepository,
      transactionService,
      s3Service,
      redisService,
    } = createDeps();

    await expect(
      service.submitPayment(user, { subscriptionId: 'bad' }, validJpeg),
    ).rejects.toThrow(BadRequestException);

    // Other owner -> 403 (also exercises Redis cache read hit)
    redisService.get.mockResolvedValueOnce(baseSub({ userId: 'other-user' }));
    await expect(
      service.submitPayment(user, { subscriptionId: subId }, validJpeg),
    ).rejects.toThrow(ForbiddenException);

    // Non-DRAFT -> 400
    redisService.get.mockResolvedValueOnce(baseSub({ status: 'PENDING' }));
    await expect(
      service.submitPayment(user, { subscriptionId: subId }, validJpeg),
    ).rejects.toThrow(BadRequestException);

    // Missing transactionId -> 404
    redisService.get.mockResolvedValueOnce(
      baseSub({ transactionId: undefined }),
    );
    await expect(
      service.submitPayment(user, { subscriptionId: subId }, validJpeg),
    ).rejects.toThrow(NotFoundException);

    // Missing receipt -> 400
    subscriptionRepository.findSubscriptionById.mockResolvedValue(baseSub());
    transactionService.getTransaction.mockResolvedValue(baseTx());
    await expect(
      service.submitPayment(user, { subscriptionId: subId }),
    ).rejects.toThrow(BadRequestException);

    // Untrusted receiptUrl -> 400
    await expect(
      service.submitPayment(user, {
        subscriptionId: subId,
        receiptUrl: 'https://evil.example/a.jpg',
      }),
    ).rejects.toThrow(BadRequestException);

    // Lost CAS race -> 400
    subscriptionRepository.transitionSubscriptionStatus.mockResolvedValueOnce(
      undefined,
    );
    await expect(
      service.submitPayment(user, { subscriptionId: subId }, validJpeg),
    ).rejects.toThrow(BadRequestException);

    // S3 error rolls subscription back from PENDING -> DRAFT
    const pendingSub = baseSub({ status: 'PENDING' });
    subscriptionRepository.transitionSubscriptionStatus
      .mockResolvedValueOnce(pendingSub)
      .mockResolvedValueOnce(baseSub());
    s3Service.uploadPaymentReceipt.mockRejectedValueOnce(new Error('S3 down'));

    await expect(
      service.submitPayment(user, { subscriptionId: subId }, validJpeg),
    ).rejects.toThrow('S3 down');
    expect(
      subscriptionRepository.transitionSubscriptionStatus,
    ).toHaveBeenLastCalledWith(pendingSub, {
      status: 'DRAFT',
      state: 'CREATED',
    });
  });

  it('getPayment enforces ObjectId, 404, ownership, and enriches plan metadata with fallback', async () => {
    const { service, paymentRepository, subscriptionRepository, planService } =
      createDeps();

    await expect(service.getPayment(user, 'bad')).rejects.toThrow(
      BadRequestException,
    );

    paymentRepository.findPaymentById.mockResolvedValueOnce(undefined);
    await expect(service.getPayment(user, payId)).rejects.toThrow(
      NotFoundException,
    );

    paymentRepository.findPaymentById.mockResolvedValueOnce(
      basePayment({ userId: 'other' }),
    );
    await expect(service.getPayment(user, payId)).rejects.toThrow(
      ForbiddenException,
    );

    paymentRepository.findPaymentById.mockResolvedValue(basePayment());
    subscriptionRepository.findSubscriptionById.mockResolvedValue(baseSub());
    planService.getPlan.mockResolvedValueOnce({
      name: 'Mechanic Pro',
      tier: 'Pro',
      tokenCredit: 1200,
      qrImage: 'https://qr.test/pro.png',
      deepLink: 'autofik://pro',
    });

    await expect(service.getPayment(user, payId)).resolves.toMatchObject({
      id: payId,
      planName: 'Mechanic Pro',
      tier: 'Pro',
      tokenCredit: 1200,
    });

    planService.getPlan.mockRejectedValueOnce(new Error('plan error'));
    await expect(service.getPayment(user, payId)).resolves.toEqual(
      basePayment(),
    );
  });

  it('handleApprovalRequested updates payment approval deadline when found', async () => {
    const { service, paymentRepository, rabbitMQService } = createDeps();
    await service.onModuleInit();
    const subscribeCall = rabbitMQService.subscribe.mock.calls[0];
    const handler = subscribeCall?.[2];
    expect(handler).toBeDefined();
    if (!handler) {
      throw new Error('subscribe handler was not registered');
    }

    paymentRepository.findPaymentById
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(basePayment());

    await handler({
      eventType: 'payment.approval.requested',
      paymentId: payId,
      subscriptionId: subId,
      deadline: '2026-01-05T00:00:00.000Z',
    });
    expect(paymentRepository.updatePaymentApproval).not.toHaveBeenCalled();

    await handler({
      eventType: 'payment.approval.requested',
      paymentId: payId,
      subscriptionId: subId,
      deadline: '2026-01-05T00:00:00.000Z',
    });
    expect(paymentRepository.updatePaymentApproval).toHaveBeenCalledWith(
      payId,
      {
        approvalDeadline: new Date('2026-01-05T00:00:00.000Z'),
      },
    );

    service.onModuleDestroy();
  });

  it('checkTimeouts expires overdue PENDING subscriptions and publishes timeout events', async () => {
    const {
      service,
      paymentRepository,
      subscriptionRepository,
      transactionService,
      rabbitMQService,
      redisService,
    } = createDeps();

    const overdue = basePayment();
    paymentRepository.findPendingPaymentsPastDeadline.mockResolvedValue([
      overdue,
    ]);
    subscriptionRepository.findSubscriptionById.mockResolvedValue(
      baseSub({ status: 'PENDING', state: 'PAYMENT_PENDING_APPROVAL' }),
    );
    subscriptionRepository.transitionSubscriptionStatus.mockResolvedValue(
      baseSub({ status: 'EXPIRED', state: 'EXPIRED' }),
    );

    await (
      service as unknown as { checkTimeouts: () => Promise<void> }
    ).checkTimeouts();

    expect(paymentRepository.updatePaymentStatus).toHaveBeenCalledWith(
      payId,
      'FAILED',
    );
    expect(paymentRepository.updateBillingState).toHaveBeenCalledWith(
      payId,
      'TIMEOUT',
    );
    expect(transactionService.updateTransactionStatus).toHaveBeenCalledWith(
      txId,
      'FAILED',
    );
    expect(redisService.del).toHaveBeenCalledWith(`subscription:${subId}`);
    expect(rabbitMQService.publish).toHaveBeenCalledWith(
      'payment.approval.timeout',
      expect.objectContaining({ paymentId: payId, subscriptionId: subId }),
    );
    expect(rabbitMQService.publish).toHaveBeenCalledWith(
      'subscription.expired',
      expect.objectContaining({ subscriptionId: subId, state: 'EXPIRED' }),
    );
  });
});
