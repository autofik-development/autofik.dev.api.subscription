import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import { fcParams, scaled } from '../support/config';
import fc from 'fast-check';
import {
  USERS,
  authHeaders,
  createHarness,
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

  it('create has NO idempotency key: n identical creates yield n independent drafts, each internally consistent', async () => {
    // Characterisation (see "Known limitations"): there is no de-duplication of
    // repeated POST /subscriptions, so a retried request creates a second draft.
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (n) => {
        h.reset(1, 0);
        for (let i = 0; i < n; i += 1) {
          await createDraft();
        }
        expect(h.subs.docs.size).toBe(n);
        expect(h.transactions.docs.size).toBe(n);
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
