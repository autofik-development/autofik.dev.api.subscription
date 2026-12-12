import { SubscriptionRepository } from '../../../src/repository/subscription.repository';
import fc from 'fast-check';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  BILLING_QUEUE,
  USERS,
  VALID_RECEIPT,
  adminHeaders,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import { collectViolations, snapshot } from '../support/invariants';

/**
 * billing.tokens_consumed: Billing cut one token (SOS job, later booking) and
 * sends the absolute balance after the cut. Subscription copies it, keeps only
 * the newest value whatever order RabbitMQ delivers in, and never changes the
 * subscription's status or state.
 */
describe('billing.tokens_consumed consumer [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(FUZZ.seed, 0));

  const user = authHeaders(USERS.mechanicA);
  const BILLING_1 = 'b1'.repeat(12);
  const BILLING_2 = 'b2'.repeat(12);
  let seq = 0;

  async function make(
    target: 'PENDING' | 'ACTIVE' | 'EXPIRED' = 'ACTIVE',
  ): Promise<string> {
    const created = await h
      .http()
      .post('/subscriptions')
      .set(user)
      .send({ planId: 'plan_mech_pro' });
    const id = created.body.data.id as string;
    await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', VALID_RECEIPT, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      });
    if (target === 'PENDING') return id;
    await h
      .http()
      .post(`/admin/subscriptions/${id}/approve`)
      .set(adminHeaders)
      .send({});
    if (target === 'EXPIRED') {
      await deliver({
        eventType: 'subscription.expired',
        eventId: `evt-${(seq += 1)}`,
        subscriptionId: id,
        userId: USERS.mechanicA.uuid,
        state: 'EXPIRED',
        expiredAt: '2026-06-01T00:00:00.000Z',
      });
    }
    return id;
  }

  const cut = (
    subscriptionId: string,
    tokenBalance: unknown,
    consumedAt: string,
    extra: Record<string, unknown> = {},
  ) => ({
    eventType: 'billing.tokens_consumed',
    eventId: `evt-${(seq += 1)}`,
    userId: USERS.mechanicA.uuid,
    subscriptionId,
    billingId: BILLING_1,
    requestId: `sos-job-${seq}`,
    consumed: 1,
    tokenBalance,
    consumedAt,
    ...extra,
  });
  const renewed = (
    subscriptionId: string,
    tokenBalance: number,
    approvedAt: string,
  ) => ({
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
    startAt: approvedAt,
    expAt: '2028-01-01T00:00:00.000Z',
    approvedBy: 'billing',
    approvedAt,
    tokenBalance,
  });

  const deliver = (payload: unknown) =>
    h.rabbit.deliver(BILLING_QUEUE, payload);
  const docOf = (id: string) =>
    [...h.subs.docs.values()].find((d) => String(d.id) === id);
  it('keeps BSON dates on older subscriptions, payments and transactions', async () => {
    const id = await make('PENDING');
    for (const repo of [h.subs, h.payments, h.transactions]) {
      for (const row of repo.docs.values()) {
        for (const key of Object.keys(row).filter(k => k.endsWith('AtMs'))) {
          row[key.slice(0, -2)] = new Date(row[key] as number);
          delete row[key];
        }
      }
    }
    const created = docOf(id)?.createdAt;
    await h.http().post('/admin/subscriptions/' + id + '/approve')
      .set(adminHeaders).send({}).expect(201);
    expect(docOf(id)?.approvedAt).toBeInstanceOf(Date);
    expect([...h.payments.docs.values()][0].paidAt).toBeInstanceOf(Date);
    expect([...h.transactions.docs.values()][0].paidAt).toBeInstanceOf(Date);
    await deliver(cut(id, 20, '2026-12-12T07:00:00.123Z'));
    await deliver(cut(id, 40, '2026-12-12T07:00:00.122Z', { billingId: BILLING_2 }));
    expect(docOf(id)).toMatchObject({
      createdAt: created, updatedAt: expect.any(Date), tokenBalance: 20,
      tokenBalanceAt: new Date('2026-12-12T07:00:00.123Z'),
    });
    expect(docOf(id)).not.toHaveProperty('updatedAtMs');
  });

  it('orders new subscriptions before BSON rows and sorts older rows by date', async () => {
    const id = await make('PENDING');
    const fresh = docOf(id)!;
    expect(typeof fresh.createdAt).toBe('string');
    const repository = h.app.get(SubscriptionRepository);
    for (const year of [2021, 2020]) {
      const old = { ...fresh, createdAt: new Date(year + '-01-01T00:00:00Z') } as Record<string, unknown>;
      delete old.id;
      delete old.createdAtMs;
      await h.subs.save(old);
    }
    const rows = await repository.findSubscriptionsByStatus();
    expect(rows[0].id).toBe(id);
    expect(rows.slice(1).map(row => row.createdAt.slice(0, 4))).toEqual(['2021', '2020']);
  });

  const processed = (eventId: string) =>
    [...h.processedEvents.docs.values()].filter((d) => d.eventId === eventId);
  const at = (minute: number) =>
    new Date(Date.UTC(2026, 10, 4, 9, minute)).toISOString();

  /* --------------------------------- applying --------------------------------- */

  it('sets tokenBalance to the value in the event, keeping status and state', async () => {
    const id = await make();
    const before = docOf(id);

    expect(await deliver(cut(id, 11, at(1)))).toBe('acked');

    expect(docOf(id)).toMatchObject({
      tokenBalance: 11,
      status: before?.status,
      state: before?.state,
    });
    expect(collectViolations(h, ['core'])).toEqual([]);
  });

  it('sets the value, never subtracts `consumed`', async () => {
    const id = await make();

    await deliver(cut(id, 40, at(1), { consumed: 25 }));

    expect(docOf(id)?.tokenBalance).toBe(40);
  });

  it('GET /subscriptions/me and the cached detail show the new balance', async () => {
    const id = await make();
    // Read once so the detail is cached in Redis.
    await h.http().get(`/admin/subscriptions/${id}`).set(adminHeaders);

    await deliver(cut(id, 7, at(1)));

    const me = await h.http().get('/subscriptions/me').set(user);
    const detail = await h
      .http()
      .get(`/admin/subscriptions/${id}`)
      .set(adminHeaders);
    expect(me.body.data.tokenBalance).toBe(7);
    expect(detail.body.data.subscription.tokenBalance).toBe(7);
  });

  it.each(['PENDING', 'EXPIRED'] as const)(
    'a %s subscription gets the balance but keeps its status',
    async (target) => {
      const id = await make(target);

      await deliver(cut(id, 3, at(1)));

      expect(docOf(id)).toMatchObject({ tokenBalance: 3, status: target });
    },
  );

  /* -------------------------------- idempotency -------------------------------- */

  it('the same eventId delivered again is applied once', async () => {
    const id = await make();
    const event = cut(id, 11, at(1));

    await deliver(event);
    // Billing's real balance moved on, then the first event is redelivered.
    await deliver(cut(id, 10, at(2)));
    expect(await deliver(event)).toBe('acked');

    expect(docOf(id)?.tokenBalance).toBe(10);
    expect(processed(event.eventId)).toHaveLength(1);
  });

  /* ------------------------------ out of order ------------------------------ */

  it('an older cut arriving after a newer one does not overwrite it', async () => {
    const id = await make();

    await deliver(cut(id, 1, at(2)));
    await deliver(cut(id, 2, at(1)));

    expect(docOf(id)?.tokenBalance).toBe(1);
  });

  it('same billing: the lower balance wins even when its clock says older (two billing instances)', async () => {
    const id = await make();

    await deliver(cut(id, 2, at(2)));
    await deliver(cut(id, 1, at(1)));

    expect(docOf(id)?.tokenBalance).toBe(1);
  });

  it('a renewal starts a new period: late cuts of the old billing are ignored, new cuts apply', async () => {
    const id = await make();

    await deliver(cut(id, 5, at(1), { billingId: BILLING_1 }));
    await deliver(renewed(id, 100, at(10)));
    expect(docOf(id)?.tokenBalance).toBe(100);

    await deliver(cut(id, 4, at(5), { billingId: BILLING_1 }));
    expect(docOf(id)?.tokenBalance).toBe(100);

    await deliver(cut(id, 99, at(11), { billingId: BILLING_2 }));
    expect(docOf(id)?.tokenBalance).toBe(99);
  });

  it('a renewal arriving after a newer cut keeps the cut balance but still renews', async () => {
    const id = await make();

    await deliver(cut(id, 99, at(11), { billingId: BILLING_2 }));
    await deliver(renewed(id, 100, at(10)));

    expect(docOf(id)).toMatchObject({
      tokenBalance: 99,
      status: 'ACTIVE',
      state: 'APPROVED',
    });
    expect(docOf(id)?.expAt).toBe('2028-01-01 07:00:00');
  });

  it('cuts of one billing delivered in any order and concurrently end at the lowest balance', async () => {
    await fc.assert(
      fc.asyncProperty(
        // A delivery order: a permutation of the cuts 0 .. count-1.
        fc
          .integer({ min: 2, max: 8 })
          .chain((count) =>
            fc.shuffledSubarray([...Array(count).keys()], { minLength: count }),
          ),
        fc.integer({ min: 0, max: 100_000 }),
        async (order, seed) => {
          h.reset(seed, 4);
          const id = await make();
          const count = order.length;
          // Cut i leaves count-1-i tokens, one minute after cut i-1.
          const events = order.map((i) => cut(id, count - 1 - i, at(i + 1)));

          await Promise.all(events.map((event) => deliver(event)));

          expect(docOf(id)?.tokenBalance).toBe(0);
          expect(docOf(id)?.status).toBe('ACTIVE');
        },
      ),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('a cut racing an expiry: the subscription expires and keeps the cut balance', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 100_000 }), async (seed) => {
        h.reset(seed, 4);
        const id = await make();

        await Promise.all([
          deliver(cut(id, 11, at(1))),
          deliver({
            eventType: 'subscription.expired',
            eventId: `evt-${(seq += 1)}`,
            subscriptionId: id,
            userId: USERS.mechanicA.uuid,
            state: 'EXPIRED',
            expiredAt: at(2),
          }),
        ]);

        expect(docOf(id)).toMatchObject({
          tokenBalance: 11,
          status: 'EXPIRED',
          state: 'EXPIRED',
        });
      }),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  /* ------------------------------- rejecting ------------------------------- */

  it('an unknown subscriptionId is acked, changes nothing and releases the claim', async () => {
    await make();
    const before = snapshot(h);
    const event = cut('f'.repeat(24), 5, at(1));

    expect(await deliver(event)).toBe('acked');

    expect(snapshot(h)).toBe(before);
    expect(processed(event.eventId)).toHaveLength(0);
  });

  it.each([
    ['missing tokenBalance', { tokenBalance: undefined }],
    ['negative tokenBalance', { tokenBalance: -1 }],
    ['string tokenBalance', { tokenBalance: '11' }],
    ['operator tokenBalance', { tokenBalance: { $inc: -1 } }],
    ['infinite tokenBalance', { tokenBalance: Infinity }],
    ['bad subscriptionId', { subscriptionId: 'sub-1' }],
    ['operator subscriptionId', { subscriptionId: { $ne: null } }],
    ['missing billingId', { billingId: undefined }],
    ['bad billingId', { billingId: 'billing-1' }],
    ['missing consumedAt', { consumedAt: undefined }],
    ['bad consumedAt', { consumedAt: 'yesterday' }],
    ['missing eventId', { eventId: undefined }],
  ])(
    'rejects %s: nacked, nothing changed, not recorded',
    async (_label, patch) => {
      const id = await make();
      const event = { ...cut(id, 11, at(1)), ...patch };
      const before = snapshot(h);

      expect(await deliver(event)).toBe('nacked');

      expect(snapshot(h)).toBe(before);
      expect(collectViolations(h, ['core'])).toEqual([]);
    },
  );

  it('arbitrary field values never corrupt the subscription', async () => {
    const id = await make();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          'tokenBalance',
          'consumedAt',
          'billingId',
          'subscriptionId',
          'consumed',
          'requestId',
        ),
        fc.anything(),
        async (field, value) => {
          const outcome = await deliver({
            ...cut(id, 11, at(1)),
            [field]: value,
          });
          expect(['acked', 'nacked']).toContain(outcome);
          expect(collectViolations(h, ['core'])).toEqual([]);
          expect(docOf(id)?.status).toBe('ACTIVE');
        },
      ),
      fcParams({ numRuns: scaled(100) }),
    );
  });
});
