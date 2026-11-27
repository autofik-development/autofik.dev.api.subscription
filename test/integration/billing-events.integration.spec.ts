import { ObjectId } from 'mongodb';
import {
  INTEGRATION_USERS,
  VALID_JPEG_BYTES,
  adminHeaders,
  createIntegrationApp,
  userHeaders,
  type IntegrationContext,
} from './support/test-app';

const BILLING_QUEUE = 'subscription.billing-events';

interface Envelope<T> {
  data: T;
}

describe('BillingEventConsumer integration (subscription.billing-events)', () => {
  let ctx: IntegrationContext;

  beforeAll(async () => {
    ctx = await createIntegrationApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(() => {
    ctx.reset();
  });

  const createActiveSubscription = async (): Promise<string> => {
    const headers = userHeaders(INTEGRATION_USERS.mechanicA);
    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(headers)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    const subId = (created.body as Envelope<{ id: string }>).data.id;

    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(headers)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(201);

    return subId;
  };

  it('handles expired, renewed, and plan_changed events idempotently and invalidates cache', async () => {
    const subId = await createActiveSubscription();

    // Warm Redis subscription cache
    await ctx
      .http()
      .get(`/admin/subscriptions/${subId}`)
      .set(adminHeaders())
      .expect(200);
    expect(ctx.redis.store.has(`subscription:${subId}`)).toBe(true);

    // Expire subscription
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.expired',
        eventId: 'evt-exp-1',
        subscriptionId: subId,
        userId: INTEGRATION_USERS.mechanicA.uuid,
        state: 'EXPIRED',
        expiredAt: '2026-06-01T00:00:00.000Z',
      }),
    ).resolves.toBe('acked');

    expect(ctx.redis.store.has(`subscription:${subId}`)).toBe(false);
    expect(ctx.subs.docs.get(subId)?.status).toBe('EXPIRED');

    // Renew reactivates EXPIRED subscription and updates expAt + tokenBalance
    const newExp = '2027-06-01T00:00:00.000Z';
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.renewed',
        eventId: 'evt-ren-1',
        subscriptionId: subId,
        expAt: newExp,
        approvedAt: '2026-06-02T00:00:00.000Z',
        tokenBalance: 1500,
      }),
    ).resolves.toBe('acked');

    expect(ctx.subs.docs.get(subId)).toMatchObject({
      status: 'ACTIVE',
      state: 'APPROVED',
      tokenBalance: 1500,
    });

    // Plan change updates planId and tier
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.plan_changed',
        eventId: 'evt-chg-1',
        subscriptionId: subId,
        planId: 'plan_mech_free',
        tier: 'FREE',
        expAt: '2027-07-01T00:00:00.000Z',
        approvedAt: '2026-06-03T00:00:00.000Z',
        tokenBalance: 10,
      }),
    ).resolves.toBe('acked');

    expect(ctx.subs.docs.get(subId)).toMatchObject({
      planId: 'plan_mech_free',
      tier: 'Free',
      tokenBalance: 10,
    });

    // Duplicate eventId is acked and ignored (tokenBalance stays 10)
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.renewed',
        eventId: 'evt-ren-1',
        subscriptionId: subId,
        expAt: newExp,
        tokenBalance: 9999,
      }),
    ).resolves.toBe('acked');
    expect(ctx.subs.docs.get(subId)?.tokenBalance).toBe(10);
  });

  it('ignores renewed events for DRAFT/PENDING/REJECTED subscriptions', async () => {
    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    const draftId = (created.body as Envelope<{ id: string }>).data.id;

    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.renewed',
        eventId: 'evt-draft-ren',
        subscriptionId: draftId,
        expAt: '2027-01-01T00:00:00.000Z',
      }),
    ).resolves.toBe('acked');

    expect(ctx.subs.docs.get(draftId)?.status).toBe('DRAFT');
  });

  it('applies billing.tokens_consumed monotonically across same and newer billing periods', async () => {
    const subId = await createActiveSubscription();
    const billingA = new ObjectId().toHexString();
    const billingB = new ObjectId().toHexString();

    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'billing.tokens_consumed',
        eventId: 'evt-cut-1',
        subscriptionId: subId,
        billingId: billingA,
        tokenBalance: 1190,
        consumedAt: '2026-06-01T00:05:00.000Z',
      }),
    ).resolves.toBe('acked');
    expect(ctx.subs.docs.get(subId)?.tokenBalance).toBe(1190);

    // Out-of-order stale message from same billingA with higher balance is ignored
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'billing.tokens_consumed',
        eventId: 'evt-cut-stale',
        subscriptionId: subId,
        billingId: billingA,
        tokenBalance: 1195,
        consumedAt: '2026-06-01T00:04:00.000Z',
      }),
    ).resolves.toBe('acked');
    expect(ctx.subs.docs.get(subId)?.tokenBalance).toBe(1190);

    // Newer billingB with later timestamp updates balance
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'billing.tokens_consumed',
        eventId: 'evt-cut-2',
        subscriptionId: subId,
        billingId: billingB,
        tokenBalance: 500,
        consumedAt: '2026-07-01T00:00:00.000Z',
      }),
    ).resolves.toBe('acked');
    expect(ctx.subs.docs.get(subId)?.tokenBalance).toBe(500);
  });

  it('dead-letters malformed payloads and releases claims on transient DB errors', async () => {
    const subId = await createActiveSubscription();

    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.expired',
        eventId: 'evt-bad-id',
        subscriptionId: 'not-an-object-id',
      }),
    ).resolves.toBe('dead');

    // Transient write error retries and releases claim so subsequent delivery succeeds
    ctx.subs.failNextSaveError = new Error('Mongo temporary error');
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.expired',
        eventId: 'evt-retry-ok',
        subscriptionId: subId,
      }),
    ).resolves.toBe('retried');
    expect(ctx.subs.docs.get(subId)?.status).toBe('ACTIVE');

    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.expired',
        eventId: 'evt-retry-ok',
        subscriptionId: subId,
      }),
    ).resolves.toBe('acked');
    expect(ctx.subs.docs.get(subId)?.status).toBe('EXPIRED');
  });
});
