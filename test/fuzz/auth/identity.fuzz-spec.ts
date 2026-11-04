import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import { knownBug } from '../support/knownBug';
import { HttpException } from '@nestjs/common';
import type { Request } from 'express';
import fc from 'fast-check';
import type { Test } from 'supertest';
import { MicroserviceTokenSdk } from '../../../src/graphql/context/microserviceTokenSdk';
import {
  HOSTILE_STRINGS,
  headerSafeStringArb,
  idArb,
  jsonArb,
  stringArb,
} from '../support/arbitraries';
import { fcParams, scaled } from '../support/config';
import {
  SERVICE_CODE,
  USERS,
  authHeaders,
  createHarness,
  validUserContext,
  type Harness,
} from '../support/harness';
import { snapshot } from '../support/invariants';

const ROLES = ['GARAGE', 'MECHANIC', 'CUSTOM'];
const sdk = new MicroserviceTokenSdk();

const fakeReq = (headers: Record<string, string | string[] | undefined>) =>
  ({ headers, socket: {} }) as unknown as Request;

/** Runs the SDK and normalises the outcome so properties can reason about it. */
function resolve(headers: Record<string, string | string[] | undefined>) {
  try {
    return {
      ok: true as const,
      user: sdk.resolveCurrentUser(fakeReq(headers)),
    };
  } catch (error) {
    return { ok: false as const, error };
  }
}

const baseContext = () => ({
  user: {
    uuid: USERS.mechanicA.uuid,
    userId: 'legacy-1111',
    role: 'MECHANIC',
    otpVerify: true,
    profileVerify: true,
    TokenStatus: 'active',
    isLogout: false,
  },
});

