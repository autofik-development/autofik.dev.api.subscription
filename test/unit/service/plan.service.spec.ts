import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { CurrentUserDto } from '../../../src/dto';
import { PlanService } from '../../../src/service/plan.service';
import type { RedisService } from '../../../src/utils/redis.service';

class MemoryRedis {
  readonly store = new Map<string, string>();
  get = jest.fn((key: string): Promise<unknown> => {
    const val = this.store.get(key);
    return Promise.resolve(val ? (JSON.parse(val) as unknown) : undefined);
  });
  set = jest.fn((key: string, value: unknown): Promise<void> => {
    this.store.set(key, JSON.stringify(value));
    return Promise.resolve();
  });
  setIfAbsent = jest.fn((key: string, value: unknown): Promise<boolean> => {
    if (this.store.has(key)) {
      return Promise.resolve(false);
    }
    this.store.set(key, JSON.stringify(value));
    return Promise.resolve(true);
  });
  del = jest.fn((key: string): Promise<void> => {
    this.store.delete(key);
    return Promise.resolve();
  });
}

const CATALOG = [
  {
    id: 'plan_mech_pro',
    key: 'mech-pro',
    slug: 'mechanic-pro-slug',
    name: 'Mechanic Pro',
    description: 'Full access',
    price: 99,
    currency_code: 'usd',
    billing_cycle: 'yearly',
    role: 'MECHANIC',
    tier: 'pro',
    yearly_tokens: 1200,
    features: { items: ['Feature A', 42] },
    qr_image: 'https://qr.test/pro.png',
    deep_link: 'autofik://pro',
  },
  {
    id: 'plan_cust_std',
    key: 'cust-std',
    title: 'Customer Standard',
    price: '25.5',
    currency_code: 'usd',
    role: 'CUSTOMER',
    metadata: {
      tier: 'standard',
      billing_cycle: 'monthly',
      token_credit: 200,
    },
  },
  {
    id: 'plan_garage_biz',
    key: 'garage-biz',
    price: 150,
    currency_code: 'usd',
    role: 'GARAGE',
    tier: 'business',
  },
];

