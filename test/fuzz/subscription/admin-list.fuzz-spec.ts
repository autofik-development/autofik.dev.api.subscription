import { successResponse } from '../../../src/utils/response.util';
import { Logger } from '@nestjs/common';
import fc from 'fast-check';
import { ObjectId } from 'mongodb';
import { PaymentRepository } from '../../../src/repository/payment.repository';
import { SubscriptionRepository } from '../../../src/repository/subscription.repository';
import { PlanService } from '../../../src/service/plan.service';
import { idArb } from '../support/arbitraries';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  DEFAULT_PLANS,
  USERS,
  VALID_RECEIPT,
  adminHeaders,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';

type Row = Record<string, unknown> & { id: string };

/** The envelope's `data` (supertest types every response body as `any`). */
const dataOf = <T>(res: { body: unknown }) => (res.body as { data: T }).data;
const rowsOf = (res: { body: unknown }) => dataOf<Row[]>(res);

/**
 * GET /admin/subscriptions rows carry their catalogue plan and latest payment,
 * so the admin console can review payments from the list alone. The change
 * must stay additive: the customer billing gateway relays this JSON raw, so
 * each row minus `plan`/`payment` must be exactly what the route returned
 * before (the repository's mapping), and a missing plan or payment is an
 * absent key, never null.
 */
