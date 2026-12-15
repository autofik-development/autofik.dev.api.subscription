import { ObjectId } from 'mongodb';
import {
  INTEGRATION_USERS,
  VALID_JPEG_BYTES,
  VALID_PDF_BYTES,
  VALID_PNG_BYTES,
  adminHeaders,
  userHeaders,
} from '../integration/support/test-app';
import { createE2eApp, type E2eContext } from './support/e2e-app';

const BILLING_QUEUE = 'subscription.billing-events';
const APPROVAL_QUEUE = 'payment.approval.requested.queue';

interface ApiEnvelope<T> {
  status: string;
  message: string;
  code: string;
  data: T;
}

interface PlanSummary {
  id: string;
  price: number;
  currency?: string;
  tier: string;
  tokenCredit?: number;
  billingCycle: string;
}

interface SubscriptionPayload {
  id: string;
  userId: string;
  userRole: string;
  planId: string;
  status: string;
  state: string;
  amount?: number;
  tokenBalance?: number;
  transactionId?: string;
  transactionHash?: string;
  paymentId?: string;
  receiptUrl?: string;
  rejectionReason?: string;
  startAt?: string;
  expAt?: string;
}

interface PaymentSubmissionPayload {
  subscription: SubscriptionPayload;
  payment: {
    id: string;
    status: string;
    amount: number;
    receiptKey?: string;
    receiptUrl?: string;
  };
}