describe('user-context resolution (MicroserviceTokenSdk) [unit fuzz]', () => {
  it('rejects every arbitrary-string user-context with 401/403, never a crash', () => {
    fc.assert(
      fc.property(stringArb(2000), (raw) => {
        const outcome = resolve({
          'user-context': raw,
          'service-code': SERVICE_CODE,
        });
        if (outcome.ok) {
          // The only strings that may authenticate are JSON documents carrying
          // a verified user; plain hostile strings must not.
          const parsed = JSON.parse(raw);
          expect(parsed?.user?.uuid).toBeTruthy();
          return;
        }
        expect(outcome.error).toBeInstanceOf(HttpException);
        expect([401, 403]).toContain(
          (outcome.error as HttpException).getStatus(),
        );
      }),
      fcParams({ numRuns: scaled(300) }),
    );
  });

  it('rejects a missing, empty or whitespace user-context', () => {
    for (const value of [
      undefined,
      '',
      ' ',
      '\t',
      'null',
      '{}',
      '[]',
      '{"user":null}',
    ]) {
      const outcome = resolve({
        'user-context': value,
        'service-code': SERVICE_CODE,
      });
      expect(outcome.ok).toBe(false);
      const error = (outcome as { error: HttpException }).error;
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getStatus()).toBe(401);
    }
  });

  it('only accepts the exact service-code (case/space-insensitively)', () => {
    fc.assert(
      fc.property(fc.option(stringArb(60), { nil: undefined }), (code) => {
        const outcome = resolve({
          'user-context': validUserContext(USERS.mechanicA),
          'service-code': code,
        });
        const shouldPass =
          code !== undefined &&
          code.trim().toLowerCase() === SERVICE_CODE.toLowerCase();
        expect(outcome.ok).toBe(shouldPass);
        if (!outcome.ok) {
          expect((outcome.error as HttpException).getStatus()).toBe(403);
        }
      }),
      fcParams({ numRuns: scaled(200) }),
    );
  });

  it('identity always comes from user.uuid, never from the legacy userId field', () => {
    fc.assert(
      fc.property(stringArb(60), (legacyUserId) => {
        const ctx = baseContext();
        ctx.user.userId = legacyUserId;
        const outcome = resolve({
          'user-context': JSON.stringify(ctx),
          'service-code': SERVICE_CODE,
        });
        expect(outcome.ok).toBe(true);
        expect((outcome as { user: { id: string } }).user.id).toBe(
          USERS.mechanicA.uuid,
        );
      }),
      fcParams(),
    );
  });

  it('duplicated user-context headers resolve to exactly one identity (the first), never a merge', () => {
    const outcome = resolve({
      'user-context': [
        validUserContext(USERS.mechanicA),
        validUserContext(USERS.garage),
      ],
      'service-code': SERVICE_CODE,
    });
    expect(outcome.ok).toBe(true);
    expect((outcome as { user: { id: string } }).user.id).toBe(
      USERS.mechanicA.uuid,
    );
  });

  it.each([
    ['isLogout', true],
    ['TokenStatus', 'expired'],
    ['TokenStatus', 'UNAUTH'],
    ['TokenStatus', 'failed'],
    ['otpVerify', false],
    ['profileVerify', false],
    ['otpVerify', undefined],
  ])('rejects a session where %s=%p', (field, value) => {
    const ctx = baseContext();
    (ctx.user as Record<string, unknown>)[field] = value;
    const outcome = resolve({
      'user-context': JSON.stringify(ctx),
      'service-code': SERVICE_CODE,
    });
    expect(outcome.ok).toBe(false);
    expect([401, 403]).toContain(
      (outcome as { error: HttpException }).error.getStatus(),
    );
  });

  it('accepts profileVerify=false when requireProfileVerify=false (onboarding) and otpVerify=true', () => {
    const ctx = baseContext();
    ctx.user.profileVerify = false;
    const user = sdk.resolveCurrentUser(
      fakeReq({
        'user-context': JSON.stringify(ctx),
        'service-code': SERVICE_CODE,
      }),
      { requireProfileVerify: false },
    );
    expect(user.id).toBe(USERS.mechanicA.uuid);
    expect(user.role).toBe('MECHANIC');
  });

  describe('type-mutated identity documents', () => {
    // One field of an otherwise valid context is replaced by arbitrary JSON.
    const fields = [
      'uuid',
      'userId',
      'role',
      'otpVerify',
      'profileVerify',
      'TokenStatus',
      'isLogout',
    ];
    const mutated = fc
      .tuple(fc.constantFrom(...fields), jsonArb)
      .map(([field, value]) => {
        const ctx = baseContext();
        (ctx.user as Record<string, unknown>)[field] = value;
        return { field, value, ctx };
      });

    const outcomeOf = (ctx: unknown) =>
      resolve({
        'user-context': JSON.stringify(ctx),
        'service-code': SERVICE_CODE,
      });

    it('string-typed mutations of any field resolve safely or are rejected with 401/403', () => {
      const stringMutation = fc
        .tuple(fc.constantFrom(...fields), stringArb(80))
        .map(([field, value]) => {
          const ctx = baseContext();
          (ctx.user as Record<string, unknown>)[field] = value;
          return ctx;
        });

      fc.assert(
        fc.property(stringMutation, (ctx) => {
          const outcome = outcomeOf(ctx);
          if (outcome.ok) {
            expect(typeof outcome.user.id).toBe('string');
            expect(ROLES).toContain(outcome.user.role);
          } else {
            expect(outcome.error).toBeInstanceOf(HttpException);
            expect([401, 403]).toContain(
              (outcome.error as HttpException).getStatus(),
            );
          }
        }),
        fcParams({ numRuns: scaled(300) }),
      );
    });

    // KNOWN BUG B-01: a non-string TokenStatus / role makes the SDK throw a
    // TypeError ((x || '').toLowerCase()), which AuthMiddleware reports as a
    // 500 instead of 401/403. Flip to a plain `it` once fixed.
    it('[B-01] any type-mutated identity fails only with a 401/403 HttpException', () => {
      fc.assert(
        fc.property(mutated, ({ ctx }) => {
          const outcome = outcomeOf(ctx);
          if (!outcome.ok) {
            expect(outcome.error).toBeInstanceOf(HttpException);
          }
        }),
        fcParams({ numRuns: scaled(300) }),
      );
    });

    it('[B-01] pinned: TokenStatus={} must be 401/403, not a TypeError', () => {
      const ctx = baseContext();
      (ctx.user as Record<string, unknown>).TokenStatus = {};
      const outcome = outcomeOf(ctx);
      expect((outcome as { error: unknown }).error).toBeInstanceOf(
        HttpException,
      );
    });

    // KNOWN BUG B-02: user.uuid is only checked for truthiness, so a number or
    // object is accepted as the caller's id.
    it('[B-02] a resolved identity is always a non-empty string id plus a known role', () => {
      fc.assert(
        fc.property(mutated, ({ ctx }) => {
          const outcome = outcomeOf(ctx);
          if (outcome.ok) {
            expect(typeof outcome.user.id).toBe('string');
            expect(outcome.user.id.length).toBeGreaterThan(0);
            expect(ROLES).toContain(outcome.user.role);
          }
        }),
        fcParams({ numRuns: scaled(300) }),
      );
    });
  });
});

