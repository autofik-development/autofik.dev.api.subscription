import {
  INTEGRATION_USERS,
  VALID_JPEG_BYTES,
  adminHeaders,
  createIntegrationApp,
  userHeaders,
  type IntegrationContext,
} from './support/test-app';

interface SubscriptionData {
  id: string;
  userId: string;
  userRole: string;
  planId: string;
  tier: string;
  status: string;
  state: string;
  amount?: number;
  currency?: string;
  tokenBalance?: number;
  transactionId?: string;
  paymentId?: string;
  receiptUrl?: string;
}

interface Envelope<T> {
  status: string;
  message: string;
  code: string;
  data: T;
}

describe('Subscription lifecycle integration (/subscriptions)', () => {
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

  it('enforces gateway user-context authentication and onboarding profileVerify rules', async () => {
    await ctx
      .http()
      .post('/subscriptions')
      .send({ planId: 'plan_mech_pro' })
      .expect(401);

    await ctx.http().get('/subscriptions/me').expect(401);

    // POST /subscriptions permits otpVerify=true with profileVerify=false
    const unverifiedProfileHeaders = userHeaders(INTEGRATION_USERS.mechanicA, {
      profileVerify: false,
    });
    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(unverifiedProfileHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);

    const subId = (created.body as Envelope<SubscriptionData>).data.id;

    // Subsequent endpoints require profileVerify=true
    await ctx
      .http()
      .get('/subscriptions/me')
      .set(unverifiedProfileHeaders)
      .expect(403);
    await ctx
      .http()
      .patch(`/subscriptions/${subId}/plan`)
      .set(unverifiedProfileHeaders)
      .send({ planId: 'plan_mech_free' })
      .expect(403);
  });

  it('creates DRAFT + Transaction, preserves SSO role, and enforces single-open-subscription policy', async () => {
    const customerHeaders = userHeaders(INTEGRATION_USERS.customerUser);
    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(customerHeaders)
      .send({
        planId: 'plan_customer_std',
        tier: 'standard',
        price: 29.5,
        currency: 'usd',
        tokenCredit: 250,
        billingCycle: 'monthly',
      })
      .expect(201);

    const body = created.body as Envelope<SubscriptionData>;
    expect(body.code).toBe('SUBSCRIPTION_CREATE_SUCCESS');
    expect(body.data).toMatchObject({
      userId: INTEGRATION_USERS.customerUser.uuid,
      userRole: 'user',
      planId: 'plan_customer_std',
      status: 'DRAFT',
      state: 'CREATED',
      amount: 29.5,
      currency: 'USD',
      tokenBalance: 250,
    });
    expect(ctx.subs.docs.size).toBe(1);
    expect(ctx.transactions.docs.size).toBe(1);

    // Calling POST /subscriptions again while DRAFT reuses the same draft
    const mechanicHeaders = userHeaders(INTEGRATION_USERS.mechanicA);
    const firstMech = await ctx
      .http()
      .post('/subscriptions')
      .set(mechanicHeaders)
      .send({ planId: 'plan_mech_free' })
      .expect(201);
    const secondMech = await ctx
      .http()
      .post('/subscriptions')
      .set(mechanicHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);

    const firstId = (firstMech.body as Envelope<SubscriptionData>).data.id;
    const secondData = (secondMech.body as Envelope<SubscriptionData>).data;
    expect(secondData.id).toBe(firstId);
    expect(secondData.planId).toBe('plan_mech_pro');
    expect(secondData.amount).toBe(99);

    // Submit payment -> PENDING blocks new create with 409
    await ctx
      .http()
      .post(`/subscriptions/${firstId}/payment`)
      .set(mechanicHeaders)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'receipt.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    await ctx
      .http()
      .post('/subscriptions')
      .set(mechanicHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(409);

    // Admin approve -> ACTIVE also blocks new create with 409
    await ctx
      .http()
      .post(`/admin/subscriptions/${firstId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(201);

    await ctx
      .http()
      .post('/subscriptions')
      .set(mechanicHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(409);
  });

  it('rejects forged claimed plan fields (409) and role-mismatched plans (403)', async () => {
    const mechanicHeaders = userHeaders(INTEGRATION_USERS.mechanicA);

    await ctx
      .http()
      .post('/subscriptions')
      .set(mechanicHeaders)
      .send({ planId: 'plan_mech_pro', price: 1 })
      .expect(409);

    await ctx
      .http()
      .post('/subscriptions')
      .set(mechanicHeaders)
      .send({ planId: 'plan_garage_pro' })
      .expect(403);

    expect(ctx.subs.docs.size).toBe(0);
    expect(ctx.transactions.docs.size).toBe(0);
  });

  it('PATCH /subscriptions/:id/plan updates draft and transaction, and blocks non-owners and non-drafts', async () => {
    const mechAHeaders = userHeaders(INTEGRATION_USERS.mechanicA);
    const mechBHeaders = userHeaders(INTEGRATION_USERS.mechanicB);

    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_free' })
      .expect(201);
    const createdData = (created.body as Envelope<SubscriptionData>).data;
    const subId = createdData.id;
    const txId = createdData.transactionId ?? '';

    // Foreign user -> 403
    await ctx
      .http()
      .patch(`/subscriptions/${subId}/plan`)
      .set(mechBHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(403);

    // Owner switches from Free -> Pro
    const updated = await ctx
      .http()
      .patch(`/subscriptions/${subId}/plan`)
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(200);
    expect((updated.body as Envelope<SubscriptionData>).data.planId).toBe(
      'plan_mech_pro',
    );

    const tx = await ctx
      .http()
      .get(`/transactions/${txId}`)
      .set(mechAHeaders)
      .expect(200);
    expect(
      (tx.body as Envelope<{ amount: number; planId: string }>).data,
    ).toMatchObject({
      planId: 'plan_mech_pro',
      amount: 99,
    });

    // After payment submission -> 400
    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(mechAHeaders)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    await ctx
      .http()
      .patch(`/subscriptions/${subId}/plan`)
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_free' })
      .expect(400);
  });

  it('GET /subscriptions/me returns 404 when absent and enriched current subscription when present', async () => {
    const mechAHeaders = userHeaders(INTEGRATION_USERS.mechanicA);

    await ctx.http().get('/subscriptions/me').set(mechAHeaders).expect(404);

    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    const subId = (created.body as Envelope<SubscriptionData>).data.id;

    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(mechAHeaders)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    const current = await ctx
      .http()
      .get('/subscriptions/me')
      .set(mechAHeaders)
      .expect(200);

    expect((current.body as Envelope<SubscriptionData>).data).toMatchObject({
      id: subId,
      planName: 'Mechanic Pro',
      amount: 99,
      currency: 'USD',
      status: 'PENDING',
      paymentId: expect.any(String) as string,
      receiptUrl: expect.stringContaining('payment-receipts/') as string,
    });
  });
});
