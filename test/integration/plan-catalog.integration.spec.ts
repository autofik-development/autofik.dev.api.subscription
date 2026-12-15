import {
  createIntegrationApp,
  type IntegrationContext,
} from './support/test-app';

interface PlanListBody {
  code: string;
  data: Array<{ id: string; price: number; tier: string }>;
}

interface PlanDetailBody {
  code: string;
  data: { id: string; key?: string; slug?: string; price: number };
}

describe('Plan catalog integration (/plans)', () => {
  let ctx: IntegrationContext;

  beforeAll(async () => {
    ctx = await createIntegrationApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(() => {
    ctx.reset();
  });

  it('GET /plans returns all plans by default and filters by subscriber role aliases', async () => {
    const allRes = await ctx.http().get('/plans').expect(200);
    const allBody = allRes.body as PlanListBody;
    expect(allBody.code).toBe('PLAN_LIST_SUCCESS');
    expect(allBody.data).toHaveLength(4);

    const customerRes = await ctx
      .http()
      .get('/plans')
      .set('x-user-role', 'user')
      .expect(200);
    expect((customerRes.body as PlanListBody).data.map((p) => p.id)).toEqual([
      'plan_customer_std',
    ]);

    const garageRes = await ctx
      .http()
      .get('/plans')
      .set('x-user-role', 'single-garage')
      .expect(200);
    expect((garageRes.body as PlanListBody).data.map((p) => p.id)).toEqual([
      'plan_garage_pro',
    ]);

    // Non-subscriber role falls back to returning all plans
    const adminHeaderRes = await ctx
      .http()
      .get('/plans')
      .set('x-user-role', 'admin')
      .expect(200);
    expect((adminHeaderRes.body as PlanListBody).data).toHaveLength(4);

    // Cached in Redis after the first fetch
    expect(ctx.planApi.calls).toBe(1);
  });

  it('GET /plans/:planId resolves by id, key, or slug and handles 400/404', async () => {
    const byId = await ctx.http().get('/plans/plan_mech_pro').expect(200);
    expect((byId.body as PlanDetailBody).data.id).toBe('plan_mech_pro');

    const byKey = await ctx.http().get('/plans/mechanic-pro').expect(200);
    expect((byKey.body as PlanDetailBody).data.id).toBe('plan_mech_pro');

    const bySlug = await ctx.http().get('/plans/customer-std').expect(200);
    expect((bySlug.body as PlanDetailBody).data.id).toBe('plan_customer_std');

    await ctx.http().get('/plans/unknown-plan').expect(404);
    await ctx
      .http()
      .get(`/plans/${encodeURIComponent('{{planId}}')}`)
      .expect(400);
  });

  it('serves cached last-good catalog during upstream outage and returns 503 if uncached', async () => {
    // No cache and upstream down -> 503
    ctx.planApi.nextResponse = () => Promise.reject(new Error('upstream down'));
    await ctx.http().get('/plans').expect(503);

    // Populate cache, expire main key, then fail upstream -> serves last-good
    await ctx.http().get('/plans').expect(200);
    ctx.redis.store.delete('plans:catalog');
    ctx.planApi.nextResponse = () =>
      Promise.resolve(new Response('bad gateway', { status: 502 }));

    const fallback = await ctx.http().get('/plans').expect(200);
    expect((fallback.body as PlanListBody).data).toHaveLength(4);
  });

  it('skips malformed catalog entries while serving valid ones', async () => {
    ctx.planApi.plans = [
      null,
      { id: '' },
      { id: 'bad_price', price: -10 },
      {
        id: 'valid_plan',
        name: 'Valid Plan',
        price: 15,
        currency_code: 'usd',
        role: 'MECHANIC',
        tier: 'starter',
      },
    ];

    const res = await ctx.http().get('/plans').expect(200);
    expect((res.body as PlanListBody).data.map((p) => p.id)).toEqual([
      'valid_plan',
    ]);
  });
});
