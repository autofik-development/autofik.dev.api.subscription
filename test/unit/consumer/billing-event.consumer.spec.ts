import { Logger } from '@nestjs/common';
import { BillingEventConsumer } from '../../../src/consumer/billing-event.consumer';
import type { SubscriptionDto } from '../../../src/dto';
import type { ProcessedBillingEventRepository } from '../../../src/repository/billing-event.repository';
import type { SubscriptionRepository } from '../../../src/repository/subscription.repository';
import type {
  RabbitMQService,
  SubscribeOptions,
} from '../../../src/utils/rabbitmq.service';
import type { RedisService } from '../../../src/utils/redis.service';

describe('BillingEventConsumer', () => {
  const subId = '507f1f77bcf86cd799439011';
  const billingId = '507f1f77bcf86cd799439099';

  const makeSub = (
    overrides: Partial<SubscriptionDto> = {},
  ): SubscriptionDto => ({
    id: subId,
    userId: 'user-1',
    planId: 'plan_mech_pro',
    userRole: 'MECHANIC',
    tier: 'Pro',
    status: 'ACTIVE',
    state: 'APPROVED',
    tokenBalance: 1200,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const setup = async () => {
    let handler!: (payload: unknown) => Promise<void>;
    let subscribeOptions!: SubscribeOptions;

    const rabbitMQService = {
      subscribe: jest.fn(
        (
          _queue: string,
          _key: string,
          cb: (payload: unknown) => Promise<void>,
          opts: SubscribeOptions,
        ) => {
          handler = cb;
          subscribeOptions = opts;
          return Promise.resolve();
        },
      ),
    };
    const subscriptionRepository = {
      findSubscriptionById: jest.fn(),
      updateFromBillingEvent: jest.fn(),
      setTokenBalance: jest.fn(),
    };
    const processedBillingEventRepository = {
      claim: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined),
    };
    const redisService = {
      del: jest.fn().mockResolvedValue(undefined),
    };

    const consumer = new BillingEventConsumer(
      rabbitMQService as unknown as RabbitMQService,
      subscriptionRepository as unknown as SubscriptionRepository,
      processedBillingEventRepository as unknown as ProcessedBillingEventRepository,
      redisService as unknown as RedisService,
    );

    await consumer.onModuleInit();

    return {
      consumer,
      handler,
      subscribeOptions,
      rabbitMQService,
      subscriptionRepository,
      processedBillingEventRepository,
      redisService,
    };
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registers subscription on billing.* with permanent-error predicate', async () => {
    const { rabbitMQService, handler, subscribeOptions } = await setup();

    expect(rabbitMQService.subscribe).toHaveBeenCalledWith(
      'subscription.billing-events',
      'billing.*',
      expect.any(Function),
      { isPermanentError: expect.any(Function) as unknown },
    );

    await expect(handler(null)).rejects.toThrow('Invalid billing event');
    try {
      await handler([]);
    } catch (err) {
      expect(subscribeOptions.isPermanentError?.(err)).toBe(true);
    }
    expect(subscribeOptions.isPermanentError?.(new Error('mongo down'))).toBe(
      false,
    );
  });

  it('processes subscription.renewed for ACTIVE/EXPIRED and skips DRAFT/PENDING/REJECTED', async () => {
    const { handler, subscriptionRepository, redisService } = await setup();
    const expAt = '2027-01-01T00:00:00.000Z';
    const approvedAt = '2026-06-01T00:00:00.000Z';

    subscriptionRepository.findSubscriptionById.mockResolvedValueOnce(
      makeSub({ status: 'EXPIRED', state: 'EXPIRED' }),
    );
    subscriptionRepository.updateFromBillingEvent.mockResolvedValueOnce(
      makeSub({ status: 'ACTIVE', state: 'APPROVED', tokenBalance: 900 }),
    );

    await handler({
      eventType: 'subscription.renewed',
      eventId: 'evt-1',
      subscriptionId: subId,
      expAt,
      approvedAt,
      tokenBalance: 900,
    });

    expect(subscriptionRepository.updateFromBillingEvent).toHaveBeenCalledWith(
      subId,
      {
        status: 'ACTIVE',
        state: 'APPROVED',
        expAt: new Date(expAt),
        tokenBalance: 900,
        tokenBalanceAt: new Date(approvedAt),
      },
    );
    expect(redisService.del).toHaveBeenCalledWith(`subscription:${subId}`);

    subscriptionRepository.findSubscriptionById.mockResolvedValueOnce(
      makeSub({ status: 'REJECTED', state: 'REJECTED' }),
    );
    await handler({
      eventType: 'subscription.renewed',
      eventId: 'evt-2',
      subscriptionId: subId,
      expAt,
    });
    expect(subscriptionRepository.updateFromBillingEvent).toHaveBeenCalledTimes(
      1,
    );
  });

  it('processes subscription.plan_changed and validates planId, tier, and expAt', async () => {
    const { handler, subscriptionRepository } = await setup();

    await expect(
      handler({
        eventType: 'subscription.plan_changed',
        eventId: 'evt-bad',
        subscriptionId: subId,
        expAt: '2027-01-01T00:00:00.000Z',
        planId: '',
        tier: 'Pro',
      }),
    ).rejects.toThrow('planId must be a non-empty string');

    await expect(
      handler({
        eventType: 'subscription.plan_changed',
        eventId: 'evt-bad-tier',
        subscriptionId: subId,
        expAt: '2027-01-01T00:00:00.000Z',
        planId: 'plan_new',
        tier: 'ENTERPRISE',
      }),
    ).rejects.toThrow('tier must be one of');

    subscriptionRepository.findSubscriptionById.mockResolvedValueOnce(
      makeSub(),
    );
    subscriptionRepository.updateFromBillingEvent.mockResolvedValueOnce(
      makeSub({ planId: 'plan_new', tier: 'Premium' }),
    );

    await handler({
      eventType: 'subscription.plan_changed',
      eventId: 'evt-ok',
      subscriptionId: subId,
      planId: 'plan_new',
      tier: '  premium ',
      expAt: '2027-01-01T00:00:00.000Z',
      tokenBalance: 2000,
    });

    expect(subscriptionRepository.updateFromBillingEvent).toHaveBeenCalledWith(
      subId,
      expect.objectContaining({
        planId: 'plan_new',
        tier: 'Premium',
        status: 'ACTIVE',
        state: 'APPROVED',
        tokenBalance: 2000,
      }),
    );
  });

  it('processes subscription.expired and releases claim when subscription is missing or update throws', async () => {
    const { handler, subscriptionRepository, processedBillingEventRepository } =
      await setup();

    subscriptionRepository.updateFromBillingEvent
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('write failure'));

    await handler({
      eventType: 'subscription.expired',
      eventId: 'evt-missing',
      subscriptionId: subId,
    });
    expect(processedBillingEventRepository.release).toHaveBeenCalledWith(
      'evt-missing',
    );

    await expect(
      handler({
        eventType: 'subscription.expired',
        eventId: 'evt-err',
        subscriptionId: subId,
      }),
    ).rejects.toThrow('write failure');
    expect(processedBillingEventRepository.release).toHaveBeenCalledWith(
      'evt-err',
    );
  });

  it('processes billing.tokens_consumed, skips duplicate eventIds, and ignores unknown events', async () => {
    const {
      handler,
      subscriptionRepository,
      processedBillingEventRepository,
      redisService,
    } = await setup();

    subscriptionRepository.findSubscriptionById.mockResolvedValueOnce(
      makeSub(),
    );
    subscriptionRepository.setTokenBalance.mockResolvedValueOnce(true);

    await handler({
      eventType: 'billing.tokens_consumed',
      eventId: 'evt-tok-1',
      subscriptionId: subId,
      billingId,
      tokenBalance: 45,
      consumedAt: '2026-02-01T00:00:00.000Z',
    });

    expect(subscriptionRepository.setTokenBalance).toHaveBeenCalledWith(subId, {
      tokenBalance: 45,
      billingId,
      at: new Date('2026-02-01T00:00:00.000Z'),
    });
    expect(redisService.del).toHaveBeenCalledWith(`subscription:${subId}`);

    // Duplicate eventId -> skipped
    processedBillingEventRepository.claim.mockResolvedValueOnce(false);
    await handler({
      eventType: 'billing.tokens_consumed',
      eventId: 'evt-tok-1',
      subscriptionId: subId,
      billingId,
      tokenBalance: 40,
      consumedAt: '2026-02-01T00:01:00.000Z',
    });
    expect(subscriptionRepository.setTokenBalance).toHaveBeenCalledTimes(1);

    // Unknown eventType -> ignored without error
    await expect(
      handler({ eventType: 'billing.unknown', eventId: 'evt-unk' }),
    ).resolves.toBeUndefined();
  });

  it('rejects invalid identifiers, dates, and tokenBalance on billing events', async () => {
    const { handler } = await setup();

    await expect(
      handler({
        eventType: 'subscription.expired',
        eventId: '  ',
        subscriptionId: subId,
      }),
    ).rejects.toThrow('eventId must be a non-empty string');

    await expect(
      handler({
        eventType: 'subscription.expired',
        eventId: 'evt-1',
        subscriptionId: 'not-objectid',
      }),
    ).rejects.toThrow('subscriptionId must be a 24-character hex string');

    await expect(
      handler({
        eventType: 'subscription.renewed',
        eventId: 'evt-1',
        subscriptionId: subId,
        expAt: 'not-a-date',
      }),
    ).rejects.toThrow('expAt must be a valid date');

    await expect(
      handler({
        eventType: 'billing.tokens_consumed',
        eventId: 'evt-1',
        subscriptionId: subId,
        billingId,
        tokenBalance: -1,
        consumedAt: '2026-02-01T00:00:00.000Z',
      }),
    ).rejects.toThrow('tokenBalance must be a finite number >= 0');
  });
});
