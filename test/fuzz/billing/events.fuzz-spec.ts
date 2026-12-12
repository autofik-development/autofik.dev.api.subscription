import { readIso, storeDates, parseTimestamp, successResponse } from '../../../src/utils/response.util';
import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import { knownBug } from '../support/knownBug';
import fc from 'fast-check';
import { jsonArb, stringArb } from '../support/arbitraries';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  BILLING_QUEUE,
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import {
  collectViolations,
  expectInvariants,
  snapshot,
} from '../support/invariants';

describe('billing event consumer fuzzing [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(FUZZ.seed, 0));

  const user = authHeaders(USERS.mechanicA);
  let seq = 0;

  async function make(
    target: 'DRAFT' | 'PENDING' | 'ACTIVE' | 'REJECTED' | 'EXPIRED',
    plan = 'plan_mech_pro',
  ): Promise<string> {
    const created = await h.http().post('/subscriptions').set(user).send({ planId: plan });
    const id = created.body.data.id as string;
    if (target === 'DRAFT') return id;
    await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', VALID_RECEIPT, { filename: 'r.jpg', contentType: 'image/jpeg' });
    if (target === 'PENDING') return id;
    if (target === 'REJECTED') {
      await h.http().post(`/admin/subscriptions/${id}/reject`).set(adminHeaders).send({ reason: 'INVALID_RECEIPT' });
      return id;
    }
    await h.http().post(`/admin/subscriptions/${id}/approve`).set(adminHeaders).send({});
    if (target === 'EXPIRED') {
      await deliver(expired(id));
    }
    return id;
  }

  const renewed = (subscriptionId: string, extra: Record<string, unknown> = {}) => ({
    eventType: 'subscription.renewed',
    eventId: `evt-${(seq += 1)}`,
    subscriptionId,
    userId: USERS.mechanicA.uuid,
    planId: 'plan_mech_pro',
    tier: 'PRO',
    state: 'APPROVED',
    amount: 99,
    currency: 'USD',
    transactionId: 'tx',
    startAt: '2026-01-01T00:00:00.000Z',
    expAt: '2027-01-01T00:00:00.000Z',
    approvedBy: 'billing',
    approvedAt: '2026-01-01T00:00:00.000Z',
    tokenBalance: 500,
    ...extra,
  });
  const planChanged = (id: string, extra: Record<string, unknown> = {}) =>
    renewed(id, { eventType: 'subscription.plan_changed', planId: 'plan_mech_std', tier: 'STANDARD', ...extra });
  const expired = (subscriptionId: string, extra: Record<string, unknown> = {}) => ({
    eventType: 'subscription.expired',
    eventId: `evt-${(seq += 1)}`,
    subscriptionId,
    userId: USERS.mechanicA.uuid,
    state: 'EXPIRED',
    expiredAt: '2026-06-01T00:00:00.000Z',
    ...extra,
  });
  const deliver = (payload: unknown) => h.rabbit.deliver(BILLING_QUEUE, payload);
  const docOf = (id: string) => [...h.subs.docs.values()].find((d) => String(d.id) === id);

  it.each([false, true])('expires paid plans without applying a Free fallback (early token cut: %s)', async (earlyCut) => {
    const id = await make('ACTIVE');
    const previousExpAt = new Date((docOf(id)?.expAtMs ?? docOf(id)?.expAt) as number).toISOString();
    const freePlan = {
      billingId: '507f1f77bcf86cd799439011',
      planId: 'plan_mech_free',
      startAt: previousExpAt,
      expAt: new Date(Date.parse(previousExpAt) + 365 * 86_400_000).toISOString(),
      tokenBalance: earlyCut ? 1 : 0,
    };
    const event = expired(id, { previousExpAt, freePlan });

    if (earlyCut) {
      expect(await deliver({
        eventType: 'billing.tokens_consumed',
        eventId: 'early-free-cut',
        subscriptionId: id,
        billingId: freePlan.billingId,
        tokenBalance: 0,
        consumedAt: new Date(Date.parse(previousExpAt) + 1000).toISOString(),
      })).toBe('acked');
    }

    expect(await deliver(event)).toBe('acked');
    expect(await deliver(event)).toBe('acked');
    expect(await deliver({ ...event, eventId: 'stale-free', freePlan: { ...freePlan, tokenBalance: 100 } })).toBe('acked');
    expect(docOf(id)).toMatchObject({
      status: 'EXPIRED',
      state: 'EXPIRED',
      planId: 'plan_mech_pro',
      tier: 'Pro',
    });
  });

  it.each(['ACTIVE', 'EXPIRED'] as const)('blocks a return to Free for a %s paid subscription', async status => {
    const id = await make(status);
    expect(await deliver(planChanged(id, { tier: 'Free', planId: 'plan_mech_free' }))).toBe('acked');
    expect(docOf(id)).toMatchObject({ status, tier: 'Pro' });
    const result = await h.http().post('/subscriptions').set(user).send({ planId: 'plan_mech_free' });
    expect(result.status).toBe(status === 'ACTIVE' ? 409 : 400);
    expect(h.subs.docs.size).toBe(1);
  });

  it('allows a first Free activation', async () => {
    const id = await make('DRAFT', 'plan_mech_free');
    expect(docOf(id)).toMatchObject({ status: 'ACTIVE', tier: 'Free' });
  });

  it('blocks switching a new draft to Free after an expired paid period', async () => {
    await make('EXPIRED');
    const draft = await make('DRAFT');
    const result = await h.http().patch('/subscriptions/' + draft + '/plan')
      .set(user).send({ planId: 'plan_mech_free' });
    expect(result.status).toBe(400);
    expect(docOf(draft)).toMatchObject({ status: 'DRAFT', tier: 'Pro' });
  });

  /* ------------------------------ malformed payloads ------------------------------ */

  it('arbitrary JSON payloads never change state and never hang the consumer', async () => {
    await make('ACTIVE');
    const before = snapshot(h);
    await fc.assert(
      fc.asyncProperty(jsonArb, async (payload) => {
        const outcome = await deliver(payload);
        expect(['acked', 'nacked']).toContain(outcome);
        expect(snapshot(h)).toBe(before);
      }),
      fcParams({ numRuns: scaled(150) }),
    );
  });

  it('payloads with a known eventType but missing/garbled fields never corrupt core invariants of OTHER data', async () => {
    const id = await make('ACTIVE');
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('subscription.renewed', 'subscription.plan_changed', 'subscription.expired'),
        fc.dictionary(fc.constantFrom('eventId', 'subscriptionId', 'userId'), stringArb(30)),
        async (eventType, fields) => {
          const outcome = await deliver({ eventType, ...fields });
          expect(['acked', 'nacked']).toContain(outcome);
          // anything that is not a real subscription id must leave the real one alone
          if (fields.subscriptionId !== id) {
            expect(docOf(id)?.status).toBe('ACTIVE');
          }
        },
      ),
      fcParams({ numRuns: scaled(100) }),
    );
  });

  it('unknown / missing eventType is ignored without state change', async () => {
    const id = await make('ACTIVE');
    const before = snapshot(h);
    for (const eventType of [undefined, null, 5, '', 'subscription.cancelled', 'subscription.approved', '__proto__', 'billing.x']) {
      expect(await deliver({ ...renewed(id), eventType })).toBe('acked');
    }
    expect(snapshot(h)).toBe(before);
  });

  it('events for nonexistent subscriptions are acked, change nothing and are not recorded as processed', async () => {
    await make('ACTIVE');
    const before = snapshot(h);
    for (const id of ['f'.repeat(24), '0'.repeat(24)]) {
      expect(await deliver(renewed(id))).toBe('acked');
      expect(await deliver(planChanged(id))).toBe('acked');
      expect(await deliver(expired(id))).toBe('acked');
    }
    expect(snapshot(h)).toBe(before);
  });

  /* --------------------------- type-mutated valid events --------------------------- */

  it('string-valued mutations of any event field never break the persisted subscription', async () => {
    const fields = ['eventId', 'userId', 'planId', 'tier', 'state', 'amount', 'currency', 'approvedBy', 'transactionId'];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...fields), stringArb(40), async (field, value) => {
        h.reset(FUZZ.seed, 0);
        const id = await make('ACTIVE');
        const outcome = await deliver(renewed(id, { eventId: `m-${(seq += 1)}`, [field]: value }));
        expect(['acked', 'nacked']).toContain(outcome);
        // fields the consumer actually persists: planId / tier (plan_changed) are checked below
        expect(collectViolations(h, ['core'], ['C2'])).toEqual([]);
      }),
      fcParams({ numRuns: scaled(60) }),
    );
  });

  // KNOWN BUG B-11: the consumer persists event fields with no validation.
  // `new Date(event.expAt)` of garbage is an Invalid Date, which is saved and
  // then makes EVERY later read of that subscription throw (toISOString on an
  // invalid Date) - a single poison event bricks the subscription.
  it('[B-11] a renewed event with an unparsable expAt is rejected, not persisted', async () => {
    const id = await make('ACTIVE');
    await deliver(renewed(id, { expAt: 'not-a-date' }));
    expect(collectViolations(h, ['core'])).toEqual([]);
  });

  it('[B-11] ...and the subscription is still readable afterwards', async () => {
    const id = await make('ACTIVE');
    await deliver(renewed(id, { expAt: 'not-a-date' }));
    const res = await h.http().get(`/admin/subscriptions/${id}`).set(adminHeaders);
    expect(res.status).toBe(200);
  });

  it.each([
    ['negative', -5],
    ['non-numeric string', 'lots'],
    ['object', { $inc: 1 }],
  ])('[B-11] tokenBalance=%s from an event is rejected, not persisted', async (_label, value) => {
    const id = await make('ACTIVE');
    await deliver(renewed(id, { tokenBalance: value }));
    expect(collectViolations(h, ['core'])).toEqual([]);
  });

  it.each([
    ['tier', { tier: 'GOLD' }],
    ['planId type', { planId: 12345 }],
    ['planId empty', { planId: '' }],
  ])('[B-11] plan_changed with invalid %s is rejected, not persisted', async (_label, patch) => {
    const id = await make('ACTIVE');
    await deliver(planChanged(id, patch));
    expect(collectViolations(h, ['core'])).toEqual([]);
  });

  // KNOWN BUG B-12: subscriptionId is passed to Mongo as-is. An operator object
  // matches *some* subscription and the event is applied to it.
  it('[B-12] an event whose subscriptionId is a Mongo operator object is not applied to any subscription', async () => {
    const victim = await make('ACTIVE');
    const before = snapshot(h);
    await deliver(expired({ $ne: null } as unknown as string));
    expect(docOf(victim)?.status).toBe('ACTIVE');
    expect(snapshot(h)).toBe(before);
  });

  /* ------------------------------ state-machine guards ------------------------------ */

  it.each(['renewed', 'plan_changed'])('persists the Billing approval pair for %s', async (kind) => {
    const id = await make('ACTIVE');
    const build = kind === 'renewed' ? renewed : planChanged;
    const approval = { approvedBy: 'admin-1', approvedAt: new Date('2026-12-10T15:56:55.432Z') };
    expect(await deliver(build(id, { approvedBy: approval.approvedBy, approvedAt: approval.approvedAt.toISOString() }))).toBe('acked');
    expect(docOf(id)).toMatchObject({ approvedBy: 'admin-1', approvedAt: '2026-12-10 22:56:55', approvedAtMs: approval.approvedAt.getTime() });
    expect(await deliver(build(id, { eventId: 'incomplete', approvedAt: 'invalid' }))).toBe('acked');
    expect(docOf(id)).toMatchObject({ approvedBy: 'admin-1', approvedAt: '2026-12-10 22:56:55', approvedAtMs: approval.approvedAt.getTime() });
  });

  it.each([
    ['ACTIVE', 'renewed', 'ACTIVE'],
    ['ACTIVE', 'plan_changed', 'ACTIVE'],
    ['ACTIVE', 'expired', 'EXPIRED'],
    ['EXPIRED', 'expired', 'EXPIRED'],
    ['EXPIRED', 'renewed', 'ACTIVE'],
    ['EXPIRED', 'plan_changed', 'ACTIVE'],
  ] as const)('documented transition: %s + %s -> %s', async (from, event, to) => {
    const id = await make(from);
    const payload = event === 'renewed' ? renewed(id) : event === 'plan_changed' ? planChanged(id) : expired(id);
    expect(await deliver(payload)).toBe('acked');
    expect(docOf(id)?.status).toBe(to);
    expectInvariants(h, { from, event }, undefined, ['H4']);
  });

  // KNOWN BUG B-13: the handlers apply ACTIVE/EXPIRED unconditionally. A
  // subscription that was never paid for (DRAFT/PENDING) or that an admin
  // REJECTED can be activated by a renewal/plan-change event, which violates
  // "a rejected subscription cannot become approved without a new lifecycle"
  // (and yields an ACTIVE row with no startAt/approvedBy).
  it.each([
    ['DRAFT', 'renewed'],
    ['DRAFT', 'plan_changed'],
    ['PENDING', 'renewed'],
    ['PENDING', 'plan_changed'],
    ['REJECTED', 'renewed'],
    ['REJECTED', 'plan_changed'],
  ] as const)('[B-13] %s + %s must not make the subscription ACTIVE', async (from, event) => {
    const id = await make(from);
    await deliver(event === 'renewed' ? renewed(id) : planChanged(id));
    expect(docOf(id)?.status).toBe(from);
  });

  it('expired on DRAFT/PENDING/REJECTED is applied consistently (status+state move together)', async () => {
    for (const from of ['DRAFT', 'PENDING', 'REJECTED'] as const) {
      h.reset(FUZZ.seed, 0);
      const id = await make(from);
      await deliver(expired(id));
      expect(collectViolations(h, ['core'], ['C9'])).toEqual([]);
      expect(docOf(id)?.status).toBe('EXPIRED');
    }
  });

  /* -------------------------------- idempotency -------------------------------- */

  it.each([1, 2, 10, 100])('the same event delivered %i times sequentially has the effect of one delivery', async (n) => {
    const id = await make('ACTIVE');
    const event = planChanged(id);
    await deliver(event);
    const afterOnce = JSON.stringify(docOf(id), (_k, v: unknown) => v);
    const updatedOnce = docOf(id)?.updatedAt;
    for (let i = 1; i < n; i += 1) {
      expect(await deliver(event)).toBe('acked');
    }
    expect(JSON.stringify(docOf(id))).toBe(afterOnce);
    expect(docOf(id)?.updatedAt).toEqual(updatedOnce);
    expect([...h.processedEvents.docs.values()].filter((d) => d.eventId === event.eventId)).toHaveLength(1);
  });

  it('concurrent duplicates converge to the same subscription state as a single delivery', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 2, max: FUZZ.concurrency }), async (seed, copies) => {
        h.reset(seed, 4);
        const id = await make('ACTIVE');
        const event = planChanged(id, { tokenBalance: 7 });
        await Promise.all(Array.from({ length: copies }, () => deliver(event)));
        expect(docOf(id)?.planId).toBe('plan_mech_std');
        expect(docOf(id)?.tokenBalance).toBe(7);
        expectInvariants(h, { seed, copies }, undefined, ['H4']);
      }),
      fcParams({ numRuns: scaled(30) }),
    );
  });

  // KNOWN BUG B-14: hasProcessed -> apply -> markProcessed is not atomic and
  // processed_billing_events has a plain (non-unique) index on eventId, so
  // concurrent duplicates are all applied and all recorded.
  it('[B-14] concurrent duplicate deliveries are recorded as processed exactly once', async () => {
    h.reset(1, 4);
    const id = await make('ACTIVE');
    const event = planChanged(id);
    await Promise.all(Array.from({ length: 6 }, () => deliver(event)));
    expect([...h.processedEvents.docs.values()].filter((d) => d.eventId === event.eventId)).toHaveLength(1);
  });

  // KNOWN BUG B-14b: an event without an eventId bypasses the idempotency guard
  // (the first one is recorded under eventId=undefined and every later event
  // without an id is then skipped as a "duplicate" - or, on a real Mongo,
  // all are applied).
  it('[B-14b] an event without an eventId is refused rather than applied', async () => {
    const id = await make('ACTIVE');
    const event = planChanged(id, { eventId: undefined });
    await deliver(event);
    expect(docOf(id)?.planId).toBe('plan_mech_pro');
  });

  /* ---------------------------- ordering & random sequences ---------------------------- */

  it('any interleaving / reordering / duplication of billing events keeps every core invariant', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            kind: fc.constantFrom('renewed', 'plan_changed', 'expired'),
            idx: fc.integer({ min: 0, max: 3 }), // small id pool => duplicates & reordering
            token: fc.nat({ max: 10_000 }),
          }),
          { minLength: 1, maxLength: FUZZ.maxOperations * 2, size: 'max' },
        ),
        fc.integer({ min: 0, max: 1_000 }),
        async (events, seed) => {
          h.reset(seed, 3);
          const id = await make('ACTIVE');
          const log: string[] = [];
          for (const [i, e] of events.entries()) {
            const eventId = `pool-${e.kind}-${e.idx}`;
            const payload =
              e.kind === 'renewed'
                ? renewed(id, { eventId, tokenBalance: e.token })
                : e.kind === 'plan_changed'
                  ? planChanged(id, { eventId, tokenBalance: e.token })
                  : expired(id, { eventId });
            log.push(`${i + 1}. ${JSON.stringify({ kind: e.kind, eventId, token: e.token })}`);
            expect(await deliver(payload)).toBe('acked');
          }
          const processed = [...h.processedEvents.docs.values()].map((d) => d.eventId as string);
          expect(new Set(processed).size).toBe(processed.length); // each eventId applied at most once
          expectInvariants(h, `seed=${seed}\n${log.join('\n')}`, undefined, ['H4']);
          expect(['ACTIVE', 'EXPIRED']).toContain(docOf(id)?.status);
        },
      ),
      fcParams({ numRuns: scaled(50) }),
    );
  });

  it('billing events racing each other (seeded schedule) never leave an invalid status/state pair', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 100_000 }), async (seed) => {
        h.reset(seed, 4);
        const id = await make('ACTIVE');
        await Promise.all([deliver(renewed(id)), deliver(expired(id)), deliver(planChanged(id)), deliver(expired(id))]);
        expectInvariants(h, { seed }, undefined, ['H4']);
      }),
      fcParams({ numRuns: scaled(60) }),
    );
  });
});

it.each([
  ['2026-12-10T15:40:32.000Z', '2026-12-10 22:40:32'],
  ['2026-12-10T17:00:00.000Z', '2026-12-11 00:00:00'],
  ['2026-12-11T05:00:00.000Z', '2026-12-11 12:00:00'],
  ['2026-12-11T07:00:00.000Z', '2026-12-11 14:00:00'],
  ['2026-12-11T02:09:08.000Z', '2026-12-11 09:09:08'],
])('round trips %s in Cambodia time', (iso, local) => {
  const date = new Date(iso);
  expect(storeDates({ createdAt: date })).toEqual({ createdAt: local, createdAtMs: date.getTime() });
  expect(parseTimestamp(local).toISOString()).toBe(iso);
  expect(successResponse({ createdAt: iso }, '', '').data.createdAt).toBe(local);
  expect(readIso(date)).toBe(iso);
});
