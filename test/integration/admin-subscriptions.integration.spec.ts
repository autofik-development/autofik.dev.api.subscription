import {
  INTEGRATION_USERS,
  VALID_JPEG_BYTES,
  adminHeaders,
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

describe('Admin subscription endpoints integration (/admin/subscriptions)', () => {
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

  const createPendingSubscription = async (
    user = INTEGRATION_USERS.mechanicA,
  ) => {
    const headers = userHeaders(user);
    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(headers)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    const subId = (created.body as Envelope<{ id: string }>).data.id;
    const paid = await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(headers)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    return {
      subId,
      paymentId: (paid.body as Envelope<{ payment: { id: string } }>).data
        .payment.id,
      transactionId: (created.body as Envelope<{ transactionId: string }>).data
        .transactionId,
    };
  };

  it('requires valid microservice_admin_token on all admin endpoints', async () => {
    const { subId } = await createPendingSubscription();

    await ctx.http().get('/admin/subscriptions').expect(401);
    await ctx
      .http()
      .get(`/admin/subscriptions/${subId}`)
      .set('microservice_admin_token', 'wrong-secret')
      .expect(401);
    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .send({})
      .expect(401);
  });

  it('lists subscriptions newest-first with plan + payment and degrades gracefully if plan service fails', async () => {
    const first = await createPendingSubscription(INTEGRATION_USERS.mechanicA);
    const second = await createPendingSubscription(INTEGRATION_USERS.mechanicB);

    const listRes = await ctx
      .http()
      .get('/admin/subscriptions?status=PENDING')
      .set(adminHeaders())
      .expect(200);
    const items = (
      listRes.body as Envelope<
        Array<{ id: string; plan?: { id: string }; payment?: { id: string } }>
      >
    ).data;

    expect(items.map((item) => item.id)).toEqual([second.subId, first.subId]);
    expect(items[0].plan?.id).toBe('plan_mech_pro');
    expect(items[0].payment?.id).toBe(second.paymentId);

    // Plan service failure does not break admin listing
    ctx.redis.store.clear();
    ctx.planApi.nextResponse = () => Promise.reject(new Error('plan API down'));
    const degradedRes = await ctx
      .http()
      .get('/admin/subscriptions?status=PENDING')
      .set(adminHeaders())
      .expect(200);
    const degradedItems = (
      degradedRes.body as Envelope<
        Array<{ id: string; plan?: unknown; payment?: { id: string } }>
      >
    ).data;
    expect(degradedItems).toHaveLength(2);
    expect(degradedItems[0].plan).toBeUndefined();
    expect(degradedItems[0].payment?.id).toBe(second.paymentId);
  });

  it('approves a PENDING subscription, syncs payment + transaction, publishes event, and notifies OneSignal', async () => {
    const { subId, paymentId, transactionId } =
      await createPendingSubscription();

    const detail = await ctx
      .http()
      .get(`/admin/subscriptions/${subId}`)
      .set(adminHeaders())
      .expect(200);
    expect(
      (detail.body as Envelope<{ subscription: { status: string } }>).data
        .subscription.status,
    ).toBe('PENDING');

    const approved = await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(201);

    const approvedBody = approved.body as Envelope<{
      subscription: {
        status: string;
        state: string;
        transactionHash?: string;
        startAt?: string;
        expAt?: string;
      };
      payment: { status: string };
    }>;

    expect(approvedBody.code).toBe('ADMIN_SUBSCRIPTION_APPROVE_SUCCESS');
    expect(approvedBody.data.subscription).toMatchObject({
      status: 'ACTIVE',
      state: 'APPROVED',
      transactionHash: expect.any(String) as string,
      startAt: expect.any(String) as string,
      expAt: expect.any(String) as string,
    });
    expect(approvedBody.data.payment.status).toBe('SUCCESS');

    const txDoc = ctx.transactions.docs.get(transactionId);
    expect(txDoc?.status).toBe('SUCCESS');

    expect(ctx.rabbit.ofType('subscription.approved')).toHaveLength(1);
    expect(ctx.oneSignal.notifications).toHaveLength(1);
    expect(ctx.payments.docs.get(paymentId)?.status).toBe('SUCCESS');

    // Second approve is rejected with 400
    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(400);
  });

  it('compensates back to PENDING if RabbitMQ publish fails during approval, allowing retry', async () => {
    const { subId } = await createPendingSubscription();
    ctx.rabbit.failNextPublishError = new Error('broker down');

    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(500);

    expect([...ctx.subs.docs.values()][0].status).toBe('PENDING');
    expect([...ctx.payments.docs.values()][0].status).toBe('PENDING');
    expect([...ctx.transactions.docs.values()][0].status).toBe('PENDING');

    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(201);

    expect([...ctx.subs.docs.values()][0].status).toBe('ACTIVE');
    expect(ctx.rabbit.ofType('subscription.approved')).toHaveLength(1);
  });

  it('rejects a PENDING subscription with valid reason and validates rejection reasons', async () => {
    const { subId } = await createPendingSubscription();

    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/reject`)
      .set(adminHeaders())
      .send({ reason: 'UNKNOWN' })
      .expect(400);

    const rejected = await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/reject`)
      .set(adminHeaders())
      .send({ reason: 'AMOUNT_MISMATCH' })
      .expect(201);

    expect(
      (
        rejected.body as Envelope<{
          subscription: { status: string; rejectionReason: string };
          payment: { status: string };
        }>
      ).data,
    ).toMatchObject({
      subscription: {
        status: 'REJECTED',
        rejectionReason: 'AMOUNT_MISMATCH',
      },
      payment: { status: 'FAILED' },
    });

    expect([...ctx.transactions.docs.values()][0].status).toBe('FAILED');
    expect(ctx.rabbit.ofType('subscription.expired')).toHaveLength(1);
    expect(ctx.oneSignal.notifications).toHaveLength(1);
  });
});
