import {
  INTEGRATION_USERS,
  createIntegrationApp,
  userHeaders,
  type IntegrationContext,
} from './support/test-app';

interface Envelope<T> {
  status: string;
  message: string;
  code: string;
  data: T;
}

describe('Transaction access integration (/transactions)', () => {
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

  it('enforces auth, profileVerify, ownership, ObjectId format, and plan enrichment', async () => {
    const mechAHeaders = userHeaders(INTEGRATION_USERS.mechanicA);
    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);

    const txId = (created.body as Envelope<{ transactionId: string }>).data
      .transactionId;

    // Anonymous -> 401
    await ctx.http().get(`/transactions/${txId}`).expect(401);

    // Unverified profile -> 403
    await ctx
      .http()
      .get(`/transactions/${txId}`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA, { profileVerify: false }))
      .expect(403);

    // Different user -> 403
    await ctx
      .http()
      .get(`/transactions/${txId}`)
      .set(userHeaders(INTEGRATION_USERS.mechanicB))
      .expect(403);

    // Malformed / missing id -> 400 / 404
    await ctx
      .http()
      .get('/transactions/not-an-objectid')
      .set(mechAHeaders)
      .expect(400);
    await ctx
      .http()
      .get('/transactions/507f1f77bcf86cd799439099')
      .set(mechAHeaders)
      .expect(404);

    // Owner gets enriched transaction
    const owned = await ctx
      .http()
      .get(`/transactions/${txId}`)
      .set(mechAHeaders)
      .expect(200);
    expect(
      (
        owned.body as Envelope<{
          id: string;
          planName?: string;
          amount: number;
          tokenCredit?: number;
        }>
      ).data,
    ).toMatchObject({
      id: txId,
      planName: 'Mechanic Pro',
      amount: 99,
      tokenCredit: 1200,
    });

    // Plan service failure falls back to bare transaction
    ctx.redis.store.clear();
    ctx.planApi.nextResponse = () => Promise.reject(new Error('plan API down'));
    const fallback = await ctx
      .http()
      .get(`/transactions/${txId}`)
      .set(mechAHeaders)
      .expect(200);
    expect(
      (fallback.body as Envelope<{ id: string; planName?: string }>).data,
    ).toMatchObject({
      id: txId,
    });
    expect(
      (fallback.body as Envelope<{ planName?: string }>).data.planName,
    ).toBeUndefined();
  });
});
