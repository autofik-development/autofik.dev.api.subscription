import { parseTimestamp } from '../../../src/utils/response.util';
import { adminHeaders } from '../support/harness';
import { MiddlewareConsumer } from '@nestjs/common';
import fc from 'fast-check';
import { ObjectId } from 'mongodb';
import { AppModule } from '../../../src/app.module';
import { PaymentController } from '../../../src/controller/payment.controller';
import {
  AdminSubscriptionController,
  SubscriptionController,
} from '../../../src/controller/subscription.controller';
import { AdminTokenMiddleware } from '../../../src/middleware/admin-token.middleware';
import { AuthMiddleware } from '../../../src/middleware/auth.middleware';
import { TransactionController } from '../../../src/controller/transaction.controller';
import { idArb, stringArb } from '../support/arbitraries';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  BILLING_QUEUE,
  CONTROLLERS,
  PROVIDER_CLASSES,
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import { collectViolations } from '../support/invariants';

/** Exactly `{ $in: ObjectId[] }`: a server-built id list, never caller input. */
const isObjectIdIn = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const ids = (value as { $in?: unknown }).$in;
  return (
    Object.keys(value).length === 1 &&
    Array.isArray(ids) &&
    ids.every((id) => id instanceof ObjectId)
  );
};

describe('wiring parity: the fuzz harness mirrors the real AppModule [integration fuzz]', () => {
  it('registers the same controllers', () => {
    const real = Reflect.getMetadata('controllers', AppModule) as unknown[];
    expect(new Set(real)).toEqual(new Set(CONTROLLERS));
  });

  it('provides every service/consumer/SDK class the harness runs', () => {
    const real = Reflect.getMetadata('providers', AppModule) as unknown[];
    for (const cls of PROVIDER_CLASSES) {
      expect(real).toContain(cls);
    }
  });

  it('applies AuthMiddleware to the user/payment/transaction controllers and AdminTokenMiddleware to the admin one', () => {
    const forRoutes = jest.fn();
    const apply = jest.fn().mockReturnValue({ forRoutes });
    new AppModule().configure({ apply } as unknown as MiddlewareConsumer);
    expect(apply).toHaveBeenCalledWith(AuthMiddleware);
    expect(apply).toHaveBeenCalledWith(AdminTokenMiddleware);
    expect(forRoutes).toHaveBeenCalledWith(
      SubscriptionController,
      PaymentController,
      TransactionController,
    );
    expect(forRoutes).toHaveBeenCalledWith(AdminSubscriptionController);
  });
});