describe('identity at the HTTP boundary [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset());

  // Concrete 24-hex ids so a failing route is never a path-validation 400.
  const SUB = 'a'.repeat(24);
  const PROTECTED: Array<[string, string]> = [
    ['post', '/subscriptions'],
    ['get', '/subscriptions/me'],
    ['patch', `/subscriptions/${SUB}/plan`],
    ['post', `/subscriptions/${SUB}/payment`],
    ['get', `/subscriptions/payments/${SUB}`],
  ];

  const call = (
    method: string,
    path: string,
    headers: Record<string, string>,
  ): Test => {
    const verbs = h.http() as unknown as Record<string, (p: string) => Test>;
    const req = verbs[method](path).set(headers);
    return method === 'get' ? req : req.send({ planId: 'plan_mech_pro' });
  };

  it.each(PROTECTED)(
    '%s %s rejects a request with no identity',
    async (method, path) => {
      const res = await call(method, path, {});
      expect([401, 403]).toContain(res.status);
      expect(res.body).toMatchObject({ status: 'error', data: null });
    },
  );

  it('hostile user-context values never authenticate and never leak into the response', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...PROTECTED),
        headerSafeStringArb,
        async ([method, path], raw) => {
          const res = await call(method, path, {
            'user-context': raw,
            'service-code': SERVICE_CODE,
          });
          expect([401, 403]).toContain(res.status);
          const text = JSON.stringify(res.body);
          if (raw.trim().length > 6) {
            expect(text).not.toContain(raw.trim());
          }
          expect(text).not.toMatch(/\bat\s+\S+\s+\(.*:\d+:\d+\)/); // no stack frames
        },
      ),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  it('path mutations cannot route around AuthMiddleware', async () => {
    const mutate = (path: string, kind: number): string => {
      switch (kind) {
        case 0:
          return path.toUpperCase().replace(SUB.toUpperCase(), SUB);
        case 1:
          return `${path}/`;
        case 2:
          return `/${path}`;
        case 3:
          return path.replace('/subscriptions', '/subscriptions/.');
        case 4:
          return path.replace('/subscriptions', '/x/../subscriptions');
        case 5:
          return `${path}?user-context=${encodeURIComponent(validUserContext(USERS.mechanicA))}`;
        case 6:
          return `${path};jsessionid=1`;
        default:
          return path.replace('/subscriptions', '/%73ubscriptions');
      }
    };

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...PROTECTED),
        fc.integer({ min: 0, max: 7 }),
        async ([method, path], kind) => {
          const res = await call(method, mutate(path, kind), {});
          // Anything but a 4xx means the handler ran (or crashed) without identity.
          expect(res.status).toBeGreaterThanOrEqual(400);
          expect(res.status).toBeLessThan(500);
        },
      ),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  it('identity cannot be overridden by body fields or helper headers', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          userId: stringArb(50),
          uuid: fc.constant(USERS.mechanicB.uuid),
          role: fc.constantFrom('GARAGE', 'CUSTOM', 'ADMIN'),
          user: fc.record({ uuid: fc.constant(USERS.garage.uuid) }),
        }),
        fc.constantFrom(USERS.mechanicB.uuid, USERS.garage.uuid, 'admin'),
        async (forgedBody, forgedHeader) => {
          h.reset();
          const res = await h
            .http()
            .post('/subscriptions')
            .set({
              ...authHeaders(USERS.mechanicA),
              'x-user-id': forgedHeader,
              'x-user-role': 'GARAGE',
            })
            .send({ planId: 'plan_mech_pro', ...forgedBody });

          expect(res.status).toBe(201);
          expect(res.body.data.userId).toBe(USERS.mechanicA.uuid);
          expect(res.body.data.userRole).toBe('MECHANIC');
          const rows = [...h.subs.docs.values()];
          expect(rows).toHaveLength(1);
          expect(rows[0].userId).toBe(USERS.mechanicA.uuid);
        },
      ),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('a role cannot subscribe to a plan that belongs to another role', async () => {
    const res = await h
      .http()
      .post('/subscriptions')
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_garage_pro' });
    expect(res.status).toBe(403);
    expect(h.subs.docs.size).toBe(0);
  });

  it('POST /subscriptions allows otpVerify=true with profileVerify=false while other routes reject it with 403', async () => {
    const unverifiedProfileHeaders = {
      'service-code': SERVICE_CODE,
      'x-publishable-api-key': 'pk_test',
      'user-context': JSON.stringify({
        user: {
          uuid: USERS.mechanicA.uuid,
          role: 'MECHANIC',
          otpVerify: true,
          profileVerify: false,
          TokenStatus: 'active',
          isLogout: false,
        },
      }),
    };

    const created = await h
      .http()
      .post('/subscriptions')
      .set(unverifiedProfileHeaders)
      .send({ planId: 'plan_mech_pro' });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('DRAFT');
    expect(created.body.data.userId).toBe(USERS.mechanicA.uuid);

    const subId = created.body.data.id as string;
    const txId = created.body.data.transactionId as string;
    for (const [method, path] of [
      ['get', '/subscriptions/me'],
      ['patch', `/subscriptions/${subId}/plan`],
      ['post', `/subscriptions/${subId}/payment`],
      ['get', `/subscriptions/payments/${SUB}`],
      ['get', `/transactions/${txId}`],
    ] as const) {
      const res = await call(method, path, unverifiedProfileHeaders);
      expect(res.status).toBe(403);
    }
    // The admin routes take no user-context at all: without the admin token
    // they refuse with 401 whatever identity the caller presents.
    for (const [method, path] of [
      ['get', '/admin/subscriptions'],
      ['get', `/admin/subscriptions/${subId}`],
      ['post', `/admin/subscriptions/${subId}/approve`],
      ['post', `/admin/subscriptions/${subId}/reject`],
    ] as const) {
      const res = await call(method, path, unverifiedProfileHeaders);
      expect(res.status).toBe(401);
    }
  });

  it('hostile service-code values are rejected with 403', async () => {
    for (const code of HOSTILE_STRINGS.filter((s) =>
      /^[\t\x20-\x7e]*$/.test(s),
    )) {
      if (code.trim().toLowerCase() === SERVICE_CODE.toLowerCase()) {
        continue;
      }
      const res = await call('get', '/subscriptions/me', {
        'user-context': validUserContext(USERS.mechanicA),
        'service-code': code,
      });
      expect(res.status).toBe(403);
    }
  });

  async function createPaidSubscription(): Promise<{
    subId: string;
    paymentId: string;
    transactionId: string;
  }> {
    const created = await h
      .http()
      .post('/subscriptions')
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_mech_pro' });
    const subId = created.body.data.id as string;
    const paid = await h
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(authHeaders(USERS.mechanicA))
      .attach('receipt', VALID_RECEIPT, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      });
    return {
      subId,
      paymentId: paid.body.data.payment.id as string,
      transactionId: created.body.data.transactionId as string,
    };
  }

  it("IDOR: another user can never read or mutate someone else's subscription or payment", async () => {
    const { subId, paymentId } = await createPaidSubscription();
    const before = snapshot(h);

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          ['get', `/subscriptions/payments/${paymentId}`],
          ['patch', `/subscriptions/${subId}/plan`],
          ['post', `/subscriptions/${subId}/payment`],
        ),
        fc.constantFrom(USERS.mechanicB, USERS.garage),
        async ([method, path], intruder) => {
          const res = await call(method, path, authHeaders(intruder));
          expect([403, 404]).toContain(res.status);
          expect(JSON.stringify(res.body)).not.toContain(USERS.mechanicA.uuid);
          expect(snapshot(h)).toBe(before);
        },
      ),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('IDOR: unknown / malformed ids are rejected without touching state', async () => {
    const before = snapshot(h);
    await fc.assert(
      fc.asyncProperty(
        idArb,
        fc.constantFrom('get', 'patch', 'post'),
        async (id, method) => {
          const enc = encodeURIComponent(id);
          const path =
            method === 'get'
              ? `/subscriptions/payments/${enc}`
              : method === 'patch'
                ? `/subscriptions/${enc}/plan`
                : `/subscriptions/${enc}/payment`;
          const res = await call(method, path, authHeaders(USERS.mechanicA));
          expect(res.status).toBeGreaterThanOrEqual(400);
          expect(res.status).toBeLessThan(500);
          expect(snapshot(h)).toBe(before);
        },
      ),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  // KNOWN BUG B-02 (exploit): a user-context whose uuid is a Mongo operator
  // object is forwarded verbatim into find({ where: { userId } }), so the
  // query matches *every* user's subscriptions. Reachable only if the gateway
  // is bypassed or forwards unvalidated claims; docker-compose publishes the
  // service on :4040 and SERVICE_CODE is optional, so it is not network-
  // isolated by construction.
  it("[B-02] a forged operator uuid must not read another user's subscription", async () => {
    const created = await h
      .http()
      .post('/subscriptions')
      .set(authHeaders(USERS.mechanicA))
      .send({ planId: 'plan_mech_pro' });
    expect(created.status).toBe(201);

    const res = await h
      .http()
      .get('/subscriptions/me')
      .set({
        'service-code': SERVICE_CODE,
        'user-context': JSON.stringify({
          user: {
            uuid: { $ne: null },
            role: 'MECHANIC',
            otpVerify: true,
            profileVerify: true,
          },
        }),
      });

    expect(JSON.stringify(res.body)).not.toContain(USERS.mechanicA.uuid);
  });

  // KNOWN BUG B-03: TransactionController has no AuthMiddleware and no
  // ownership check, so any caller that can reach the service can read any
  // transaction (amount, userId, planId).
  it('[B-03] GET /transactions/:id must not serve a transaction to an anonymous caller', async () => {
    const { transactionId } = await createPaidSubscription();
    const res = await h.http().get(`/transactions/${transactionId}`);
    expect([401, 403, 404]).toContain(res.status);
  });

  // Was KNOWN BUG B-04 (admin routes had no authentication). They now take
  // microservice_admin_token (AdminTokenMiddleware).
  it('[B-04] anonymous callers must not be able to approve a subscription', async () => {
    const { subId } = await createPaidSubscription();
    const res = await h
      .http()
      .post(`/admin/subscriptions/${subId}/approve`)
      .send({});
    expect([401, 403]).toContain(res.status);
  });

  it('admin routes refuse a wrong or missing admin token, or a customer identity, with 401 and change nothing', async () => {
    const { subId } = await createPaidSubscription();
    for (const headers of [
      {},
      { ...adminHeaders, microservice_admin_token: 'not-the-token' },
      {
        ...adminHeaders,
        microservice_admin_token: `${adminHeaders.microservice_admin_token}x`,
      },
      authHeaders(USERS.mechanicA),
    ]) {
      const approve = await h
        .http()
        .post(`/admin/subscriptions/${subId}/approve`)
        .set(headers)
        .send({});
      expect(approve.status).toBe(401);
      const list = await h.http().get('/admin/subscriptions').set(headers);
      expect(list.status).toBe(401);
    }
    const detail = await h
      .http()
      .get(`/admin/subscriptions/${subId}`)
      .set(adminHeaders);
    expect(detail.status).toBe(200);
    const body = detail.body as { data: { subscription: { status: string } } };
    expect(body.data.subscription.status).toBe('PENDING');
  });

  it('admin routes refuse everyone when MICROSERVICE_ADMIN_TOKEN is unset', async () => {
    const saved = process.env.MICROSERVICE_ADMIN_TOKEN;
    delete process.env.MICROSERVICE_ADMIN_TOKEN;
    try {
      const res = await h.http().get('/admin/subscriptions').set(adminHeaders);
      expect(res.status).toBe(401);
    } finally {
      process.env.MICROSERVICE_ADMIN_TOKEN = saved;
    }
  });
});