describe('PlanService', () => {
  const originalUrl = process.env.PLAN_SERVICE_URL;
  const originalKey = process.env['X-Service-Key'];
  let fetchSpy: jest.SpyInstance;
  let redis: MemoryRedis;
  let service: PlanService;

  const mechanic: CurrentUserDto = { id: 'u-mech', role: 'MECHANIC' };
  const customerUser: CurrentUserDto = { id: 'u-cust', role: 'user' };

  beforeEach(() => {
    process.env.PLAN_SERVICE_URL = 'http://plans.test.invalid/';
    process.env['X-Service-Key'] = 'secret-key';
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    redis = new MemoryRedis();
    service = new PlanService(redis as unknown as RedisService);
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ plans: CATALOG }), { status: 200 }),
        ),
      );
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env.PLAN_SERVICE_URL = originalUrl;
    process.env['X-Service-Key'] = originalKey;
  });

  it('fetches plans once, caches catalog and last-good, and filters by subscriber role alias', async () => {
    const allPlans = await service.getPlans(undefined);
    expect(allPlans).toHaveLength(3);
    expect(allPlans[2].tier).toBe('Pro'); // 'business' maps to 'Pro'
    expect(allPlans[0].features).toEqual([
      { feature: 'Feature A', displayOrder: 1 },
      { feature: '42', displayOrder: 2 },
    ]);

    const customerPlans = await service.getPlans(customerUser);
    expect(customerPlans.map((p) => p.id)).toEqual(['plan_cust_std']);

    const mechPlans = await service.getPlans(mechanic);
    expect(mechPlans.map((p) => p.id)).toEqual(['plan_mech_pro']);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://plans.test.invalid/api/admin/internal/plans',
      { headers: { 'X-Service-Key': 'secret-key' } },
    );
    expect(redis.store.has('plans:catalog')).toBe(true);
    expect(redis.store.has('plans:catalog:last-good')).toBe(true);
  });

  it('deduplicates concurrent cache-miss fetches via single-flight loading', async () => {
    const results = await Promise.all([
      service.getPlans(undefined),
      service.getPlans(undefined),
      service.getPlans(undefined),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(results.every((list) => list.length === 3)).toBe(true);
  });

  it('skips malformed catalog entries and supports data.plans envelope', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            plans: [
              null,
              { id: '' },
              { id: 'neg', price: -5 },
              { id: 'nan', price: 'abc' },
              { id: 'valid_one', price: 10, role: 'MECHANIC', tier: 'starter' },
            ],
          },
        }),
        { status: 200 },
      ),
    );

    const plans = await service.getPlans(undefined);
    expect(plans.map((p) => p.id)).toEqual(['valid_one']);
  });

  it('getPlan matches id, key, or slug and validates inputs and role access', async () => {
    await expect(service.getPlan('   ')).rejects.toThrow(BadRequestException);
    await expect(service.getPlan('{{planId}}')).rejects.toThrow(
      BadRequestException,
    );

    const byKey = await service.getPlan('mech-pro', mechanic);
    expect(byKey.id).toBe('plan_mech_pro');

    const bySlug = await service.getPlan('mechanic-pro-slug', mechanic);
    expect(bySlug.id).toBe('plan_mech_pro');

    await expect(service.getPlan('missing-id', mechanic)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getPlan('plan_garage_biz', mechanic)).rejects.toThrow(
      ForbiddenException,
    );

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ plans: [{ id: 'no_role', price: 10 }] }), {
        status: 200,
      }),
    );
    redis.store.clear();
    await expect(service.getPlan('no_role', mechanic)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('getVerifiedPlan accepts matching fields, reloads once on stale cache, and rejects forged claims with 409', async () => {
    await service.getPlans(undefined); // warm cache with price 99

    const verified = await service.getVerifiedPlan('plan_mech_pro', mechanic, {
      tier: 'pro',
      price: '99',
      currency: 'usd',
      tokenCredit: 1200,
      billingCycle: 'yearly',
    });
    expect(verified.price).toBe(99);

    // Invalid claimed types -> 400
    await expect(
      service.getVerifiedPlan('plan_mech_pro', mechanic, { price: 'bad' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.getVerifiedPlan('plan_mech_pro', mechanic, { tier: '   ' }),
    ).rejects.toThrow(BadRequestException);

    // Price changed upstream -> guarded reload picks up 120
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          plans: [{ ...CATALOG[0], price: 120 }],
        }),
        { status: 200 },
      ),
    );
    const updated = await service.getVerifiedPlan('plan_mech_pro', mechanic, {
      price: 120,
    });
    expect(updated.price).toBe(120);

    // Reload guard already active -> immediately 409 without another fetch
    await expect(
      service.getVerifiedPlan('plan_mech_pro', mechanic, { price: 1 }),
    ).rejects.toThrow(ConflictException);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('serves last-good fallback on outage and maps HTTP errors when no fallback exists', async () => {
    await service.getPlans(undefined);
    redis.store.delete('plans:catalog');
    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const fallback = await service.getPlans(undefined);
    expect(fallback).toHaveLength(3);
    expect(redis.store.has('plans:catalog')).toBe(true);

    // Without last-good, HTTP status errors map cleanly
    redis.store.clear();
    fetchSpy
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'bad filter' }), {
          status: 400,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'no plans' }), { status: 404 }),
      )
      .mockResolvedValueOnce(new Response('upstream panic', { status: 502 }));

    await expect(service.getPlans(undefined)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.getPlans(undefined)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getPlans(undefined)).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('throws 503 when PLAN_SERVICE_URL is unconfigured and handles background refresh lock', async () => {
    process.env.PLAN_SERVICE_URL = '';
    const unconfigured = new PlanService(redis as unknown as RedisService);
    await expect(unconfigured.getPlans(undefined)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(unconfigured.refreshInBackground()).resolves.toBeUndefined();
    unconfigured.onModuleDestroy();

    // Configured background refresh uses Redis lock
    await service.refreshInBackground();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await service.refreshInBackground(); // lock held
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Swallows errors during background refresh
    redis.store.delete('plans:catalog:refresh-lock');
    fetchSpy.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.refreshInBackground()).resolves.toBeUndefined();
  });

  it('registers and clears background interval on module init/destroy', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');

    service.onModuleInit();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    service.onModuleDestroy();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });
});