describe('admin subscription list: plan + latest payment [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(FUZZ.seed, 0));

  // One open subscription per user, so every row the list shows belongs to
  // its own mechanic; submit pays as that row's owner.
  let ownerSeq = 0;
  const owners = new Map<string, Record<string, string>>();
  const create = async (planId = 'plan_mech_pro') => {
    ownerSeq += 1;
    const owner = authHeaders({
      uuid: `00000000-0000-4000-8000-${String(ownerSeq).padStart(12, '0')}`,
      role: 'MECHANIC',
    });
    const { id } = dataOf<{ id: string }>(
      await h.http().post('/subscriptions').set(owner).send({ planId }),
    );
    owners.set(id, owner);
    return id;
  };
  const submit = (id: string) =>
    h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(owners.get(id) ?? authHeaders(USERS.mechanicA))
      .attach('receipt', VALID_RECEIPT, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      });
  const list = (query = '') =>
    h.http().get(`/admin/subscriptions${query}`).set(adminHeaders);
  const detail = (id: string) =>
    h.http().get(`/admin/subscriptions/${id}`).set(adminHeaders);

  /** Creation caches the catalogue; drop it so the next read hits the stub. */
  const dropCachedCatalogue = () => h.redis.reset();

  /** Each row minus plan/payment is exactly the row the route returned before. */
  async function expectAdditive(rows: Row[], status?: 'PENDING' | 'DRAFT') {
    const before: unknown = JSON.parse(
      JSON.stringify(
        await h.app
          .get(SubscriptionRepository)
          .findSubscriptionsByStatus(status),
      ),
    );
    expect(
      rows.map(({ plan: _plan, payment: _payment, ...row }) => row),
    ).toEqual(successResponse(before, '', '').data);
  }

  /** One list request, with its catalogue reads, payment queries and warnings. */
  async function observeList(query = '') {
    const getPlans = jest.spyOn(h.app.get(PlanService), 'getPlans');
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const paymentQueriesBefore = h.faults.callCount('payments.find');
    try {
      const res = await list(query);
      return {
        res,
        catalogueReads: [...getPlans.mock.calls],
        paymentQueries:
          h.faults.callCount('payments.find') - paymentQueriesBefore,
        warnings: warn.mock.calls.map(([message]) => String(message)),
      };
    } finally {
      getPlans.mockRestore();
      warn.mockRestore();
    }
  }

  it('attaches each row its catalogue plan and latest payment, exactly as the detail route reports them, with one lookup of each for the whole list', async () => {
    const pending = await create('plan_mech_pro');
    await submit(pending);
    const draft = await create('plan_mech_std');
    const active = await create('plan_mech_free');
    await submit(active);
    await h
      .http()
      .post(`/admin/subscriptions/${active}/approve`)
      .set(adminHeaders)
      .send({});
    const rejected = await create('plan_mech_pro');
    await submit(rejected);
    await h
      .http()
      .post(`/admin/subscriptions/${rejected}/reject`)
      .set(adminHeaders)
      .send({ reason: 'AMOUNT_MISMATCH' });

    const { res, catalogueReads, paymentQueries } = await observeList();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'success',
      code: 'ADMIN_SUBSCRIPTION_LIST_SUCCESS',
    });
    expect(catalogueReads).toEqual([[undefined]]);
    expect(paymentQueries).toBe(1);

    const rows = rowsOf(res);
    expect(rows.map((row) => [row.id, row.status])).toEqual([
      [rejected, 'REJECTED'],
      [active, 'ACTIVE'],
      [draft, 'DRAFT'],
      [pending, 'PENDING'],
    ]);
    expect(rows.map((row) => (row.plan as { id: string }).id)).toEqual([
      'plan_mech_pro',
      'plan_mech_free',
      'plan_mech_std',
      'plan_mech_pro',
    ]);
    expect(
      rows.map(
        (row) => (row.payment as { status: string } | undefined)?.status,
      ),
    ).toEqual(['FAILED', 'SUCCESS', undefined, 'PENDING']);
    expect(rows[2]).not.toHaveProperty('payment');

    for (const row of rows) {
      const { plan, payment, ...subscription } = row;
      const shown = await detail(row.id);
      expect(shown.status).toBe(200);
      expect({ subscription, plan, payment }).toEqual(dataOf(shown));
    }
    await expectAdditive(rows);
  });

  it('picks the payment with the newest createdAt, whatever order the payments were stored in', async () => {
    const base = Date.UTC(2026, 10, 12);
    await fc.assert(
      fc.asyncProperty(
        // per subscription: the createdAt (in minutes) of each payment, in storage order
        fc.array(
          fc.uniqueArray(fc.integer({ min: 0, max: 600 }), { maxLength: 3 }),
          { minLength: 1, maxLength: 4 },
        ),
        async (paymentMinutes) => {
          h.reset(FUZZ.seed, 0);
          const ids: string[] = [];
          for (let i = 0; i < paymentMinutes.length; i += 1) {
            ids.push(await create());
          }
          for (const [i, minutes] of paymentMinutes.entries()) {
            for (const minute of minutes) {
              await h.payments.save({
                subscriptionId: new ObjectId(ids[i]),
                userId: USERS.mechanicA.uuid,
                amount: 99,
                currency: 'USD',
                transactionHash: `tx-${i}-${minute}`,
                receiptUrl: `https://s3.fuzz.invalid/payment-receipts/${i}-${minute}.pdf`,
                status: 'PENDING',
                billingState: 'PENDING_APPROVAL',
                createdAt: new Date(base + minute * 60_000),
                createdAtMs: base + minute * 60_000,
              });
            }
          }

          const rows = rowsOf(await list());
          expect(rows).toHaveLength(ids.length);
          for (const row of rows) {
            const i = ids.indexOf(row.id);
            if (paymentMinutes[i].length === 0) {
              expect(row).not.toHaveProperty('payment');
            } else {
              const newest = Math.max(...paymentMinutes[i]);
              expect(row.payment).toMatchObject({
                subscriptionId: row.id,
                transactionHash: `tx-${i}-${newest}`,
              });
            }
            expect(row.payment).toEqual(
              dataOf<{ payment?: unknown }>(await detail(row.id)).payment,
            );
          }
          await expectAdditive(rows);
        },
      ),
      fcParams({ numRuns: scaled(30) }),
    );
  });

  it.each<[string, () => void]>([
    [
      'plan service unreachable',
      () => {
        h.planApi.mode = { kind: 'throw' };
      },
    ],
    [
      'plan service 500',
      () => {
        h.planApi.mode = { kind: 'status', status: 500, body: {} };
      },
    ],
    [
      'plan service 404',
      () => {
        h.planApi.mode = { kind: 'status', status: 404, body: {} };
      },
    ],
    ['Redis down', () => h.faults.failAlways('redis.get')],
  ])(
    'a plan catalogue failure (%s) still lists every row and its payment, without plans, and logs a warning',
    async (_name, breakCatalogue) => {
      const pending = await create('plan_mech_pro');
      await submit(pending);
      const draft = await create('plan_mech_std');
      dropCachedCatalogue();
      breakCatalogue();

      const { res, warnings } = await observeList();
      expect(warnings).toContainEqual(
        expect.stringContaining('plan catalogue is unavailable'),
      );

      expect(res.status).toBe(200);
      const rows = rowsOf(res);
      expect(rows.map((row) => row.id)).toEqual([draft, pending]);
      for (const row of rows) {
        expect(row).not.toHaveProperty('plan');
      }
      expect(rows[0]).not.toHaveProperty('payment');
      expect(rows[1].payment).toMatchObject({
        subscriptionId: pending,
        status: 'PENDING',
      });
      await expectAdditive(rows);

      // Nothing about the failure sticks: once the catalogue is back, so are the plans.
      h.faults.reset();
      h.planApi.mode = { kind: 'ok' };
      expect(rowsOf(await list()).map((row) => 'plan' in row)).toEqual([
        true,
        true,
      ]);
    },
  );

  it('a plan the catalogue no longer lists is left off its own row only', async () => {
    const kept = await create('plan_mech_pro');
    const dropped = await create('plan_mech_std');
    h.planApi.plans = DEFAULT_PLANS.filter(
      (plan) => plan.id !== 'plan_mech_std',
    );
    dropCachedCatalogue();

    const rows = rowsOf(await list());
    expect(rows.find((row) => row.id === dropped)).not.toHaveProperty('plan');
    expect(rows.find((row) => row.id === kept)?.plan).toMatchObject({
      id: 'plan_mech_pro',
    });
    await expectAdditive(rows);
  });

  it("resolves each row's plan as getPlan does: the first catalogue plan whose id, key or slug matches", async () => {
    // A small pool so that ids, keys and slugs collide across plans.
    const POOL = ['a', 'b', 'c'];
    const value = fc.constantFrom(...POOL);
    const catalogueArb = fc.array(
      fc.record({
        id: fc.constantFrom(...POOL, 'z'),
        key: fc.option(value, { nil: undefined }),
        slug: fc.option(value, { nil: undefined }),
      }),
      { maxLength: 4 },
    );

    await fc.assert(
      fc.asyncProperty(catalogueArb, async (catalogue) => {
        h.reset(FUZZ.seed, 0);
        const plan = { role: 'MECHANIC', tier: 'pro', currency_code: 'usd' };
        // Subscribe while a, b and c are plain plan ids...
        h.planApi.plans = POOL.map((id) => ({ ...plan, id, price: 1 }));
        for (const planId of POOL) {
          await create(planId);
        }
        // ...then change the catalogue under them; distinct names and prices
        // make a wrongly chosen plan visible.
        h.planApi.plans = catalogue.map((entry, i) => ({
          ...plan,
          ...entry,
          name: `plan ${i}`,
          price: i,
        }));
        dropCachedCatalogue();

        const rows = rowsOf(await list());
        expect(rows).toHaveLength(POOL.length);
        for (const row of rows) {
          const shown = await detail(row.id);
          if (shown.status === 200) {
            expect(row.plan).toEqual(dataOf<{ plan: unknown }>(shown).plan);
          } else {
            expect(shown.status).toBe(404);
            expect(row).not.toHaveProperty('plan');
          }
        }
      }),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('?status= still filters exactly, and a page with no rows looks up neither plans nor payments', async () => {
    const pending = await create('plan_mech_pro');
    await submit(pending);
    const draft = await create('plan_mech_std');

    const pendingRows = rowsOf(await list('?status=PENDING'));
    expect(pendingRows.map((row) => row.id)).toEqual([pending]);
    expect(pendingRows[0]).toMatchObject({
      status: 'PENDING',
      plan: { id: 'plan_mech_pro' },
      payment: { subscriptionId: pending },
    });
    await expectAdditive(pendingRows, 'PENDING');

    const draftRows = rowsOf(await list('?status=DRAFT'));
    expect(draftRows.map((row) => row.id)).toEqual([draft]);
    expect(draftRows[0]).toMatchObject({ plan: { id: 'plan_mech_std' } });
    expect(draftRows[0]).not.toHaveProperty('payment');
    await expectAdditive(draftRows, 'DRAFT');

    const { res, catalogueReads, paymentQueries } =
      await observeList('?status=ACTIVE');
    expect([res.status, dataOf(res)]).toEqual([200, []]);
    expect(catalogueReads).toEqual([]);
    expect(paymentQueries).toBe(0);
  });

  it('the batched payment lookup skips ids that are not ObjectIds, queries only ObjectIds, and not at all when none is left', async () => {
    const pending = await create();
    await submit(pending);
    const repository = h.app.get(PaymentRepository);
    const find = jest.spyOn(h.payments, 'find');
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(idArb, { maxLength: 4 }),
          fc.boolean(),
          async (ids, withPending) => {
            find.mockClear();
            const asked = withPending ? [...ids, pending] : ids;
            const valid = asked.filter((id) => ObjectId.isValid(id));

            const latest =
              await repository.findLatestPaymentsForSubscriptions(asked);

            expect([...latest.keys()]).toEqual(withPending ? [pending] : []);
            if (valid.length === 0) {
              expect(find).not.toHaveBeenCalled();
              return;
            }
            expect(find).toHaveBeenCalledTimes(1);
            const { where } = find.mock.calls[0][0] as {
              where: { subscriptionId: { $in: unknown[] } };
            };
            expect(Object.keys(where.subscriptionId)).toEqual(['$in']);
            for (const id of where.subscriptionId.$in) {
              expect(id).toBeInstanceOf(ObjectId);
            }
            expect(where.subscriptionId.$in.map(String)).toEqual(
              valid.map((id) => id.toLowerCase()),
            );
          },
        ),
        fcParams({ numRuns: scaled(60) }),
      );
    } finally {
      find.mockRestore();
    }
  });
});