describe('Subscription End-to-End Journeys (e2e)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(() => {
    ctx.reset();
  });

  it('completes customer onboarding -> plan change -> receipt upload -> admin approval -> billing updates', async () => {
    // 1. Customer browses available plans using SSO role header
    const plansRes = await ctx
      .http()
      .get('/plans')
      .set('x-user-role', 'user')
      .expect(200);
    const plans = (plansRes.body as ApiEnvelope<PlanSummary[]>).data;
    expect(plans.map((p) => p.id)).toEqual(['plan_customer_std']);

    // Mechanic browses mechanic plans
    const mechPlansRes = await ctx
      .http()
      .get('/plans')
      .set('x-user-role', 'mechanic')
      .expect(200);
    const mechPlans = (mechPlansRes.body as ApiEnvelope<PlanSummary[]>).data;
    expect(mechPlans.map((p) => p.id)).toEqual([
      'plan_mech_free',
      'plan_mech_pro',
    ]);

    const freePlan = mechPlans.find((p) => p.id === 'plan_mech_free');
    const proPlan = mechPlans.find((p) => p.id === 'plan_mech_pro');
    expect(freePlan).toBeDefined();
    expect(proPlan).toBeDefined();

    // 2. Mechanic creates draft subscription during onboarding (profileVerify: false)
    const onboardingHeaders = userHeaders(INTEGRATION_USERS.mechanicA, {
      profileVerify: false,
    });
    const createdRes = await ctx
      .http()
      .post('/subscriptions')
      .set(onboardingHeaders)
      .send({
        planId: 'plan_mech_free',
        tier: freePlan?.tier,
        price: freePlan?.price,
        currency: freePlan?.currency,
        tokenCredit: freePlan?.tokenCredit,
        billingCycle: freePlan?.billingCycle,
      })
      .expect(201);

    const createdSub = (createdRes.body as ApiEnvelope<SubscriptionPayload>)
      .data;
    expect(createdSub.status).toBe('DRAFT');
    expect(createdSub.amount).toBe(0);
    const subId = createdSub.id;
    const txId = createdSub.transactionId ?? '';

    // 3. After profile verification, mechanic upgrades draft to Pro plan
    const verifiedHeaders = userHeaders(INTEGRATION_USERS.mechanicA);
    await ctx
      .http()
      .patch(`/subscriptions/${subId}/plan`)
      .set(verifiedHeaders)
      .send({
        planId: 'plan_mech_pro',
        tier: proPlan?.tier,
        price: proPlan?.price,
        currency: proPlan?.currency,
        tokenCredit: proPlan?.tokenCredit,
        billingCycle: proPlan?.billingCycle,
      })
      .expect(200);

    // Linked transaction reflects upgraded plan price
    const txRes = await ctx
      .http()
      .get(`/transactions/${txId}`)
      .set(verifiedHeaders)
      .expect(200);
    expect(
      (txRes.body as ApiEnvelope<{ amount: number; status: string }>).data,
    ).toMatchObject({
      amount: 99,
      status: 'DRAFT',
    });

    // 4. Mechanic submits JPEG receipt
    const paidRes = await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(verifiedHeaders)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'bank-transfer.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    const paidData = (paidRes.body as ApiEnvelope<PaymentSubmissionPayload>)
      .data;
    expect(paidData.subscription.status).toBe('PENDING');
    expect(paidData.payment.amount).toBe(99);
    const paymentId = paidData.payment.id;

    // 5. Mechanic checks current subscription and payment detail
    const currentRes = await ctx
      .http()
      .get('/subscriptions/me')
      .set(verifiedHeaders)
      .expect(200);
    expect(
      (currentRes.body as ApiEnvelope<SubscriptionPayload>).data,
    ).toMatchObject({
      id: subId,
      status: 'PENDING',
      paymentId,
      receiptUrl: paidData.payment.receiptUrl,
    });

    await ctx
      .http()
      .get(`/subscriptions/payments/${paymentId}`)
      .set(verifiedHeaders)
      .expect(200);

    // 6. Admin lists pending subscriptions, inspects detail, and approves
    const adminList = await ctx
      .http()
      .get('/admin/subscriptions?status=PENDING')
      .set(adminHeaders())
      .expect(200);
    expect(
      (adminList.body as ApiEnvelope<Array<{ id: string }>>).data.map(
        (item) => item.id,
      ),
    ).toEqual([subId]);

    await ctx
      .http()
      .get(`/admin/subscriptions/${subId}`)
      .set(adminHeaders())
      .expect(200);

    const approveRes = await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(201);
    const approvedData = (
      approveRes.body as ApiEnvelope<{
        subscription: SubscriptionPayload;
        payment: { status: string };
      }>
    ).data;
    expect(approvedData.subscription).toMatchObject({
      status: 'ACTIVE',
      state: 'APPROVED',
      tokenBalance: 1200,
    });
    expect(approvedData.subscription.transactionHash).toBeDefined();
    expect(approvedData.payment.status).toBe('SUCCESS');

    expect(ctx.rabbit.ofType('subscription.approved')).toHaveLength(1);
    expect(ctx.oneSignal.notifications).toHaveLength(1);
    expect(ctx.telegram.notices).toHaveLength(1);

    // Active subscription blocks creating a duplicate subscription
    await ctx
      .http()
      .post('/subscriptions')
      .set(verifiedHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(409);

    // 7. Billing service deducts tokens and later renews after expiry
    const billingId = new ObjectId().toHexString();
    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'billing.tokens_consumed',
        eventId: 'e2e-cut-1',
        subscriptionId: subId,
        billingId,
        tokenBalance: 1150,
        consumedAt: '2026-06-01T10:00:00.000Z',
      }),
    ).resolves.toBe('acked');

    const afterCut = await ctx
      .http()
      .get('/subscriptions/me')
      .set(verifiedHeaders)
      .expect(200);
    expect(
      (afterCut.body as ApiEnvelope<SubscriptionPayload>).data.tokenBalance,
    ).toBe(1150);

    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.expired',
        eventId: 'e2e-exp-1',
        subscriptionId: subId,
        userId: INTEGRATION_USERS.mechanicA.uuid,
        state: 'EXPIRED',
        expiredAt: '2027-01-01T00:00:00.000Z',
      }),
    ).resolves.toBe('acked');

    const afterExpiry = await ctx
      .http()
      .get('/subscriptions/me')
      .set(verifiedHeaders)
      .expect(200);
    expect(
      (afterExpiry.body as ApiEnvelope<SubscriptionPayload>).data.status,
    ).toBe('EXPIRED');

    await expect(
      ctx.rabbit.deliver(BILLING_QUEUE, {
        eventType: 'subscription.renewed',
        eventId: 'e2e-ren-1',
        subscriptionId: subId,
        expAt: '2028-01-01T00:00:00.000Z',
        approvedAt: '2027-01-02T00:00:00.000Z',
        tokenBalance: 1200,
      }),
    ).resolves.toBe('acked');

    const afterRenew = await ctx
      .http()
      .get('/subscriptions/me')
      .set(verifiedHeaders)
      .expect(200);
    expect(
      (afterRenew.body as ApiEnvelope<SubscriptionPayload>).data,
    ).toMatchObject({
      status: 'ACTIVE',
      tokenBalance: 1200,
    });
  });

  it('supports rejection followed by re-subscribing with PDF receipt and approval', async () => {
    const garageHeaders = userHeaders(INTEGRATION_USERS.garage);

    const firstDraft = await ctx
      .http()
      .post('/subscriptions')
      .set(garageHeaders)
      .send({ planId: 'plan_garage_pro' })
      .expect(201);
    const firstId = (firstDraft.body as ApiEnvelope<SubscriptionPayload>).data
      .id;
    expect(
      (firstDraft.body as ApiEnvelope<SubscriptionPayload>).data.userRole,
    ).toBe('single-garage');

    await ctx
      .http()
      .post(`/subscriptions/${firstId}/payment`)
      .set(garageHeaders)
      .attach('receipt', VALID_PNG_BYTES, {
        filename: 'blurry.png',
        contentType: 'image/png',
      })
      .expect(201);

    const rejected = await ctx
      .http()
      .post(`/admin/subscriptions/${firstId}/reject`)
      .set(adminHeaders())
      .send({ reason: 'INVALID_RECEIPT' })
      .expect(201);
    expect(
      (
        rejected.body as ApiEnvelope<{
          subscription: SubscriptionPayload;
        }>
      ).data.subscription,
    ).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'INVALID_RECEIPT',
    });

    // Rejected subscription is closed; user can start a new subscription
    const secondDraft = await ctx
      .http()
      .post('/subscriptions')
      .set(garageHeaders)
      .send({ planId: 'plan_garage_pro' })
      .expect(201);
    const secondId = (secondDraft.body as ApiEnvelope<SubscriptionPayload>).data
      .id;
    expect(secondId).not.toBe(firstId);

    await ctx
      .http()
      .post(`/subscriptions/${secondId}/payment`)
      .set(garageHeaders)
      .attach('receipt', VALID_PDF_BYTES, {
        filename: 'invoice.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    const approved = await ctx
      .http()
      .post(`/admin/subscriptions/${secondId}/approve`)
      .set(adminHeaders())
      .send({})
      .expect(201);
    expect(
      (
        approved.body as ApiEnvelope<{
          subscription: SubscriptionPayload;
        }>
      ).data.subscription.status,
    ).toBe('ACTIVE');
  });

  it('handles approval deadline timeout and allows creating a fresh subscription afterwards', async () => {
    const mechHeaders = userHeaders(INTEGRATION_USERS.mechanicB);

    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(mechHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    const subId = (created.body as ApiEnvelope<SubscriptionPayload>).data.id;

    const paid = await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(mechHeaders)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    const paymentId = (paid.body as ApiEnvelope<PaymentSubmissionPayload>).data
      .payment.id;

    await expect(
      ctx.rabbit.deliver(APPROVAL_QUEUE, {
        eventType: 'payment.approval.requested',
        paymentId,
        subscriptionId: subId,
        deadline: new Date(Date.now() - 10_000).toISOString(),
      }),
    ).resolves.toBe('acked');

    await (
      ctx.paymentService as unknown as { checkTimeouts: () => Promise<void> }
    ).checkTimeouts();

    const current = await ctx
      .http()
      .get('/subscriptions/me')
      .set(mechHeaders)
      .expect(200);
    expect((current.body as ApiEnvelope<SubscriptionPayload>).data.status).toBe(
      'EXPIRED',
    );
    expect(ctx.rabbit.ofType('payment.approval.timeout')).toHaveLength(1);

    // User can subscribe again after timeout expiration
    const restarted = await ctx
      .http()
      .post('/subscriptions')
      .set(mechHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    expect(
      (restarted.body as ApiEnvelope<SubscriptionPayload>).data.id,
    ).not.toBe(subId);
  });

  it('enforces cross-user isolation, admin auth, and price tampering checks end-to-end', async () => {
    const mechAHeaders = userHeaders(INTEGRATION_USERS.mechanicA);
    const mechBHeaders = userHeaders(INTEGRATION_USERS.mechanicB);

    // Tampered plan price -> 409
    await ctx
      .http()
      .post('/subscriptions')
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_pro', price: 0 })
      .expect(409);

    const created = await ctx
      .http()
      .post('/subscriptions')
      .set(mechAHeaders)
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    const subId = (created.body as ApiEnvelope<SubscriptionPayload>).data.id;
    const txId =
      (created.body as ApiEnvelope<SubscriptionPayload>).data.transactionId ??
      '';

    // Another user cannot change plan, pay, or view transaction
    await ctx
      .http()
      .patch(`/subscriptions/${subId}/plan`)
      .set(mechBHeaders)
      .send({ planId: 'plan_mech_free' })
      .expect(403);
    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(mechBHeaders)
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(403);
    await ctx.http().get(`/transactions/${txId}`).set(mechBHeaders).expect(403);

    // Customer cannot invoke admin approve
    await ctx
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .set(mechAHeaders)
      .send({})
      .expect(401);
  });
});
