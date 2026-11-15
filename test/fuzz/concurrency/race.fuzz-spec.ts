import { VALID_RECEIPT } from '../support/harness';
import { HttpException } from '@nestjs/common';
import fc from 'fast-check';
import { knownBug } from '../support/knownBug';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  BILLING_QUEUE,
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import {
  collectEventViolations,
  collectViolations,
  expectEventContract,
  expectInvariants,
} from '../support/invariants';

/**
 * Race fuzzing. Every fake I/O call yields a seeded number of microtask hops
 * (see fakes.ts Scheduler), so a given `seed` is one exact interleaving of the
 * concurrent operations - found by search, replayed by seed, never by sleeping.
 *
 * FUZZ_SEED / FUZZ_REPLAY_PATH replay the fast-check case; the interleaving
 * seed is printed in every failure message.
 */
describe('concurrency / race fuzzing [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const user = authHeaders(USERS.mechanicA);
  const seeds = fc.integer({ min: 0, max: 1_000_000 });
  const hops = fc.integer({ min: 1, max: 6 });
  let evt = 0;

  async function createDraft(): Promise<string> {
    const res = await h.http().post('/subscriptions').set(user).send({ planId: 'plan_mech_pro' });
    return res.body.data.id as string;
  }
  // Races are driven through the SERVICE layer with Promise.all. Over loopback
  // HTTP the second request would only arrive in a later event-loop turn, after
  // the first had already finished (all fake I/O resolves in microtasks), so
  // nothing would ever overlap. Starting both calls in the same tick lets the
  // seeded scheduler choose the interleaving.
  const asUser = { id: USERS.mechanicA.uuid, role: 'MECHANIC' as const };
  const settle = async (call: () => Promise<unknown>): Promise<{ status: number }> => {
    try {
      await call();
      return { status: 201 };
    } catch (error) {
      if (error instanceof HttpException) return { status: error.getStatus() };
      throw error;
    }
  };
  const receipt = (id: string) =>
    settle(() =>
      h.paymentService.submitPayment(asUser, { subscriptionId: id }, {
        originalname: 'r.jpg',
        mimetype: 'image/jpeg',
        buffer: VALID_RECEIPT,
        size: VALID_RECEIPT.length,
      }),
    );
  const approve = (id: string) => settle(() => h.subscriptionService.approveSubscription('admin-1', id));
  const reject = (id: string) =>
    settle(() => h.subscriptionService.rejectSubscription('admin-1', id, { reason: 'SUSPECTED_FRAUD' }));
  const changePlan = (id: string, planId: string) =>
    settle(() => h.subscriptionService.changeSubscriptionPlan(asUser, id, { planId }));
  const expireEvent = (id: string) =>
    h.rabbit.deliver(BILLING_QUEUE, {
      eventType: 'subscription.expired',
      eventId: `race-${(evt += 1)}`,
      subscriptionId: id,
      userId: USERS.mechanicA.uuid,
      state: 'EXPIRED',
      expiredAt: new Date().toISOString(),
    });
  const docOf = (id: string) => [...h.subs.docs.values()].find((d) => String(d.id) === id);

  /** Sets up state sequentially (no races), then races the given calls. */
  async function race(
    seed: number,
    maxHops: number,
    prepare: () => Promise<string>,
    attempts: Array<(id: string) => Promise<unknown>>,
  ): Promise<{ id: string; results: unknown[] }> {
    h.reset(seed, 0);
    const id = await prepare();
    h.scheduler.reseed(seed);
    h.scheduler.maxHops = maxHops;
    const results = await Promise.all(attempts.map((attempt) => attempt(id)));
    h.scheduler.maxHops = 0;
    return { id, results };
  }

  const toPending = async () => {
    const id = await createDraft();
    await receipt(id);
    return id;
  };

  const statusOf = (r: unknown) => (r as { status: number }).status;

  it('approve || reject: the admin always gets a coherent outcome and persistence agrees with it', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id, results } = await race(seed, maxHops, toPending, [approve, reject]);
        const winners = results.filter((r) => statusOf(r) === 201).length;
        const doc = docOf(id);
        // Whatever the interleaving, the subscription ends terminal and valid...
        expect(['ACTIVE', 'REJECTED']).toContain(doc?.status);
        expectInvariants(h, `seed=${seed} maxHops=${maxHops} winners=${winners}`, ['core']);
        expect(winners).toBeGreaterThanOrEqual(1);
      }),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  // KNOWN BUG B-15: approve and reject both read the same PENDING snapshot,
  // pass their status guard, and then write payment, transaction and
  // subscription as three independent, non-atomic updates. Interleaved, the
  // subscription can end REJECTED while the payment says SUCCESS (or ACTIVE
  // with a FAILED payment/transaction), and both HTTP calls report success.
  it('[B-15] approve || reject: exactly one wins and subscription, payment and transaction agree', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id, results } = await race(seed, maxHops, toPending, [approve, reject]);
        expect(results.filter((r) => statusOf(r) === 201)).toHaveLength(1);
        expect(docOf(id)?.status).toMatch(/ACTIVE|REJECTED/);
        expectInvariants(h, `seed=${seed} maxHops=${maxHops}`, ['coherence'], ['H3', 'H4']);
      }),
      fcParams({ numRuns: scaled(200) }),
    );
  });

  // KNOWN BUG B-16: two concurrent approvals both pass the PENDING guard, so the
  // approved event is published twice and the user is notified twice.
  it('[B-16] approve || approve: one 201, one 400, one event, one notification', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { results } = await race(seed, maxHops, toPending, [approve, approve]);
        expect(results.map(statusOf).sort()).toEqual([201, 400]);
        expect(h.rabbit.ofType('subscription.approved')).toHaveLength(1);
        expect(h.oneSignal.notifications).toHaveLength(1);
      }),
      fcParams({ numRuns: scaled(200) }),
    );
  });

  it('approve || approve: state and outbound events always stay structurally valid', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        await race(seed, maxHops, toPending, [approve, approve]);
        expectInvariants(h, { seed, maxHops }, undefined, ['H4']);
        // schema/uniqueness of every event that WAS published (E3/E4 are B-16)
        expect(collectEventViolations(h).filter((v) => !/^E[34] /.test(v))).toEqual([]);
      }),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  // KNOWN BUG B-17: two concurrent receipt submissions both see DRAFT, so two
  // receipt-bearing payments are created, two uploads happen and two
  // payment.approval.requested / subscription.pending_approval events go out.
  it('[B-17] submit || submit: one payment, one upload, one pending_approval event', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { results } = await race(seed, maxHops, createDraft, [receipt, receipt]);
        expect(results.map(statusOf).sort()).toEqual([201, 400]);
        expect(h.s3.uploads).toHaveLength(1);
        expect(h.rabbit.ofType('subscription.pending_approval')).toHaveLength(1);
      }),
      fcParams({ numRuns: scaled(200) }),
    );
  });

  it('submit || submit: whatever happens the subscription is PENDING and structurally valid', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id } = await race(seed, maxHops, createDraft, [receipt, receipt]);
        expect(docOf(id)?.status).toBe('PENDING');
        expectInvariants(h, { seed, maxHops }, ['core']);
      }),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  it('reject || reject: terminal REJECTED, valid invariants', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id } = await race(seed, maxHops, toPending, [reject, reject]);
        expect(docOf(id)?.status).toBe('REJECTED');
        expectInvariants(h, { seed, maxHops }, undefined, ['H3', 'H4']);
      }),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  it('approve || billing "expired": status and state always move together (no torn pair)', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id } = await race(seed, maxHops, toPending, [approve, expireEvent]);
        const doc = docOf(id);
        expect(['ACTIVE', 'EXPIRED']).toContain(doc?.status);
        expectInvariants(h, { seed, maxHops, final: doc?.status }, ['core'], ['C9']);
      }),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  it('changePlan || submit: subscription ends in one valid state (plan is whichever won)', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id } = await race(seed, maxHops, createDraft, [
          (sid) => changePlan(sid, 'plan_mech_std'),
          receipt,
        ]);
        expect(['DRAFT', 'PENDING']).toContain(docOf(id)?.status);
        expectInvariants(h, { seed, maxHops }, ['core']);
      }),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  it('many independent subscriptions processed concurrently never bleed into each other', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        h.reset(seed, 0);
        // One open subscription per user: each subscription has its own mechanic.
        const owners = Array.from({ length: FUZZ.concurrency }, (_, i) => ({
          uuid: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
          role: 'MECHANIC' as const,
        }));
        const ids = await Promise.all(
          owners.map(async (owner) => {
            const res = await h.http().post('/subscriptions').set(authHeaders(owner)).send({ planId: 'plan_mech_pro' });
            return res.body.data.id as string;
          }),
        );
        expect(new Set(ids).size).toBe(ids.length);
        h.scheduler.reseed(seed);
        h.scheduler.maxHops = maxHops;
        const receiptAs = (id: string, i: number) =>
          settle(() =>
            h.paymentService.submitPayment({ id: owners[i].uuid, role: 'MECHANIC' }, { subscriptionId: id }, {
              originalname: 'r.jpg',
              mimetype: 'image/jpeg',
              buffer: VALID_RECEIPT,
              size: VALID_RECEIPT.length,
            }),
          );
        await Promise.all(ids.map((id, i) => receiptAs(id, i).then(() => (i % 2 ? approve(id) : reject(id)))));
        h.scheduler.maxHops = 0;
        ids.forEach((id, i) => expect(docOf(id)?.status).toBe(i % 2 ? 'ACTIVE' : 'REJECTED'));
        expectInvariants(h, { seed, maxHops });
        expectEventContract(h, { seed, maxHops });
      }),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('cache + write races: after any interleaving the cached subscription is never staler than the database', async () => {
    await fc.assert(
      fc.asyncProperty(seeds, hops, async (seed, maxHops) => {
        const { id } = await race(seed, maxHops, toPending, [approve, () => settle(() => h.subscriptionService.getAdminSubscriptionDetail(id0()))]);
        // reads re-populate the cache; after the writer finished the cache must not
        // hold PENDING while the row is ACTIVE.
        const cached = h.redis.store.get(`subscription:${id}`);
        if (cached) {
          expect(JSON.parse(cached).status).toBe(docOf(id)?.status);
        }
      }),
      fcParams({ numRuns: scaled(60) }),
    );
    function id0(): string {
      return [...h.subs.docs.values()][0]?.id?.toString() ?? '0'.repeat(24);
    }
  });

  it('exposes violations through collectViolations without throwing (harness self-check)', () => {
    h.reset(1, 0);
    expect(collectViolations(h)).toEqual([]);
    expect(collectEventViolations(h)).toEqual([]);
  });
});
