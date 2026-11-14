import fc from 'fast-check';
import { PlanService } from '../../../src/service/plan.service';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  DEFAULT_PLANS,
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';

/**
 * The plan catalogue cache: one super admin read serves every request for 5
 * minutes, is refreshed in the background before it expires, falls back to
 * the last good copy when the super admin is down, and checks the plan the
 * app sends on create / change plan against the catalogue.
 */
describe('plan catalogue cache [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(FUZZ.seed, 0));

  const user = authHeaders(USERS.mechanicA);
  // plan_mech_pro in the stub catalogue, as the service normalises it.
  const PRO = {
    planId: 'plan_mech_pro',
    tier: 'Pro',
    price: 99,
    currency: 'USD',
    tokenCredit: 1200,
    billingCycle: 'YEARLY',
  };

  const plans = () => h.http().get('/plans');
  const create = (body: Record<string, unknown>) =>
    h.http().post('/subscriptions').set(user).send(body);
  const planService = () => h.app.get(PlanService);
  const withPrice = (price: number) =>
    DEFAULT_PLANS.map((plan) =>
      plan.id === 'plan_mech_pro' ? { ...plan, price } : plan,
    );

  /* ---------------------------------- caching ---------------------------------- */

  it('one super admin read serves every request, also requests arriving together', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 20 }),
        fc.integer({ min: 0, max: 10_000 }),
        async (count, seed) => {
          h.reset(seed, 4);
          const results = await Promise.all(
            Array.from({ length: count }, () => plans()),
          );

          expect(results.every((res) => res.status === 200)).toBe(true);
          expect(h.planApi.calls).toBe(1);
        },
      ),
      fcParams({ numRuns: scaled(30) }),
    );
  });

  it('stores the catalogue and a last good copy', async () => {
    await plans();

    expect(h.redis.store.has('plans:catalog')).toBe(true);
    expect(h.redis.store.has('plans:catalog:last-good')).toBe(true);
  });

  it('an empty catalogue never replaces the last good copy', async () => {
    await plans();
    const lastGood = h.redis.store.get('plans:catalog:last-good');
    h.redis.store.delete('plans:catalog');
    h.planApi.mode = { kind: 'raw', status: 200, text: 'null' };

    await plans();

    expect(h.redis.store.get('plans:catalog:last-good')).toBe(lastGood);
  });

  /* ---------------------------------- outage ---------------------------------- */

  it('super admin down after the cache expired: the last good catalogue is served', async () => {
    await plans();
    h.redis.store.delete('plans:catalog'); // the 5 minutes ran out
    h.planApi.mode = { kind: 'throw' };

    const res = await plans();

    expect(res.status).toBe(200);
    expect(res.body.data.map((plan: { id: string }) => plan.id)).toContain(
      'plan_mech_pro',
    );
  });

  it('during an outage the fallback is cached, not re-asked on every request', async () => {
    await plans();
    h.redis.store.delete('plans:catalog');
    h.planApi.mode = { kind: 'throw' };

    await plans();
    await plans();
    await plans();

    expect(h.planApi.calls).toBe(2); // the first good read + one failed try
  });

  it('a subscription can still be created during an outage', async () => {
    await plans();
    h.redis.store.delete('plans:catalog');
    h.planApi.mode = { kind: 'throw' };

    const res = await create(PRO);

    expect(res.status).toBeLessThan(300);
    expect(res.body.data).toMatchObject({
      planId: 'plan_mech_pro',
      amount: 99,
    });
  });

  /* ----------------------------- background refresh ----------------------------- */

  it('the background refresh re-reads the catalogue before it expires', async () => {
    await plans();
    h.planApi.plans = withPrice(120);

    await planService().refreshInBackground();

    const res = await plans();
    const pro = res.body.data.find(
      (plan: { id: string }) => plan.id === 'plan_mech_pro',
    );
    expect(pro.price).toBe(120);
    expect(h.planApi.calls).toBe(2);
  });

  it('only one instance refreshes per round (Redis lock)', async () => {
    await Promise.all([
      planService().refreshInBackground(),
      planService().refreshInBackground(),
      planService().refreshInBackground(),
    ]);

    expect(h.planApi.calls).toBe(1);
  });

  it('a failed background refresh keeps serving the current cache', async () => {
    await plans();
    h.planApi.mode = { kind: 'throw' };

    await planService().refreshInBackground();

    expect((await plans()).status).toBe(200);
  });

  /* ------------------------------ plan from the app ------------------------------ */

  it('create with the plan the app read: built from the catalogue', async () => {
    const res = await create(PRO);

    expect(res.status).toBeLessThan(300);
    expect(res.body.data).toMatchObject({
      planId: 'plan_mech_pro',
      tier: 'Pro',
      tokenBalance: 1200,
      amount: 99,
      currency: 'USD',
    });
  });

  it('field values are compared case-insensitively where the super admin uses lower case', async () => {
    const res = await create({
      ...PRO,
      tier: 'pro',
      currency: 'usd',
      billingCycle: 'yearly',
    });

    expect(res.status).toBeLessThan(300);
  });

  it('only planId still works (nothing to compare)', async () => {
    const res = await create({ planId: 'plan_mech_pro' });

    expect(res.status).toBeLessThan(300);
    expect(res.body.data.amount).toBe(99);
  });

  it.each([
    ['price', { price: 1 }],
    ['tokenCredit', { tokenCredit: 99_999 }],
    ['tier', { tier: 'Unlimited' }],
    ['currency', { currency: 'KHR' }],
    ['billingCycle', { billingCycle: 'MONTHLY' }],
  ])(
    'a forged %s is refused with 409 and nothing is saved',
    async (_field, forged) => {
      const res = await create({ ...PRO, ...forged });

      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Plan has changed, please refresh');
      expect(h.subs.docs.size).toBe(0);
      expect(h.transactions.docs.size).toBe(0);
    },
  );

  it('a price just changed in the super admin: one re-read, then created at the new price', async () => {
    await plans(); // cache holds 99
    h.planApi.plans = withPrice(120); // super admin now says 120

    const res = await create({ ...PRO, price: 120 });

    expect(res.status).toBeLessThan(300);
    expect(res.body.data.amount).toBe(120);
    expect(h.planApi.calls).toBe(2);
  });

  it('repeated forged requests re-read the super admin at most once per window', async () => {
    await plans();

    for (let i = 0; i < 10; i += 1) {
      expect((await create({ ...PRO, price: 1 })).status).toBe(409);
    }

    expect(h.planApi.calls).toBe(2); // the first read + one guarded re-read
  });

  it.each([
    ['price as text', { price: 'abc' }, 'price must be a number'],
    [
      'tokenCredit as object',
      { tokenCredit: { $gt: 0 } },
      'tokenCredit must be a number',
    ],
    ['tier as number', { tier: 5 }, 'tier must be a non-empty string'],
    [
      'empty currency',
      { currency: ' ' },
      'currency must be a non-empty string',
    ],
  ])('%s is refused with 400', async (_label, bad, message) => {
    const res = await create({ ...PRO, ...bad });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(message);
    expect(h.subs.docs.size).toBe(0);
  });

  it('change draft plan checks the plan the same way', async () => {
    const created = await create({ planId: 'plan_mech_pro' });
    const id = created.body.data.id as string;

    const forged = await h
      .http()
      .patch(`/subscriptions/${id}/plan`)
      .set(user)
      .send({ planId: 'plan_mech_std', price: 1 });
    const real = await h
      .http()
      .patch(`/subscriptions/${id}/plan`)
      .set(user)
      .send({ planId: 'plan_mech_std', price: 29.5, tokenCredit: 100 });

    expect(forged.status).toBe(409);
    expect(real.status).toBeLessThan(300);
    expect(real.body.data.planId).toBe('plan_mech_std');
  });
});
