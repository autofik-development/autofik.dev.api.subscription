import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import { fcParams, scaled } from '../support/config';
import fc from 'fast-check';
import {
  USERS,
  authHeaders,
  createHarness,
  validUserContext,
  type Harness,
} from '../support/harness';
import { expectEventContract, expectInvariants } from '../support/invariants';

/**
 * Sequential idempotency: the same logical operation repeated 1, 2, 10 and 100
 * times must have the business effect of exactly one execution. (Concurrent
 * duplicates are covered by concurrency/race.fuzz-spec.ts.)
 */
describe('idempotency [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(1, 0));

  const user = authHeaders(USERS.mechanicA);
  const COUNTS = [1, 2, 10, 100];

  const createDraft = async () =>
    (await h.http().post('/subscriptions').set(user).send({ planId: 'plan_mech_pro' })).body
      .data.id as string;
  const receipt = (id: string) =>
    h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', VALID_RECEIPT, { filename: 'r.jpg', contentType: 'image/jpeg' });
  const pending = async () => {
    const id = await createDraft();
    await receipt(id);
    return id;
  };

  it('activates the selected customer Free plan on the first verified /me read', async () => {
    const customer = { ...USERS.mechanicA, role: 'user' };
    const incomplete = { 'user-context': validUserContext(customer, { profileVerify: false }) };
    h.planApi.plans = [{
      id: 'customer_free',
      name: 'Customer Free',
      role: 'CUSTOMER',
      tier: 'FREE',
      price: 0,
      currency_code: 'usd',
      billing_cycle: 'yearly',
      yearly_tokens: 100,
    }];

    const selection = await h.http().post('/subscriptions').set(incomplete).send({ planId: 'customer_free' });
    expect(selection.status).toBe(201);
    expect(selection.body.data.status).toBe('DRAFT');
    expect((await h.http().get('/subscriptions/me').set(incomplete)).status).toBe(403);
    expect(h.rabbit.ofType('subscription.approved')).toHaveLength(0);

    const profile = authHeaders(customer);
    const current = await h.http().get('/subscriptions/me').set(profile);
    expect(current.status).toBe(200);
    expect(current.body.data).toMatchObject({
      id: selection.body.data.id,
      status: 'ACTIVE',
      state: 'APPROVED',
      tokenBalance: 100,
      paidAt: null,
    });
    expect((await h.http().get('/subscriptions/me').set(profile)).status).toBe(200);
    expect(h.rabbit.ofType('subscription.approved')).toHaveLength(1);
    expect(h.payments.docs.size).toBe(0);
  });

  it('activates a Free signup without a receipt and reuses it on retry', async () => {
    const subscribe = () =>
      h.http().post('/subscriptions').set(user).send({ planId: 'plan_mech_free' });
    const first = await subscribe();
    const retry = await subscribe();

    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ status: 'ACTIVE', amount: 0, tier: 'Free' });
    expect(retry.body.data.id).toBe(first.body.data.id);
    expect(h.transactions.docs.size).toBe(0);
    expect(h.payments.docs.size).toBe(0);
    const events = h.rabbit.ofType('subscription.approved');
    expect(events).toHaveLength(2);
    expect(events[1].payload.eventId).toBe(events[0].payload.eventId);
    expect(events[0].payload).toMatchObject({ amount: 0, currency: 'USD' });
  });

  it('activates an existing paid draft when the user chooses Free', async () => {
    const id = await createDraft();
    const response = await h.http().patch(`/subscriptions/${id}/plan`)
      .set(user).send({ planId: 'plan_mech_free' });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ id, status: 'ACTIVE', tier: 'Free' });
    expect(response.body.data.transactionId).toBeUndefined();
    expect(h.payments.docs.size).toBe(0);
    expect(h.rabbit.ofType('subscription.approved')).toHaveLength(1);
  });

  it.each(COUNTS)('receipt submission x%i: exactly one succeeds, one payment, one upload, one event', async (n) => {
    const id = await createDraft();
    const statuses: number[] = [];
    for (let i = 0; i < n; i += 1) {
      statuses.push((await receipt(id)).status);
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 400)).toHaveLength(n - 1);
    expect(h.payments.docs.size).toBe(1);
    expect(h.s3.uploads).toHaveLength(1);
    expect(h.rabbit.ofType('subscription.pending_approval')).toHaveLength(1);
    expect(h.rabbit.ofType('payment.approval.requested')).toHaveLength(1);
    expectInvariants(h, { n });
  });

  it.each(COUNTS)('admin approval x%i: one 201, rest 400, one approved event, one push', async (n) => {
    const id = await pending();
    const statuses: number[] = [];
    for (let i = 0; i < n; i += 1) {
      statuses.push((await h.http().post(`/admin/subscriptions/${id}/approve`).set(adminHeaders).send({})).status);
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(h.rabbit.ofType('subscription.approved')).toHaveLength(1);
    // The subscriber's role (from user-context at create) rides on the event for billing.
    expect(h.rabbit.ofType('subscription.approved')[0].payload.userRole).toBe('MECHANIC');
    expect(h.oneSignal.notifications).toHaveLength(1);
    expectInvariants(h, { n });
    expectEventContract(h, { n });
  });

  it.each(COUNTS)('admin rejection x%i: one 201, rest 400, one expired event, one push', async (n) => {
    const id = await pending();
    const statuses: number[] = [];
    for (let i = 0; i < n; i += 1) {
      statuses.push(
        (await h.http().post(`/admin/subscriptions/${id}/reject`).set(adminHeaders).send({ reason: 'AMOUNT_MISMATCH' })).status,
      );
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(h.rabbit.ofType('subscription.expired')).toHaveLength(1);
    expect(h.oneSignal.notifications).toHaveLength(1);
    expectInvariants(h, { n });
  });

  it.each(COUNTS)('plan change to the same plan x%i leaves one subscription and one transaction', async (n) => {
    const id = await createDraft();
    for (let i = 0; i < n; i += 1) {
      const res = await h.http().patch(`/subscriptions/${id}/plan`).set(user).send({ planId: 'plan_mech_pro' });
      expect(res.status).toBe(200);
    }
    expect(h.subs.docs.size).toBe(1);
    expect(h.transactions.docs.size).toBe(1);
    expectInvariants(h, { n });
  });

  it('n repeated creates by one user reuse a single draft (one subscription, one transaction)', async () => {
    // One open subscription per user: a retried / repeated POST /subscriptions
    // returns the same DRAFT instead of piling up drafts and transactions.
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (n) => {
        h.reset(1, 0);
        const ids = new Set<string>();
        for (let i = 0; i < n; i += 1) {
          ids.add(await createDraft());
        }
        expect(ids.size).toBe(1);
        expect(h.subs.docs.size).toBe(1);
        expect(h.transactions.docs.size).toBe(1);
        expectInvariants(h, { n });
      }),
      fcParams({ numRuns: scaled(15) }),
    );
  });

  it('/subscriptions/me always resolves to the most recently created draft after repeated creates', async () => {
    await createDraft();
    const last = await createDraft();
    const res = await h.http().get('/subscriptions/me').set(user);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(last);
  });
});
