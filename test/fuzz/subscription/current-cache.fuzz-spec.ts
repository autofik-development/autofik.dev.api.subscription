import { SubscriptionService } from '../../../src/service/subscription.service';
import { BillingEventConsumer } from '../../../src/consumer/billing-event.consumer';
import { invalidateCurrent } from '../../../src/utils/current-subscription-cache';

const user = { id: 'alice', role: 'user', profileVerified: true };
const key = 'subscription:me:v1:alice';


const originalTtl = process.env.SUBSCRIPTION_ME_CACHE_TTL_SECONDS;
beforeEach(() => {
  delete process.env.SUBSCRIPTION_ME_CACHE_TTL_SECONDS;
});
afterEach(() => {
  if (originalTtl === undefined) delete process.env.SUBSCRIPTION_ME_CACHE_TTL_SECONDS;
  else process.env.SUBSCRIPTION_ME_CACHE_TTL_SECONDS = originalTtl;
});

test.each([
  ['60', 60],
  ['0', 10],
  ['-1', 10],
  ['1.5', 10],
  ['invalid', 10],
  ['', 10],
] as const)('handles TTL setting %s', async (raw, seconds) => {
  process.env.SUBSCRIPTION_ME_CACHE_TTL_SECONDS = raw;
  const { get, row, fill } = setup();
  row.expAt = new Date(Date.now() + 120000).toISOString();
  await get();
  expect(fill.mock.calls[0][5]).toBe(seconds * 1000);
});

function setup() {
  const store = new Map<string, string>();
  const fill = jest.fn(
    async (
      _script: string,
      _n: number,
      k: string,
      marker: string,
      value: string,
      _ttl: number,
    ) => {
      if (store.get(k) === marker) store.set(k, value);
    },
  );
  const redis = {
    get: jest.fn(async (k: string) =>
      store.has(k) ? JSON.parse(store.get(k)!) : undefined,
    ),
    setIfAbsent: async (k: string, value: unknown) => {
      if (store.has(k)) return false;
      store.set(k, JSON.stringify(value));
      return true;
    },
    del: async (k: string) => store.delete(k),
    getClient: () => ({ eval: fill }),
  };
  const row = {
    id: 'a'.repeat(24),
    userId: user.id,
    planId: 'plan',
    tier: 'Starter',
    status: 'ACTIVE',
    expAt: new Date(Date.now() + 60000).toISOString(),
    startAt: new Date().toISOString(),
    tokenBalance: 5,
  };
  const read = jest.fn().mockResolvedValue(row);
  const repo = {
    findLatestSubscriptionForUser: read,
    findSubscriptionById: read,
    hasPaidSubscription: async () => false,
    activateFreeDraft: jest.fn().mockResolvedValue(row),
    setTokenBalance: async () => true,
  };
  const payment = jest.fn().mockResolvedValue({ id: 'payment' });
  const publish = jest.fn();
  const service = new SubscriptionService(
    repo as never,
    redis as never,
    {
      getPlan: async () => ({ tier: 'Free', price: 0, currency: 'USD' }),
    } as never,
    {} as never,
    { findLatestPaymentForSubscription: payment } as never,
    { publish } as never,
    {} as never,
  );
  const get = () => service.getCurrentSubscription(user);
  return {
    store,
    fill,
    redis,
    repo,
    get,
    read,
    payment,
    publish,
    row,
    service,
  };
}

test('active repeat visit skips both subscription and payment reads for 10 seconds', async () => {
  const { get, read, payment, fill } = setup();
  const first = await get();
  expect(await get()).toEqual(first);
  expect(read).toHaveBeenCalledTimes(1);
  expect(payment).toHaveBeenCalledTimes(1);
  expect(fill.mock.calls[0][5]).toBe(10000);
});

test.each(['DRAFT', 'PENDING', 'REJECTED', 'EXPIRED', 'CANCELLED'])(
  'bypasses %s',
  async (status) => {
    const { get, row, read, fill } = setup();
    row.status = status;
    await get();
    await get();
    expect(read).toHaveBeenCalledTimes(2);
    expect(fill).not.toHaveBeenCalled();
  },
);

test('caps expiry and rejects elapsed, mismatched and unverified entries', async () => {
  const { row, fill, get, store, service, read } = setup();
  row.expAt = new Date(Date.now() + 3000).toISOString();
  await get();
  expect(fill.mock.calls[0][5]).toBeLessThanOrEqual(3000);
  await service.getCurrentSubscription({ ...user, role: 'mechanic' });
  await service.getCurrentSubscription({ ...user, profileVerified: false });
  for (const change of [
    { userId: 'other' },
    { expAt: new Date(0).toISOString() },
  ]) {
    store.set(
      key,
      JSON.stringify({ role: user.role, row: { ...row, ...change } }),
    );
    await get();
  }
  expect(read).toHaveBeenCalledTimes(5);
});

test('free draft activates and publishes approval', async () => {
  const { get, row, read, publish } = setup();
  read.mockResolvedValue({ ...row, tier: 'Free', status: 'DRAFT' });
  expect((await get()).status).toBe('ACTIVE');
  expect(publish).toHaveBeenCalledWith(
    'subscription.approved',
    expect.anything(),
  );
});

test('Redis errors do not hide a successful source read', async () => {
  const { redis, get, fill } = setup();
  redis.get.mockRejectedValueOnce(new Error('offline'));
  expect((await get()).status).toBe('ACTIVE');
  fill.mockRejectedValueOnce(new Error('offline'));
  expect((await get()).status).toBe('ACTIVE');
});

test('invalidation during loading blocks stale refill', async () => {
  const { payment, get, redis, store } = setup();
  payment.mockImplementationOnce(() =>
    invalidateCurrent(redis as never, user.id),
  );
  await get();
  expect(store.has(key)).toBe(false);
});

test('token event clears the cached active balance', async () => {
  const { repo, get, redis, row } = setup();
  await get();
  let consume!: (event: unknown) => Promise<void>;
  const consumer = new BillingEventConsumer(
    {
      subscribe: async (_q: string, _r: string, fn: typeof consume) => {
        consume = fn;
      },
    } as never,
    repo as never,
    { claim: async () => true } as never,
    redis as never,
  );
  await consumer.onModuleInit();
  await consume({
    eventId: 'token',
    eventType: 'billing.tokens_consumed',
    subscriptionId: row.id,
    billingId: 'b'.repeat(24),
    tokenBalance: 4,
    consumedAt: new Date().toISOString(),
  });
  row.tokenBalance = 4;
  expect((await get()).tokenBalance).toBe(4);
});
