import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import { knownBug } from '../support/knownBug';
import fc from 'fast-check';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  BILLING_QUEUE,
  USERS,
  authHeaders,
  createHarness,
  type Harness,
  type TestUser,
} from '../support/harness';
import {
  collectViolations,
  expectEventContract,
  expectInvariants,
} from '../support/invariants';

/**
 * Model-based fuzzing of the subscription state machine.
 *
 * The model below is derived from src/service/subscription.service.ts,
 * src/service/payment.service.ts and src/consumer/billing-event.consumer.ts:
 *
 *   create        -> DRAFT                       (plan role must match caller)
 *   changePlan    : owner, DRAFT only            (stays DRAFT)
 *   submit        : owner, DRAFT only            (DRAFT -> PENDING when a receipt is given)
 *   approve       : PENDING only                 (PENDING -> ACTIVE)
 *   reject        : PENDING only                 (PENDING -> REJECTED)
 *   billing events (only generated for ACTIVE / EXPIRED subscriptions):
 *       renewed / plan_changed -> ACTIVE,  expired -> EXPIRED
 *
 * Every generated sequence is replayed over real HTTP + the real consumer, the
 * response code of each step is predicted, and after every step the persisted
 * state must equal the model's and satisfy every domain invariant.
 */

type Actor = 'A' | 'B' | 'G';
const ACTORS: Record<Actor, TestUser> = {
  A: USERS.mechanicA,
  B: USERS.mechanicB,
  G: USERS.garage,
};
const PLAN_ROLE: Record<string, string> = {
  plan_mech_free: 'MECHANIC',
  plan_mech_pro: 'MECHANIC',
  plan_mech_std: 'MECHANIC',
  plan_garage_pro: 'GARAGE',
};
const PLANS = Object.keys(PLAN_ROLE);
const REASONS = [
  'INVALID_RECEIPT',
  'AMOUNT_MISMATCH',
  'DUPLICATE_RECEIPT',
  'SUSPECTED_FRAUD',
] as const;

/** 'owner' = the subscription's owner; 'auto' = a plan matching the actor's role. */
type ActorRef = Actor | 'owner';
type Op =
  | { kind: 'create'; actor: Actor; plan: string }
  | { kind: 'changePlan'; sub: number; actor: ActorRef; plan: string }
  | {
      kind: 'submit';
      sub: number;
      actor: ActorRef;
      receipt: 'file' | 'url' | 'none';
    }
  | { kind: 'approve'; sub: number }
  | { kind: 'reject'; sub: number; reason: (typeof REASONS)[number] }
  | {
      kind: 'billing';
      sub: number;
      event: 'renewed' | 'plan_changed' | 'expired';
      plan: string;
    }
  | { kind: 'pay'; actor: Actor }
  | { kind: 'repeatLast' };

const actorArb = fc.constantFrom<Actor>('A', 'B', 'G');
const planArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant('auto') },
  { weight: 1, arbitrary: fc.constantFrom(...PLANS) },
);
const actorRefArb = fc.oneof(
  { weight: 5, arbitrary: fc.constant<ActorRef>('owner') },
  { weight: 1, arbitrary: actorArb },
);
const subArb = fc.nat({ max: 5 });

// fast-check infers optional record keys on some TypeScript versions; the shape is exactly Op.
const opArb = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('create' as const), actor: actorArb, plan: planArb }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('changePlan' as const), sub: subArb, actor: actorRefArb, plan: planArb }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('submit' as const),
      sub: subArb,
      actor: actorRefArb,
      receipt: fc.constantFrom<'file' | 'url' | 'none'>('file', 'file', 'url', 'none'),
    }),
  },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('approve' as const), sub: subArb }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('reject' as const), sub: subArb, reason: fc.constantFrom(...REASONS) }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('billing' as const),
      sub: subArb,
      event: fc.constantFrom<'renewed' | 'plan_changed' | 'expired'>('renewed', 'plan_changed', 'expired'),
      plan: planArb,
    }),
  },
  { weight: 6, arbitrary: fc.record({ kind: fc.constant('pay' as const), actor: actorArb }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'repeatLast' as const }) },
) as unknown as fc.Arbitrary<Op>;

interface ModelSub {
  id: string;
  owner: Actor;
  status: 'DRAFT' | 'PENDING' | 'ACTIVE' | 'REJECTED' | 'EXPIRED';
  planId: string;
}

