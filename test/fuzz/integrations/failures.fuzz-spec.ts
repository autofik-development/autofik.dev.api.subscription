import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import fc from 'fast-check';
import { jsonArb, stringArb } from '../support/arbitraries';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import { knownBug } from '../support/knownBug';
import {
  collectViolations,
  expectEventContract,
  expectInvariants,
  snapshot,
} from '../support/invariants';

const LEAK =
  /TypeError|SyntaxError|injected fault|ECONN|\s+at\s+\S+\s+\(.*:\d+:\d+\)/;

describe('external dependency failures [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(FUZZ.seed, 0));

  const user = authHeaders(USERS.mechanicA);
  const create = (planId = 'plan_mech_pro') =>
    h.http().post('/subscriptions').set(user).send({ planId });
  const receipt = (id: string) =>
    h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', VALID_RECEIPT, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      });
  const approve = (id: string) =>
    h
      .http()
      .post(`/admin/subscriptions/${id}/approve`)
      .set(adminHeaders)
      .send({});
  const reject = (id: string) =>
    h
      .http()
      .post(`/admin/subscriptions/${id}/reject`)
      .set(adminHeaders)
      .send({ reason: 'INVALID_RECEIPT' });

  /* --------------------------------- Plan service --------------------------------- */

  describe('plan service (super admin)', () => {
    it.each([
      ['connection failure', { kind: 'throw' as const }, 503],
      [
        '400 from the plan service',
        { kind: 'status' as const, status: 400, body: { message: 'bad key' } },
        400,
      ],
      [
        '404 from the plan service',
        { kind: 'status' as const, status: 404, body: { message: 'nope' } },
        404,
      ],
      [
        '401 from the plan service',
        {
          kind: 'status' as const,
          status: 401,
          body: { message: 'unauthorized' },
        },
        503,
      ],
      [
        '429 from the plan service',
        { kind: 'status' as const, status: 429, body: {} },
        503,
      ],
      [
        '500 from the plan service',
        { kind: 'status' as const, status: 500, body: { message: 'boom' } },
        503,
      ],
      [
        '502 with HTML body',
        { kind: 'raw' as const, status: 502, text: '<html>Bad Gateway</html>' },
        503,
      ],
      [
        '200 with non-JSON body',
        { kind: 'raw' as const, status: 200, text: '<html>oops</html>' },
        200,
      ],
      [
        '200 with empty body',
        { kind: 'raw' as const, status: 200, text: '' },
        200,
      ],
    ])(
      '%s is mapped to a clean envelope (%i) and never creates state',
      async (_name, mode, expected) => {
        h.planApi.mode = mode;
        const list = await h.http().get('/plans');
        expect(list.status).toBe(expected);
        const created = await create();
        expect(created.status).toBeGreaterThanOrEqual(400);
        expect(created.status).toBeLessThan(600);
        expect(JSON.stringify(created.body)).not.toMatch(LEAK);
        expect(h.subs.docs.size).toBe(0);
        expect(h.transactions.docs.size).toBe(0);
      },
    );

    it('reads plans from the super admin with X-Service-Key from env, never a client header', async () => {
      const res = await h.http().get('/plans').set({
        'x-publishable-api-key': 'client-supplied',
        'X-Service-Key': 'client-supplied',
      });
      expect(res.status).toBe(200);
      expect(h.planApi.requests).toEqual([
        {
          url: 'http://plans.fuzz.invalid/api/admin/internal/plans',
          serviceKey: 'subscription-fuzz-plan-key',
        },
      ]);
    });

    it('a failing plan service is not cached: the next call after recovery succeeds', async () => {
      h.planApi.mode = { kind: 'throw' };
      expect((await h.http().get('/plans')).status).toBe(503);
      h.planApi.mode = { kind: 'ok' };
      expect((await h.http().get('/plans')).status).toBe(200);
    });

    it('plans are served from cache: a plan service outage after one good call does not break reads', async () => {
      expect((await h.http().get('/plans')).status).toBe(200);
      h.planApi.mode = { kind: 'throw' };
      expect((await h.http().get('/plans')).status).toBe(200);
      expect(h.planApi.calls).toBe(1);
    });

    it('plans whose string fields are hostile are normalised to valid enums and never 5xx', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            id: stringArb(30),
            key: stringArb(30),
            name: stringArb(30),
            tier: stringArb(12),
            role: stringArb(12),
            billing_cycle: stringArb(10),
            currency_code: stringArb(5),
          }),
          async (plan) => {
            h.reset(FUZZ.seed, 0);
            h.planApi.plans = [{ ...plan, price: 10 }];
            const res = await h.http().get('/plans');
            expect(res.status).toBe(200);
            for (const p of res.body.data) {
              expect([
                'Free',
                'Starter',
                'Standard',
                'Pro',
                'Active',
                'Unlimited',
                'Basic',
                'Premium',
              ]).toContain(p.tier);
              expect(['MONTHLY', 'YEARLY']).toContain(p.billingCycle);
              expect([undefined, 'GARAGE', 'MECHANIC', 'CUSTOM']).toContain(
                p.userRole,
              );
            }
          },
        ),
        fcParams({ numRuns: scaled(80) }),
      );
    });

    // KNOWN BUG B-18: the plan mapper trusts the *shape* of the plan service's response.
    // One malformed entry (null, a string, currency_code as a number) or a
    // top-level `null` body throws a TypeError, so the whole catalogue - and
    // every subscription flow that resolves a plan - answers 500 instead of 503.
    it('[B-18] a malformed plan catalogue is mapped to 503/skipped, never a 500', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(jsonArb, { maxLength: 4 }),
          async (entries) => {
            h.reset(FUZZ.seed, 0);
            h.planApi.plans = entries;
            const res = await h.http().get('/plans');
            expect(res.status).toBeLessThan(500);
          },
        ),
        fcParams({ numRuns: scaled(80) }),
      );
    });

    it('[B-18] pinned: a JSON `null` body must not be a 500', async () => {
      h.planApi.mode = { kind: 'raw', status: 200, text: 'null' };
      expect((await h.http().get('/plans')).status).toBeLessThan(500);
    });

    it('[B-18] pinned: currency_code of a non-string type must not be a 500', async () => {
      h.planApi.plans = [
        { id: 'p', role: 'MECHANIC', price: 1, currency_code: 5 },
      ];
      expect((await h.http().get('/plans')).status).toBeLessThan(500);
    });

    // KNOWN BUG B-19: price is mapped with Number(plan.price ?? 0) and never
    // validated, so a malformed plan price becomes NaN / negative / Infinity
    // and is persisted as the transaction amount the user is asked to pay.
    it.each([
      ['non-numeric string', 'abc'],
      ['negative', -50],
      ['huge exponent string', '1e999'],
      ['object', { amount: 5 }],
    ])(
      '[B-19] a plan price that is a %s never becomes a persisted transaction amount',
      async (_label, price) => {
        h.planApi.plans = [
          {
            id: 'bad',
            key: 'bad',
            role: 'MECHANIC',
            tier: 'pro',
            price,
            currency_code: 'usd',
          },
        ];
        await create('bad');
        expect(collectViolations(h, ['core'])).toEqual([]);
      },
    );
  });

  /* ------------------------------------- Redis ------------------------------------- */

  describe('Redis', () => {
    it('Redis down: every cached read fails cleanly (no stack leak) and nothing is half-written', async () => {
      const before = snapshot(h);
      h.faults.failAlways('redis.get');
      for (const res of [
        await create(),
        await h.http().get('/plans'),
        await h.http().get('/subscriptions/me').set(user),
      ]) {
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(res.body)).not.toMatch(LEAK);
        expect(res.body).toMatchObject({ status: 'error', data: null });
      }
      expect(snapshot(h)).toBe(before);
    });

    it('a corrupted (non-JSON) cache entry fails cleanly and does not change state', async () => {
      const id = (await create()).body.data.id as string;
      h.redis.store.set(`subscription:${id}`, '{corrupt');
      const before = snapshot(h);
      const res = await h
        .http()
        .patch(`/subscriptions/${id}/plan`)
        .set(user)
        .send({ planId: 'plan_mech_std' });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(res.body)).not.toMatch(LEAK);
      expect(snapshot(h)).toBe(before);
    });

    it('a cache entry of the wrong SHAPE (valid JSON) never lets another user in', async () => {
      const id = (await create()).body.data.id as string;
      for (const poisoned of [
        'null',
        '[]',
        '{}',
        '"x"',
        '5',
        '{"userId":"someone-else","status":"DRAFT"}',
      ]) {
        h.redis.store.set(`subscription:${id}`, poisoned);
        const res = await h
          .http()
          .patch(`/subscriptions/${id}/plan`)
          .set(authHeaders(USERS.mechanicB))
          .send({ planId: 'plan_mech_std' });
        expect(res.status).not.toBe(200);
      }
    });

    it('Redis timeouts on SET do not leave a half-applied plan change', async () => {
      const id = (await create()).body.data.id as string;
      h.faults.failAlways('redis.set');
      const res = await h
        .http()
        .patch(`/subscriptions/${id}/plan`)
        .set(user)
        .send({ planId: 'plan_mech_std' });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expectInvariants(h, 'redis.set outage', ['core']);
    });
  });

  /* ------------------------- single-fault injection (Mongo / Redis / Rabbit / S3) ------------------------- */

  const FAULT_POINTS = [
    'subscriptions.save',
    'subscriptions.find',
    'payments.save',
    'payments.find',
    'transactions.save',
    'transactions.find',
    'processed_billing_events.save',
    'redis.get',
    'redis.set',
    'redis.del',
    'rabbit.publish',
    's3.upload',
  ];

  type Mutation = 'create' | 'changePlan' | 'submit' | 'approve' | 'reject';
  const MUTATIONS: Mutation[] = [
    'create',
    'changePlan',
    'submit',
    'approve',
    'reject',
  ];

  async function prepareFor(m: Mutation): Promise<string | undefined> {
    if (m === 'create') return undefined;
    const id = (await create()).body.data.id as string;
    if (m === 'changePlan' || m === 'submit') return id;
    await receipt(id);
    return id;
  }
  const run = (m: Mutation, id?: string) => {
    switch (m) {
      case 'create':
        return create();
      case 'changePlan':
        return h
          .http()
          .patch(`/subscriptions/${id}/plan`)
          .set(user)
          .send({ planId: 'plan_mech_std' });
      case 'submit':
        return receipt(id as string);
      case 'approve':
        return approve(id as string);
      default:
        return reject(id as string);
    }
  };

  it('any single infrastructure fault during any mutation: clean error envelope, valid core state, valid events', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...MUTATIONS),
        fc.constantFrom(...FAULT_POINTS),
        fc.integer({ min: 1, max: 8 }),
        async (mutation, point, nth) => {
          h.reset(FUZZ.seed, 0);
          const id = await prepareFor(mutation);
          h.faults.reset();
          h.faults.failOnCall(point, nth);

          const res = await run(mutation, id);
          const context = { mutation, point, nth, status: res.status };

          expect(res.status).toBeLessThan(600);
          if (res.status >= 400) {
            expect(res.body).toMatchObject({ status: 'error', data: null });
            expect(JSON.stringify(res.body)).not.toMatch(LEAK);
          }
          // Not atomic by design (see B-20): only the structural invariants must survive.
          expect(collectViolations(h, ['core'], ['C9'])).toEqual([]);
          expectEventContract(h, context);
        },
      ),
      fcParams({ numRuns: Math.max(60, FUZZ.numRuns * 2) }),
    );
  });

  it('after any single fault, retrying the same operation converges (never wedges the subscription)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Mutation>('submit', 'approve', 'reject'),
        fc.constantFrom(...FAULT_POINTS),
        fc.integer({ min: 1, max: 8 }),
        async (mutation, point, nth) => {
          h.reset(FUZZ.seed, 0);
          const id = await prepareFor(mutation);
          h.faults.reset();
          h.faults.failOnCall(point, nth);
          await run(mutation, id);

          h.faults.reset();
          const retry = await run(mutation, id);
          // success, or "already done" - never another crash with healthy infra
          expect([200, 201, 400]).toContain(retry.status);
          expect(collectViolations(h, ['core'])).toEqual([]);
        },
      ),
      fcParams({ numRuns: Math.max(60, FUZZ.numRuns * 2) }),
    );
  });

  it('S3 upload failure: 5xx, no payment row, subscription still DRAFT and re-submittable', async () => {
    const id = (await create()).body.data.id as string;
    h.faults.failAlways('s3.upload');
    const res = await receipt(id);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(h.payments.docs.size).toBe(0);
    expect([...h.subs.docs.values()][0].status).toBe('DRAFT');
    h.faults.reset();
    expect((await receipt(id)).status).toBe(201);
    expectInvariants(h, 'after S3 recovery');
  });

  it('Mongo duplicate-key / write failure on create leaves no orphan rows that break invariants', async () => {
    // [fault point, calls it actually receives during create()]
    for (const [point, calls] of [
      ['subscriptions.save', [1, 2]],
      ['transactions.save', [1]],
    ] as const) {
      for (const nth of calls) {
        h.reset(FUZZ.seed, 0);
        h.faults.failOnCall(point, nth);
        const res = await create();
        expect(res.status).toBeGreaterThanOrEqual(500);
        expect(collectViolations(h, ['core'])).toEqual([]);
      }
    }
  });

  // FIXED (B-20, cache half): the cache is only a read-through copy, so a failed
  // invalidation after the commit is logged, not turned into a 500, and the
  // atomic status transition stops the stale PENDING copy enabling a re-approval.
  it.each(['approve', 'reject', 'submit'] as const)(
    '[B-20] a failing cache invalidation does not turn a committed %s into an error',
    async (op) => {
      const id = await prepareFor(op);
      h.faults.reset();
      h.faults.failAlways('redis.del');
      const res = await run(op, id);
      expect(res.status).toBe(201);
      expectInvariants(h, { op }, ['core']);
    },
  );

  // FIXED (B-20, publish half): a decision that is claimed but cannot be
  // completed (here: the broker is down) is rolled back, so the 500 the admin
  // sees is true - nothing stays committed, no event is lost, and a retry after
  // recovery succeeds with exactly one event. (A transactional outbox would
  // additionally survive a crash between the commit and the publish; see the
  // README for that residual window.)
  it.each([
    ['approve', 'subscription.approved'],
    ['reject', 'subscription.expired'],
  ] as const)(
    '[B-20] a broker outage during %s rolls the decision back and a retry succeeds',
    async (op, eventType) => {
      const id = await prepareFor(op);
      h.faults.reset();
      h.faults.failAlways('rabbit.publish');

      const failed = await run(op, id);
      expect(failed.status).toBeGreaterThanOrEqual(500);

      // everything is back to "awaiting a decision"
      const sub = [...h.subs.docs.values()][0];
      const payment = [...h.payments.docs.values()][0];
      const tx = [...h.transactions.docs.values()][0];
      expect([sub.status, sub.state]).toEqual([
        'PENDING',
        'PAYMENT_PENDING_APPROVAL',
      ]);
      expect(payment.status).toBe('PENDING');
      expect(tx.status).toBe('PENDING');
      expect(h.rabbit.ofType(eventType)).toHaveLength(0);
      expect(h.oneSignal.notifications).toHaveLength(0);

      // broker recovers -> the very same request now succeeds, exactly once
      h.faults.reset();
      expect((await run(op, id)).status).toBe(201);
      expect(h.rabbit.ofType(eventType)).toHaveLength(1);
      expectInvariants(h, { op }, undefined, ['H4']);
    },
  );

  // The stale-cache half of B-20, as a user-visible symptom.
  it('[B-20] after a failed cache invalidation a second approval is NOT possible', async () => {
    const id = await prepareFor('approve');
    h.faults.reset(); // call counters include the setup calls above
    h.faults.failOnCall('redis.del', 1);
    await approve(id as string);
    h.faults.reset();
    const again = await approve(id as string);
    expect(again.status).toBe(400);
    expect(h.rabbit.ofType('subscription.approved').length).toBeLessThanOrEqual(
      1,
    );
  });
});