describe('Mongo query semantics under hostile input [integration fuzz]', () => {
  let h: Harness;
  const whereLog: Array<{ repo: string; where: Record<string, unknown> }> = [];

  beforeAll(async () => {
    h = await createHarness();
    for (const [name, repo] of Object.entries({
      subs: h.subs,
      payments: h.payments,
      transactions: h.transactions,
      processed: h.processedEvents,
    })) {
      const findOneBy = repo.findOneBy.bind(repo);
      const find = repo.find.bind(repo);
      repo.findOneBy = (where) => {
        whereLog.push({ repo: name, where });
        return findOneBy(where);
      };
      repo.find = (options) => {
        whereLog.push({ repo: name, where: options.where ?? {} });
        return find(options);
      };
    }
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => {
    h.reset(FUZZ.seed, 0);
    whereLog.length = 0;
  });

  const user = authHeaders(USERS.mechanicA);

  /** A condition is inert iff it is a scalar / ObjectId / Date - never a plain operator object. */
  function operatorConditions(): string[] {
    const bad: string[] = [];
    for (const { repo, where } of whereLog) {
      for (const [field, value] of Object.entries(where)) {
        const inert =
          value === undefined ||
          value === null ||
          typeof value !== 'object' ||
          value instanceof ObjectId ||
          value instanceof Date;
        // the only legitimate operator queries: the timeout checker's deadline
        // filter, and the admin list's latest-payment lookup, whose $in holds
        // only ObjectIds built from the listed subscriptions' own ids
        const allowed =
          repo === 'payments' &&
          (field === 'approvalDeadline' ||
            (field === 'subscriptionId' && isObjectIdIn(value)));
        if (!inert && !allowed) {
          bad.push(`${repo}.${field}=${JSON.stringify(value)}`);
        }
        if (field === '_id' && !(value instanceof ObjectId)) {
          bad.push(`${repo}._id is not an ObjectId: ${JSON.stringify(value)}`);
        }
      }
    }
    return bad;
  }

  it('hostile STRING ids, query values and bodies never reach Mongo as operators', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, stringArb(), async (id, text) => {
        whereLog.length = 0;
        h.reset(FUZZ.seed, 0);
        const created = await h
          .http()
          .post('/subscriptions')
          .set(user)
          .send({ planId: 'plan_mech_pro' });
        const enc = encodeURIComponent(id);
        await Promise.all([
          h.http().get(`/admin/subscriptions/${enc}`).set(adminHeaders),
          h
            .http()
            .get(`/admin/subscriptions?status=${encodeURIComponent(text)}`)
            .set(adminHeaders),
          h.http().get(`/transactions/${enc}`),
          h.http().get(`/subscriptions/payments/${enc}`).set(user),
          h
            .http()
            .patch(`/subscriptions/${enc}/plan`)
            .set(user)
            .send({ planId: text }),
          h
            .http()
            .post(`/subscriptions/${enc}/payment`)
            .set(user)
            .field('receiptKey', text),
          h
            .http()
            .post(`/admin/subscriptions/${enc}/approve`)
            .set(adminHeaders)
            .send({ adminId: text }),
          h
            .http()
            .post(`/admin/subscriptions/${enc}/reject`)
            .set(adminHeaders)
            .send({ reason: 'INVALID_RECEIPT', adminId: text }),
          h.http().get('/subscriptions/me').set(user),
          h.rabbit.deliver(BILLING_QUEUE, {
            eventType: 'subscription.expired',
            eventId: text,
            subscriptionId: id,
            userId: text,
          }),
        ]);
        expect(created.status).toBe(201);
        expect(operatorConditions()).toEqual([]);
        expect(collectViolations(h, ['core'])).toEqual([]);
      }),
      fcParams({ numRuns: Math.max(30, FUZZ.numRuns) }),
    );
  });

  it('Mongo-operator-looking STRINGS are stored and matched literally', async () => {
    for (const planId of ['$ne', '$gt', '{"$ne":null}', '$where', '$regex']) {
      h.planApi.plans = [
        {
          id: planId,
          key: planId,
          role: 'MECHANIC',
          tier: 'pro',
          price: 5,
          currency_code: 'usd',
        },
      ];
      h.redis.reset();
      const res = await h
        .http()
        .post('/subscriptions')
        .set(user)
        .send({ planId });
      expect([res.status, res.body?.data?.planId]).toEqual([201, planId]);
    }
    const all = await h
      .http()
      .get('/admin/subscriptions?status=%24ne')
      .set(adminHeaders);
    expect(all.status).toBe(200);
    expect(all.body.data).toEqual([]); // "$ne" is a status string, not an operator
  });

  it("GET /subscriptions/me returns only the caller's newest subscription however many others exist", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('A', 'B'), { minLength: 1, maxLength: 8 }),
        async (owners) => {
          h.reset(FUZZ.seed, 0);
          const created: Record<string, string[]> = { A: [], B: [] };
          for (const o of owners) {
            const who = o === 'A' ? USERS.mechanicA : USERS.mechanicB;
            const r = await h
              .http()
              .post('/subscriptions')
              .set(authHeaders(who))
              .send({ planId: 'plan_mech_pro' });
            created[o].push(r.body.data.id);
          }
          for (const o of ['A', 'B'] as const) {
            const who = o === 'A' ? USERS.mechanicA : USERS.mechanicB;
            const res = await h
              .http()
              .get('/subscriptions/me')
              .set(authHeaders(who));
            if (created[o].length === 0) {
              expect(res.status).toBe(404);
            } else {
              expect(res.body.data.id).toBe(created[o].at(-1));
              expect(res.body.data.userId).toBe(who.uuid);
            }
          }
        },
      ),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('admin listing by status filters exactly and is newest-first', async () => {
    for (let i = 0; i < 4; i += 1) {
      await h
        .http()
        .post('/subscriptions')
        .set(user)
        .send({ planId: 'plan_mech_pro' });
    }
    const res = await h
      .http()
      .get('/admin/subscriptions?status=DRAFT')
      .set(adminHeaders);
    const times = (res.body.data as Array<{ createdAt: string }>).map((s) =>
      parseTimestamp(s.createdAt).getTime(),
    );
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(
      (res.body.data as Array<{ status: string }>).every(
        (s) => s.status === 'DRAFT',
      ),
    ).toBe(true);
    expect(
      (
        await h
          .http()
          .get('/admin/subscriptions?status=ACTIVE')
          .set(adminHeaders)
      ).body.data,
    ).toEqual([]);
  });
});