const describeOp = (op: Op, i: number): string =>
  `${i + 1}. ${JSON.stringify(op)}`;

describe('subscription lifecycle - model-based fuzzing [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const eventSeq = { n: 0 };
  const reached = new Map<string, number>();

  async function run(ops: Op[], schedulerSeed: number): Promise<ModelSub[]> {
    h.reset(schedulerSeed, 0); // sequential: this property is about transitions, races live elsewhere
    eventSeq.n = 0;
    const subs: ModelSub[] = [];
    const log: string[] = [];
    let last: Op | undefined;

    const pick = (i: number): ModelSub | undefined =>
      subs.length ? subs[i % subs.length] : undefined;

    const autoPlan = (plan: string, actor: Actor): string =>
      plan !== 'auto' ? plan : actor === 'G' ? 'plan_garage_pro' : (['plan_mech_free', 'plan_mech_pro', 'plan_mech_std'] as const)[subs.length % 3];
    const who = (ref: ActorRef, sub: ModelSub): Actor => (ref === 'owner' ? sub.owner : ref);

    async function step(op: Op): Promise<void> {
      switch (op.kind) {
        case 'create': {
          op = { ...op, plan: autoPlan(op.plan, op.actor) };
          const res = await h
            .http()
            .post('/subscriptions')
            .set(authHeaders(ACTORS[op.actor]))
            .send({ planId: op.plan });
          const allowed = PLAN_ROLE[op.plan] === ACTORS[op.actor].role;
          // One open subscription per user: the newest DRAFT / PENDING / ACTIVE one.
          const creator = op.actor;
          const open = subs
            .filter((s) => s.owner === creator && ['DRAFT', 'PENDING', 'ACTIVE'].includes(s.status))
            .at(-1);
          if (!allowed) {
            expect(res.status).toBe(403);
          } else if (open && open.status !== 'DRAFT') {
            expect(res.status).toBe(409); // ACTIVE or PENDING: renew / wait instead
          } else if (open) {
            expect(res.status).toBe(201); // the existing draft is reused with the new plan
            expect(res.body.data.id).toBe(open.id);
            open.planId = op.plan;
          } else {
            expect(res.status).toBe(201);
            subs.push({ id: res.body.data.id, owner: op.actor, status: 'DRAFT', planId: op.plan });
          }
          return;
        }
        case 'changePlan': {
          const sub = pick(op.sub);
          if (!sub) return;
          const actor = who(op.actor, sub);
          const plan = autoPlan(op.plan, actor);
          const res = await h
            .http()
            .patch(`/subscriptions/${sub.id}/plan`)
            .set(authHeaders(ACTORS[actor]))
            .send({ planId: plan });
          let expected: number;
          if (sub.owner !== actor) expected = 403;
          else if (sub.status !== 'DRAFT') expected = 400;
          else if (PLAN_ROLE[plan] !== ACTORS[actor].role) expected = 403;
          else expected = 200;
          expect(res.status).toBe(expected);
          if (expected === 200) sub.planId = plan;
          return;
        }
        case 'submit': {
          const sub = pick(op.sub);
          if (!sub) return;
          const actor = who(op.actor, sub);
          let req = h
            .http()
            .post(`/subscriptions/${sub.id}/payment`)
            .set(authHeaders(ACTORS[actor]));
          if (op.receipt === 'file') {
            req = req.attach('receipt', VALID_RECEIPT, {
              filename: 'r.jpg',
              contentType: 'image/jpeg',
            });
          } else if (op.receipt === 'url') {
            req = req.field('receiptUrl', 'https://files.example/r.jpg');
          } else {
            req = req.field('note', 'no receipt');
          }
          const res = await req;
          let expected: number;
          if (sub.owner !== actor) expected = 403;
          else if (sub.status !== 'DRAFT') expected = 400;
          // only an uploaded file (or a link into OUR storage) is a receipt: a
          // URL to another site, or nothing at all, is refused
          else if (op.receipt !== 'file') expected = 400;
          else expected = 201;
          expect(res.status).toBe(expected);
          if (expected === 201) sub.status = 'PENDING';
          return;
        }
        case 'approve':
        case 'reject': {
          const sub = pick(op.sub);
          if (!sub) return;
          const res = await h
            .http()
            .post(`/admin/subscriptions/${sub.id}/${op.kind}`).set(adminHeaders)
            .send(op.kind === 'reject' ? { reason: op.reason } : {});
          const expected = sub.status === 'PENDING' ? 201 : 400;
          expect(res.status).toBe(expected);
          if (expected === 201) sub.status = op.kind === 'approve' ? 'ACTIVE' : 'REJECTED';
          return;
        }
        case 'billing': {
          const sub = pick(op.sub);
          // Billing only knows paid subscriptions; others are covered by
          // billing/events.fuzz-spec.ts (which documents the gaps).
          if (!sub || (sub.status !== 'ACTIVE' && sub.status !== 'EXPIRED')) return;
          eventSeq.n += 1;
          const billingPlan = autoPlan(op.plan, sub.owner);
          const base = {
            eventId: `evt-${eventSeq.n}`,
            subscriptionId: sub.id,
            userId: ACTORS[sub.owner].uuid,
            state: 'APPROVED',
          };
          const payload =
            op.event === 'expired'
              ? { ...base, eventType: 'subscription.expired', state: 'EXPIRED', expiredAt: new Date().toISOString() }
              : {
                  ...base,
                  eventType: `subscription.${op.event}`,
                  planId: billingPlan,
                  tier: 'PRO',
                  amount: 10,
                  currency: 'USD',
                  transactionId: 'x',
                  startAt: new Date().toISOString(),
                  expAt: new Date(Date.now() + 86_400_000).toISOString(),
                  approvedBy: 'billing',
                  approvedAt: new Date().toISOString(),
                  tokenBalance: 5,
                };
          expect(await h.rabbit.deliver(BILLING_QUEUE, payload)).toBe('acked');
          if (op.event === 'expired') sub.status = 'EXPIRED';
          else {
            sub.status = 'ACTIVE';
            if (op.event === 'plan_changed') sub.planId = billingPlan;
          }
          return;
        }
        case 'pay': {
          // macro: a role-matching create followed by an owner receipt upload
          await step({ kind: 'create', actor: op.actor, plan: 'auto' });
          await step({ kind: 'submit', sub: subs.length - 1, actor: 'owner', receipt: 'file' });
          return;
        }
        case 'repeatLast':
          if (last && last.kind !== 'repeatLast') await step(last);
          return;
      }
    }

    for (const [i, op] of ops.entries()) {
      log.push(describeOp(op, i));
      try {
        await step(op);
        if (op.kind !== 'repeatLast') last = op;

        // model <-> persistence must agree after EVERY step
        for (const sub of subs) {
          const doc = [...h.subs.docs.values()].find((d) => String(d.id) === sub.id);
          expect({ id: sub.id, status: doc?.status, planId: doc?.planId }).toEqual({
            id: sub.id,
            status: sub.status,
            planId: sub.planId,
          });
        }
        for (const sub of subs) {
          reached.set(sub.status, (reached.get(sub.status) ?? 0) + 1);
        }
        // H4 (transaction/plan drift after changePlan) is a separate, pinned defect (B-08).
        expectInvariants(h, `after op ${i + 1}`, undefined, ['H4']);
        expectEventContract(h, `after op ${i + 1}`);
      } catch (error) {
        throw new Error(
          `Lifecycle fuzz failed (scheduler seed ${schedulerSeed})\nOperation sequence:\n${log.join('\n')}\n\n${(error as Error).message}`,
          { cause: error },
        );
      }
    }
    return subs;
  }

  it('every operation sequence ends in the state the model predicts and keeps every invariant', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(opArb, { minLength: 3, maxLength: FUZZ.maxOperations, size: 'max' }),
        async (ops) => {
          await run(ops, FUZZ.seed);
        },
      ),
      fcParams(),
    );

    // Guard against a vacuous pass: the generator must really drive
    // subscriptions into every status the model knows about.
    console.log('[fuzz] lifecycle coverage', JSON.stringify([...reached]));
    for (const status of ['DRAFT', 'PENDING', 'ACTIVE', 'REJECTED', 'EXPIRED']) {
      expect({ status, reached: reached.get(status) ?? 0 }).toEqual({
        status,
        reached: expect.any(Number),
      });
      expect(reached.get(status) ?? 0).toBeGreaterThan(0);
    }
  });

  it('invalid transitions are rejected and leave the subscription byte-for-byte unchanged', async () => {
    // Drive one subscription into each terminal-ish state, then attack it with
    // every operation that is NOT valid there.
    const ATTACKS: Op[] = [
      { kind: 'changePlan', sub: 0, actor: 'A', plan: 'plan_mech_pro' },
      { kind: 'submit', sub: 0, actor: 'A', receipt: 'file' },
      { kind: 'approve', sub: 0 },
      { kind: 'reject', sub: 0, reason: 'SUSPECTED_FRAUD' },
    ];
    const SETUPS: Array<[string, Op[], Op[]]> = [
      // [state, ops reaching it, attacks that must be refused there]
      ['ACTIVE', [{ kind: 'create', actor: 'A', plan: 'plan_mech_pro' }, { kind: 'submit', sub: 0, actor: 'A', receipt: 'file' }, { kind: 'approve', sub: 0 }], ATTACKS],
      ['REJECTED', [{ kind: 'create', actor: 'A', plan: 'plan_mech_pro' }, { kind: 'submit', sub: 0, actor: 'A', receipt: 'file' }, { kind: 'reject', sub: 0, reason: 'INVALID_RECEIPT' }], ATTACKS],
      ['PENDING', [{ kind: 'create', actor: 'A', plan: 'plan_mech_pro' }, { kind: 'submit', sub: 0, actor: 'A', receipt: 'file' }], ATTACKS.slice(0, 2)],
      ['DRAFT', [{ kind: 'create', actor: 'A', plan: 'plan_mech_pro' }], ATTACKS.slice(2)],
    ];

    for (const [state, setup, attacks] of SETUPS) {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.constantFrom(...attacks), { minLength: 1, maxLength: 8 }),
          async (repeated) => {
            await run([...setup], FUZZ.seed);
            const before = JSON.stringify([...h.subs.docs.values()]);
            const events = h.rabbit.published.length;
            for (const attack of repeated) {
              // `run` would re-assert the model; here we only need the refusal.
              const sub = [...h.subs.docs.values()][0];
              const id = String(sub.id);
              const res =
                attack.kind === 'changePlan'
                  ? await h.http().patch(`/subscriptions/${id}/plan`).set(authHeaders(USERS.mechanicA)).send({ planId: 'plan_mech_std' })
                  : attack.kind === 'submit'
                    ? await h.http().post(`/subscriptions/${id}/payment`).set(authHeaders(USERS.mechanicA)).attach('receipt', VALID_RECEIPT, { filename: 'x.jpg', contentType: 'image/jpeg' })
                    : attack.kind === 'approve'
                      ? await h.http().post(`/admin/subscriptions/${id}/approve`).set(adminHeaders).send({})
                      : await h.http().post(`/admin/subscriptions/${id}/reject`).set(adminHeaders).send({ reason: 'SUSPECTED_FRAUD' });
              expect([state, attack.kind, res.status]).toEqual([state, attack.kind, 400]);
            }
            expect(JSON.stringify([...h.subs.docs.values()])).toBe(before);
            expect(h.rabbit.published.length).toBe(events);
          },
        ),
        fcParams({ numRuns: scaled(15) }),
      );
    }
  });

  /* ------------------------------- known defects ------------------------------- */

  // KNOWN BUG B-08: changeSubscriptionPlan updates the subscription's plan but
  // never touches the transaction created for the *original* plan, so the
  // payment the user is asked to make (and an admin approves) carries the old
  // plan's price and planId.
  it('[B-08] after a plan change the payment amount is the NEW plan price', async () => {
    h.reset(FUZZ.seed, 0);
    const created = await h.http().post('/subscriptions').set(authHeaders(USERS.mechanicA)).send({ planId: 'plan_mech_free' });
    const id = created.body.data.id as string;
    await h.http().patch(`/subscriptions/${id}/plan`).set(authHeaders(USERS.mechanicA)).send({ planId: 'plan_mech_pro' });
    const paid = await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(authHeaders(USERS.mechanicA))
      .attach('receipt', VALID_RECEIPT, { filename: 'r.jpg', contentType: 'image/jpeg' });

    expect(paid.body.data.payment.amount).toBe(99); // plan_mech_pro price
  });

  it('[B-08] invariant H4: transaction.planId follows subscription.planId', async () => {
    h.reset(FUZZ.seed, 0);
    const created = await h.http().post('/subscriptions').set(authHeaders(USERS.mechanicA)).send({ planId: 'plan_mech_free' });
    await h
      .http()
      .patch(`/subscriptions/${created.body.data.id}/plan`)
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_mech_pro' });
    expect(collectViolations(h, ['coherence'])).toEqual([]);
  });

  it('keeps a submitted payment pending and permits approval after 24 hours', async () => {
    h.reset(FUZZ.seed, 0);
    jest.useFakeTimers({
      now: new Date('2026-01-01T08:00:00Z'),
      doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    try {
      const mechanic = authHeaders(USERS.mechanicA);
      const created = await h.http().post('/subscriptions').set(mechanic).send({ planId: 'plan_mech_pro' });
      const id = created.body.data.id as string;
      const submitted = await h.http()
        .post(`/subscriptions/${id}/payment`)
        .set(mechanic)
        .attach('receipt', VALID_RECEIPT, { filename: 'r.jpg', contentType: 'image/jpeg' });
      expect(submitted.status).toBe(201);
      expect(submitted.body.data.payment).not.toHaveProperty('approvalDeadline');
      expect([...h.payments.docs.values()][0]).not.toHaveProperty('approvalDeadline');
      expect(submitted.body.data.payment.paidAt).toBe('2026-01-01 00:00:00');
      expect([...h.payments.docs.values()][0].paidAt).toEqual(new Date('2026-01-01T00:00:00.000Z'));

      jest.setSystemTime(new Date('2026-01-03T08:00:00Z'));
      const current = await h.http().get('/subscriptions/me').set(mechanic);
      expect(current.body.data.status).toBe('PENDING');
      expect(h.rabbit.ofType('payment.approval.timeout')).toHaveLength(0);

      const approved = await h.http().post(`/admin/subscriptions/${id}/approve`).set(adminHeaders).send({});
      expect(approved.status).toBe(201);
      expect(approved.body.data.subscription.status).toBe('ACTIVE');
      expect(approved.body.data.payment.paidAt).toBe('2026-01-03 00:00:00');
      expect([...h.payments.docs.values()][0].paidAt).toEqual(new Date('2026-01-03T00:00:00.000Z'));
      expect([...h.transactions.docs.values()][0].paidAt).toEqual(new Date('2026-01-03T00:00:00.000Z'));
      expectEventContract(h);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('create and /me carry the plan text and features [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  const starterPlan = {
    id: 'plan_mech_starter',
    key: 'mechanic-starter',
    name: 'Starter',
    description: 'Regular users - most popular choice.',
    price: 12,
    currency_code: 'khr',
    billing_cycle: 'yearly',
    role: 'MECHANIC',
    tier: 'starter',
    features: {
      items: ['Up to ~15 service bookings', 'AI recommendations'],
    },
  };
  beforeEach(() => {
    h.reset();
    h.planApi.plans = [starterPlan];
  });

  const features = {
    items: { '1': 'Up to ~15 service bookings', '2': 'AI recommendations' },
  };

  it('create answers the plan description and features', async () => {
    const created = await h
      .http()
      .post('/subscriptions')
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_mech_starter' });

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      planName: 'Starter',
      planDescription: 'Regular users - most popular choice.',
      currency: 'KHR',
      features,
    });
  });

  it('/me answers the same, so the screen needs no second call', async () => {
    h.planApi.plans = [{ ...starterPlan, features }];
    await h
      .http()
      .post('/subscriptions')
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_mech_starter' });

    const me = await h
      .http()
      .get('/subscriptions/me')
      .set(authHeaders(USERS.mechanicA));

    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({
      status: 'DRAFT',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
      planName: 'Starter',
      planDescription: 'Regular users - most popular choice.',
      currency: 'KHR',
      features,
    });
  });

  it('a plan without them answers no description and no items', async () => {
    h.planApi.plans = [
      {
        id: 'plan_mech_free',
        name: 'Mechanic Free',
        price: 0,
        role: 'MECHANIC',
        tier: 'free',
      },
    ];
    await h
      .http()
      .post('/subscriptions')
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_mech_free' });

    const me = await h
      .http()
      .get('/subscriptions/me')
      .set(authHeaders(USERS.mechanicA));

    expect(me.body.data.planDescription).toBeUndefined();
    expect(me.body.data.currency).toBeUndefined();
    expect(me.body.data.features).toEqual({ items: {} });
  });
});
