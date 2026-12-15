import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  CurrentUserDto,
  PaymentTransactionDto,
  PlanDto,
  SubscriptionDto,
  TransactionDto,
} from '../../../src/dto';
import type { SubscriptionRepository } from '../../../src/repository/subscription.repository';
import type { PaymentService } from '../../../src/service/payment.service';
import type { PlanService } from '../../../src/service/plan.service';
import { SubscriptionService } from '../../../src/service/subscription.service';
import type { TransactionService } from '../../../src/service/transaction.service';
import type { OneSignalService } from '../../../src/utils/one-signal.service';
import type { RabbitMQService } from '../../../src/utils/rabbitmq.service';
import type { RedisService } from '../../../src/utils/redis.service';

describe('SubscriptionService', () => {
  const subId = '507f1f77bcf86cd799439011';
  const txId = '507f1f77bcf86cd799439022';
  const payId = '507f1f77bcf86cd799439033';
  const user: CurrentUserDto = { id: 'user-1', role: 'MECHANIC' };

  const proPlan: PlanDto = {
    id: 'plan_mech_pro',
    key: 'mech-pro',
    slug: 'mechanic-pro',
    name: 'Mechanic Pro',
    tier: 'Pro',
    userRole: 'MECHANIC',
    price: 99,
    currency: 'USD',
    tokenCredit: 1200,
    billingCycle: 'YEARLY',
    qrImage: 'https://qr.test/pro.png',
    deepLink: 'autofik://pro',
    features: [],
  };

  const monthlyPlan: PlanDto = {
    ...proPlan,
    id: 'plan_mech_std',
    key: 'mech-std',
    name: 'Mechanic Standard',
    tier: 'Standard',
    price: 29,
    tokenCredit: 200,
    billingCycle: 'MONTHLY',
  };

  const makeSub = (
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

  const makePayment = (
    overrides: Partial<PaymentTransactionDto> = {},
  ): PaymentTransactionDto => ({
    id: payId,
    subscriptionId: subId,
    userId: 'user-1',
    amount: 99,
    currency: 'USD',
    receiptUrl: 'https://cdn.test/r.jpg',
    approvalDeadline: '2026-01-02T00:00:00.000Z',
    status: 'PENDING',
    billingState: 'PENDING_APPROVAL',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const makeTx = (overrides: Partial<TransactionDto> = {}): TransactionDto => ({
    id: txId,
    subscriptionId: subId,
    userId: 'user-1',
    planId: 'plan_mech_pro',
    amount: 99,
    currency: 'USD',
    status: 'SUCCESS',
    transactionHash: 'tx-hash-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const createDeps = () => {
    const subscriptionRepository = {
      createSubscription: jest.fn(),
      findSubscriptionById: jest.fn(),
      findLatestSubscriptionForUser: jest.fn(),
      findOpenSubscriptionForUser: jest.fn(),
      updateSubscriptionPlan: jest.fn(),
      updateSubscriptionTransactionId: jest.fn(),
      transitionSubscriptionStatus: jest.fn(),
      setSubscriptionTransactionHash: jest.fn(),
      findSubscriptionsByStatus: jest.fn(),
    };
    const redisService = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
      setIfAbsent: jest.fn().mockResolvedValue(true),
      del: jest.fn().mockResolvedValue(undefined),
    };
    const planService = {
      getPlans: jest.fn().mockResolvedValue([proPlan, monthlyPlan]),
      getPlan: jest.fn().mockResolvedValue(proPlan),
      getVerifiedPlan: jest.fn().mockResolvedValue(proPlan),
    };
    const transactionService = {
      createSubscriptionTransaction: jest.fn(),
      updateTransactionPlan: jest.fn(),
      updateTransactionStatus: jest.fn(),
    };
    const paymentService = {
      findLatestPaymentForSubscription: jest.fn(),
      findLatestPaymentsForSubscriptions: jest.fn(),
      updatePaymentStatus: jest.fn(),
    };
    const rabbitMQService = {
      publish: jest.fn(),
    };
    const oneSignalService = {
      notify: jest.fn().mockResolvedValue(undefined),
    };

    const service = new SubscriptionService(
      subscriptionRepository as unknown as SubscriptionRepository,
      redisService as unknown as RedisService,
      planService as unknown as PlanService,
      transactionService as unknown as TransactionService,
      paymentService as unknown as PaymentService,
      rabbitMQService as unknown as RabbitMQService,
      oneSignalService as unknown as OneSignalService,
    );

    return {
      service,
      subscriptionRepository,
      redisService,
      planService,
      transactionService,
      paymentService,
      rabbitMQService,
      oneSignalService,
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

  describe('createSubscription', () => {
    it('creates a new DRAFT subscription with linked transaction and releases lock', async () => {
      const {
        service,
        subscriptionRepository,
        transactionService,
        redisService,
      } = createDeps();
      const draft = makeSub({ transactionId: undefined });
      const linked = makeSub();

      subscriptionRepository.findOpenSubscriptionForUser.mockResolvedValue(
        undefined,
      );
      subscriptionRepository.createSubscription.mockResolvedValue(draft);
      transactionService.createSubscriptionTransaction.mockResolvedValue(
        makeTx({ status: 'DRAFT' }),
      );
      subscriptionRepository.updateSubscriptionTransactionId.mockResolvedValue(
        linked,
      );

      const res = await service.createSubscription(user, {
        planId: 'plan_mech_pro',
      });

      expect(redisService.setIfAbsent).toHaveBeenCalledWith(
        'subscription:create-lock:user-1',
        1,
        10,
      );
      expect(redisService.del).toHaveBeenCalledWith(
        'subscription:create-lock:user-1',
      );
      expect(res).toMatchObject({
        id: subId,
        planName: 'Mechanic Pro',
        amount: 99,
        currency: 'USD',
        tokenCredit: 1200,
      });
    });

    it('reuses existing DRAFT subscription and updates its plan and transaction', async () => {
      const {
        service,
        subscriptionRepository,
        transactionService,
        planService,
        redisService,
      } = createDeps();
      planService.getVerifiedPlan.mockResolvedValue(monthlyPlan);
      subscriptionRepository.findOpenSubscriptionForUser.mockResolvedValue(
        makeSub({ status: 'DRAFT' }),
      );
      subscriptionRepository.updateSubscriptionPlan.mockResolvedValue(
        makeSub({
          planId: 'plan_mech_std',
          tier: 'Standard',
          tokenBalance: 200,
        }),
      );

      const res = await service.createSubscription(user, {
        planId: 'plan_mech_std',
      });

      expect(transactionService.updateTransactionPlan).toHaveBeenCalledWith(
        txId,
        { planId: 'plan_mech_std', amount: 29, currency: 'USD' },
      );
      expect(redisService.del).toHaveBeenCalledWith(`subscription:${subId}`);
      expect(res.planId).toBe('plan_mech_std');
      expect(res.amount).toBe(29);
    });

    it('rejects non-string planId, concurrent lock contention, and ACTIVE/PENDING open subscriptions', async () => {
      const { service, subscriptionRepository, redisService } = createDeps();

      await expect(
        service.createSubscription(user, {
          planId: 123 as unknown as string,
        }),
      ).rejects.toThrow(BadRequestException);

      redisService.setIfAbsent.mockResolvedValueOnce(false);
      await expect(
        service.createSubscription(user, { planId: 'plan_mech_pro' }),
      ).rejects.toThrow(ConflictException);

      subscriptionRepository.findOpenSubscriptionForUser.mockResolvedValueOnce(
        makeSub({ status: 'ACTIVE' }),
      );
      await expect(
        service.createSubscription(user, { planId: 'plan_mech_pro' }),
      ).rejects.toThrow(ConflictException);

      subscriptionRepository.findOpenSubscriptionForUser.mockResolvedValueOnce(
        makeSub({ status: 'PENDING' }),
      );
      await expect(
        service.createSubscription(user, { planId: 'plan_mech_pro' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('changeSubscriptionPlan & getCurrentSubscription', () => {
    it('changes plan on an owned DRAFT subscription', async () => {
      const {
        service,
        subscriptionRepository,
        planService,
        transactionService,
      } = createDeps();
      subscriptionRepository.findSubscriptionById.mockResolvedValue(makeSub());
      planService.getVerifiedPlan.mockResolvedValue(monthlyPlan);
      subscriptionRepository.updateSubscriptionPlan.mockResolvedValue(
        makeSub({ planId: 'plan_mech_std', tier: 'Standard' }),
      );

      const updated = await service.changeSubscriptionPlan(user, subId, {
        planId: 'plan_mech_std',
      });

      expect(transactionService.updateTransactionPlan).toHaveBeenCalled();
      expect(updated.planId).toBe('plan_mech_std');
    });

    it('rejects invalid ObjectId, foreign subscription, and non-DRAFT subscription on changePlan', async () => {
      const { service, subscriptionRepository } = createDeps();

      await expect(
        service.changeSubscriptionPlan(user, 'bad', { planId: 'p' }),
      ).rejects.toThrow(BadRequestException);

      subscriptionRepository.findSubscriptionById.mockResolvedValueOnce(
        makeSub({ userId: 'other' }),
      );
      await expect(
        service.changeSubscriptionPlan(user, subId, { planId: 'p' }),
      ).rejects.toThrow(ForbiddenException);

      subscriptionRepository.findSubscriptionById.mockResolvedValueOnce(
        makeSub({ status: 'PENDING' }),
      );
      await expect(
        service.changeSubscriptionPlan(user, subId, { planId: 'p' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('getCurrentSubscription throws 404 when absent and merges plan + payment when found', async () => {
      const { service, subscriptionRepository, paymentService } = createDeps();

      subscriptionRepository.findLatestSubscriptionForUser.mockResolvedValueOnce(
        undefined,
      );
      await expect(service.getCurrentSubscription(user)).rejects.toThrow(
        NotFoundException,
      );

      subscriptionRepository.findLatestSubscriptionForUser.mockResolvedValueOnce(
        makeSub(),
      );
      paymentService.findLatestPaymentForSubscription.mockResolvedValueOnce(
        makePayment(),
      );

      const current = await service.getCurrentSubscription(user);
      expect(current).toMatchObject({
        id: subId,
        planName: 'Mechanic Pro',
        paymentId: payId,
        receiptUrl: 'https://cdn.test/r.jpg',
      });
    });
  });

  describe('listAdminSubscriptions', () => {
    it('returns empty array early without querying plans or payments', async () => {
      const { service, subscriptionRepository, planService, paymentService } =
        createDeps();
      subscriptionRepository.findSubscriptionsByStatus.mockResolvedValue([]);

      await expect(service.listAdminSubscriptions()).resolves.toEqual([]);
      expect(planService.getPlans).not.toHaveBeenCalled();
      expect(
        paymentService.findLatestPaymentsForSubscriptions,
      ).not.toHaveBeenCalled();
    });

    it('attaches matching plan and latest payment, and degrades gracefully if plan catalog fails', async () => {
      const { service, subscriptionRepository, planService, paymentService } =
        createDeps();
      const sub = makeSub({ planId: ' mech-pro ' });
      subscriptionRepository.findSubscriptionsByStatus.mockResolvedValue([sub]);
      paymentService.findLatestPaymentsForSubscriptions.mockResolvedValue(
        new Map([[subId, makePayment()]]),
      );

      const rows = await service.listAdminSubscriptions('PENDING');
      expect(rows).toEqual([
        expect.objectContaining({
          id: subId,
          plan: proPlan,
          payment: makePayment(),
        }),
      ]);

      planService.getPlans.mockRejectedValueOnce(new Error('plan API down'));
      const degraded = await service.listAdminSubscriptions();
      expect(degraded[0].plan).toBeUndefined();
      expect(degraded[0].payment).toEqual(makePayment());
    });
  });

  describe('approveSubscription & rejectSubscription', () => {
    it('approves PENDING subscription, sets yearly expiration, publishes event, and notifies OneSignal', async () => {
      const {
        service,
        subscriptionRepository,
        paymentService,
        transactionService,
        rabbitMQService,
        oneSignalService,
      } = createDeps();

      const pendingSub = makeSub({
        status: 'PENDING',
        state: 'PAYMENT_PENDING_APPROVAL',
      });
      const activeSub = makeSub({
        status: 'ACTIVE',
        state: 'APPROVED',
        startAt: '2026-01-02T00:00:00.000Z',
        expAt: '2027-01-02T00:00:00.000Z',
        approvedAt: '2026-01-02T00:00:00.000Z',
      });

      subscriptionRepository.findSubscriptionById.mockResolvedValue(pendingSub);
      paymentService.findLatestPaymentForSubscription.mockResolvedValue(
        makePayment(),
      );
      subscriptionRepository.transitionSubscriptionStatus.mockResolvedValue(
        activeSub,
      );
      transactionService.updateTransactionStatus.mockResolvedValue(makeTx());
      paymentService.updatePaymentStatus.mockResolvedValue(
        makePayment({ status: 'SUCCESS' }),
      );

      const res = await service.approveSubscription('admin-1', subId);

      expect(res.subscription.transactionHash).toBe('tx-hash-1');
      expect(
        subscriptionRepository.setSubscriptionTransactionHash,
      ).toHaveBeenCalledWith(subId, 'tx-hash-1');
      expect(rabbitMQService.publish).toHaveBeenCalledWith(
        'subscription.approved',
        expect.objectContaining({
          subscriptionId: subId,
          transactionHash: 'tx-hash-1',
          tokensGranted: 1200,
        }),
      );
      expect(oneSignalService.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          externalUserId: 'user-1',
          data: expect.objectContaining({ status: 'APPROVED' }) as unknown,
        }),
      );
    });

    it('reverts claimed approval when downstream publish fails', async () => {
      const {
        service,
        subscriptionRepository,
        paymentService,
        transactionService,
        rabbitMQService,
      } = createDeps();

      const pendingSub = makeSub({
        status: 'PENDING',
        state: 'PAYMENT_PENDING_APPROVAL',
      });
      const activeSub = makeSub({
        status: 'ACTIVE',
        state: 'APPROVED',
        startAt: '2026-01-02T00:00:00.000Z',
        expAt: '2027-01-02T00:00:00.000Z',
      });

      subscriptionRepository.findSubscriptionById.mockResolvedValue(pendingSub);
      paymentService.findLatestPaymentForSubscription.mockResolvedValue(
        makePayment(),
      );
      subscriptionRepository.transitionSubscriptionStatus
        .mockResolvedValueOnce(activeSub)
        .mockResolvedValueOnce(pendingSub);
      transactionService.updateTransactionStatus.mockResolvedValue(makeTx());
      paymentService.updatePaymentStatus.mockResolvedValue(
        makePayment({ status: 'SUCCESS' }),
      );
      rabbitMQService.publish.mockImplementation(() => {
        throw new Error('broker down');
      });

      await expect(
        service.approveSubscription(undefined, subId),
      ).rejects.toThrow('broker down');

      expect(
        transactionService.updateTransactionStatus,
      ).toHaveBeenLastCalledWith(txId, 'PENDING');
      expect(paymentService.updatePaymentStatus).toHaveBeenLastCalledWith(
        payId,
        'PENDING',
      );
      expect(
        subscriptionRepository.transitionSubscriptionStatus,
      ).toHaveBeenLastCalledWith(activeSub, {
        status: 'PENDING',
        state: 'PAYMENT_PENDING_APPROVAL',
      });
    });

    it('rejects PENDING subscription with valid reason and validates rejection preconditions', async () => {
      const {
        service,
        subscriptionRepository,
        paymentService,
        transactionService,
        rabbitMQService,
        oneSignalService,
      } = createDeps();

      await expect(
        service.rejectSubscription(undefined, subId, {
          reason: 'BAD_REASON' as never,
        }),
      ).rejects.toThrow(BadRequestException);

      const pendingSub = makeSub({
        status: 'PENDING',
        state: 'PAYMENT_PENDING_APPROVAL',
      });
      const rejectedSub = makeSub({
        status: 'REJECTED',
        state: 'REJECTED',
        rejectionReason: 'INVALID_RECEIPT',
      });

      subscriptionRepository.findSubscriptionById.mockResolvedValue(pendingSub);
      paymentService.findLatestPaymentForSubscription.mockResolvedValue(
        makePayment(),
      );
      subscriptionRepository.transitionSubscriptionStatus.mockResolvedValue(
        rejectedSub,
      );
      transactionService.updateTransactionStatus.mockResolvedValue(
        makeTx({ status: 'FAILED' }),
      );
      paymentService.updatePaymentStatus.mockResolvedValue(
        makePayment({ status: 'FAILED' }),
      );

      const res = await service.rejectSubscription(undefined, subId, {
        reason: 'INVALID_RECEIPT',
      });

      expect(res.subscription.status).toBe('REJECTED');
      expect(rabbitMQService.publish).toHaveBeenCalledWith(
        'subscription.expired',
        expect.objectContaining({
          subscriptionId: subId,
          state: 'REJECTED',
        }),
      );
      expect(oneSignalService.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'REJECTED',
            reason: 'INVALID_RECEIPT',
          }) as unknown,
        }),
      );
    });
  });
});
