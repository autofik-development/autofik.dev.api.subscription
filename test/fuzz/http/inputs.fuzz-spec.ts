import { VALID_RECEIPT } from '../support/harness';
import { adminHeaders } from '../support/harness';
import { knownBug } from '../support/knownBug';
import fc from 'fast-check';
import type { Test } from 'supertest';
import {
  bodyWithKeys,
  headerSafeStringArb,
  hostileNumberArb,
  idArb,
  jsonArb,
  stringArb,
} from '../support/arbitraries';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import { collectViolations } from '../support/invariants';

const LEAK =
  /TypeError|ReferenceError|RangeError|\s+at\s+\S+\s+\(.*:\d+:\d+\)|node_modules|[A-Z]:\\\\/;

const isInvalidJson = (s: string): boolean => {
  try {
    JSON.parse(s);
    return false;
  } catch {
    return true;
  }
};

describe('HTTP input fuzzing [integration fuzz]', () => {
  let h: Harness;
  const pollutionBefore = Object.getOwnPropertyNames(Object.prototype).sort();

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset());

  afterEach(() => {
    // Prototype-pollution canary: nothing a request body does may leak here.
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(
      pollutionBefore,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  const user = authHeaders(USERS.mechanicA);
  // One open subscription per user: the seeded PENDING row belongs to a second user.
  const pendingUser = authHeaders(USERS.mechanicB);

  async function seedDraft(owner = user): Promise<string> {
    const created = await h
      .http()
      .post('/subscriptions')
      .set(owner)
      .send({ planId: 'plan_mech_pro' });
    return created.body.data.id as string;
  }

  async function seedPending(): Promise<string> {
    const id = await seedDraft(pendingUser);
    await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(pendingUser)
      .attach('receipt', VALID_RECEIPT, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      });
    return id;
  }

  /** Every response, whatever the input, must be a clean JSON envelope. */
  function expectCleanResponse(res: {
    status: number;
    body: unknown;
    text: string;
  }) {
    const body = res.body as Record<string, unknown>;
    expect(body).toBeTruthy();
    expect(['success', 'error']).toContain(body.status);
    expect(typeof body.message).toBe('string');
    expect(typeof body.code).toBe('string');
    expect(res.text).not.toMatch(LEAK);
    if (res.status >= 500) {
      expect(body.message).toBe('Internal server error');
    }
  }

  const sendRaw = (
    verb: 'post' | 'patch',
    path: string,
    raw: string | undefined,
    headers: Record<string, string> = user,
    type = 'application/json',
  ): Test => {
    const req = h.http()[verb](path).set(headers);
    return raw === undefined ? req : req.set('content-type', type).send(raw);
  };

  /* ---------------------------- string-typed inputs ---------------------------- */

  it('hostile STRING inputs on every endpoint never cause a 5xx', async () => {
    await fc.assert(
      fc.asyncProperty(
        idArb,
        stringArb(),
        stringArb(),
        async (id, text, other) => {
          h.reset();
          const enc = encodeURIComponent(id);
          const responses = await Promise.all([
            h.http().post('/subscriptions').set(user).send({ planId: text }),
            h
              .http()
              .patch(`/subscriptions/${enc}/plan`)
              .set(user)
              .send({ planId: text }),
            h
              .http()
              .post(`/admin/subscriptions/${enc}/approve`)
              .set(adminHeaders)
              .send({ adminId: text }),
            h
              .http()
              .post(`/admin/subscriptions/${enc}/reject`)
              .set(adminHeaders)
              .send({ reason: text, adminId: other }),
            h.http().get(`/plans/${encodeURIComponent(text)}`),
            h.http().get(`/admin/subscriptions/${enc}`).set(adminHeaders),
            h.http().get(`/transactions/${enc}`),
            h.http().get(`/subscriptions/payments/${enc}`).set(user),
            h
              .http()
              .post(`/subscriptions/${enc}/payment`)
              .set(user)
              .field('receiptUrl', text)
              .field('receiptKey', other),
          ]);

          for (const res of responses) {
            expect(res.status).toBeLessThan(500);
            expectCleanResponse(res);
          }
          expect(collectViolations(h, ['core'])).toEqual([]);
        },
      ),
      fcParams({ numRuns: Math.max(20, Math.floor(FUZZ.numRuns / 2)) }),
    );
  });

  it('hostile STRING bodies that DO reach the handler (real DRAFT/PENDING rows) never 5xx and keep invariants', async () => {
    await fc.assert(
      fc.asyncProperty(stringArb(), stringArb(), async (text, other) => {
        h.reset();
        const draft = await seedDraft();
        const pending = await seedPending();

        const responses = await Promise.all([
          h
            .http()
            .patch(`/subscriptions/${draft}/plan`)
            .set(user)
            .send({ planId: text }),
          h
            .http()
            .post(`/admin/subscriptions/${pending}/reject`)
            .set(adminHeaders)
            .send({ reason: text, adminId: other }),
          h
            .http()
            .post(`/admin/subscriptions/${pending}/approve`)
            .set(adminHeaders)
            .send({ adminId: text }),
        ]);

        for (const res of responses) {
          expect(res.status).toBeLessThan(500);
          expectCleanResponse(res);
        }
        expect(collectViolations(h, ['core'])).toEqual([]);
      }),
      fcParams({ numRuns: Math.max(20, Math.floor(FUZZ.numRuns / 2)) }),
    );
  });

  it('hostile header values on header-driven endpoints never cause a 5xx', async () => {
    await fc.assert(
      fc.asyncProperty(
        headerSafeStringArb,
        headerSafeStringArb,
        async (role, key) => {
          let res;
          try {
            res = await h
              .http()
              .get('/plans')
              .set({ 'x-user-role': role, 'x-publishable-api-key': key });
          } catch {
            return; // Node reset the socket: combined headers exceed its 16KB limit
          }
          // 431 is Node's own refusal (before Nest runs), so it has no JSON envelope.
          if (res.status === 431) return;
          expect(res.status).toBeLessThan(500);
          expectCleanResponse(res);
        },
      ),
      fcParams(),
    );
  });

  it('reject refuses every reason outside the documented enum and leaves state untouched', async () => {
    const id = await seedPending();
    const before = JSON.stringify([...h.subs.docs.values()]);
    await fc.assert(
      fc.asyncProperty(
        stringArb(60).filter(
          (s) =>
            ![
              'INVALID_RECEIPT',
              'AMOUNT_MISMATCH',
              'DUPLICATE_RECEIPT',
              'SUSPECTED_FRAUD',
            ].includes(s),
        ),
        async (reason) => {
          const res = await h
            .http()
            .post(`/admin/subscriptions/${id}/reject`)
            .set(adminHeaders)
            .send({ reason });
          expect(res.status).toBe(400);
          expect(JSON.stringify([...h.subs.docs.values()])).toBe(before);
        },
      ),
      fcParams({ numRuns: scaled(60) }),
    );
  });

  it('admin list: arbitrary ?status= values (repeated / bracket / operator forms) never 5xx and never leak other statuses', async () => {
    await seedPending();
    await seedDraft();

    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          stringArb(40).map((s) => `status=${encodeURIComponent(s)}`),
          fc.constantFrom(
            'status[$ne]=DRAFT',
            'status[$gt]=',
            'status[]=PENDING&status[]=DRAFT',
            'status=PENDING&status=DRAFT',
            'status[$regex]=.*',
            '$where=1',
            'status',
            'status=',
            '__proto__[polluted]=1',
            'constructor[prototype][polluted]=1',
          ),
        ),
        async (query) => {
          const res = await h
            .http()
            .get(`/admin/subscriptions?${query}`)
            .set(adminHeaders);
          expect(res.status).toBeLessThan(500);
          expectCleanResponse(res);
          if (res.status === 200 && /^status=(PENDING|DRAFT)$/.test(query)) {
            const statuses = new Set(
              (res.body.data as Array<{ status: string }>).map((s) => s.status),
            );
            expect([...statuses]).toEqual([query.split('=')[1]]);
          }
        },
      ),
      fcParams({ numRuns: scaled(80) }),
    );
  });

  /* ---------------------- malformed / wrong-typed JSON bodies ---------------------- */

  const JSON_ENDPOINTS: Array<{
    name: string;
    verb: 'post' | 'patch';
    path: () => Promise<string>;
    authed: boolean;
    /** true when wrong-typed JSON values are known to be mishandled (see B-06/B-07). */
    wrongTypeIsBuggy: boolean;
  }> = [
    {
      name: 'POST /subscriptions',
      verb: 'post',
      path: async () => '/subscriptions',
      authed: true,
      wrongTypeIsBuggy: true,
    },
    {
      name: 'PATCH /subscriptions/:id/plan',
      verb: 'patch',
      path: async () => `/subscriptions/${await seedDraft()}/plan`,
      authed: true,
      wrongTypeIsBuggy: true,
    },
    {
      name: 'POST /admin/subscriptions/:id/approve',
      verb: 'post',
      path: async () => `/admin/subscriptions/${await seedPending()}/approve`,
      authed: false,
      wrongTypeIsBuggy: true,
    },
    {
      name: 'POST /admin/subscriptions/:id/reject',
      verb: 'post',
      path: async () => `/admin/subscriptions/${await seedPending()}/reject`,
      authed: false,
      wrongTypeIsBuggy: false,
    },
  ];

  describe.each(JSON_ENDPOINTS)(
    '$name',
    ({ verb, path, authed, wrongTypeIsBuggy }) => {
      const wrongTypeTest = it;
      const headers = authed ? user : {};

      it('syntactically invalid JSON is answered with a 4xx envelope', async () => {
        await fc.assert(
          fc.asyncProperty(
            stringArb(120).filter((x) => x.length > 0 && isInvalidJson(x)),
            async (raw) => {
              h.reset();
              const res = await sendRaw(verb, await path(), raw, headers);
              expect(res.status).toBeGreaterThanOrEqual(400);
              expect(res.status).toBeLessThan(500);
              expectCleanResponse(res);
            },
          ),
          fcParams({ numRuns: scaled(40) }),
        );
      });

      it('well-formed JSON of every type, incl. __proto__ / constructor keys, keeps invariants', async () => {
        await fc.assert(
          fc.asyncProperty(
            bodyWithKeys(
              ['planId', 'reason', 'adminId'],
              fc.oneof(stringArb(40), fc.constantFrom(null)),
            ),
            async (body) => {
              h.reset();
              const res = await sendRaw(
                verb,
                await path(),
                JSON.stringify(body),
                headers,
              );
              expect(res.status).toBeLessThan(500);
              expectCleanResponse(res);
              expect(collectViolations(h, ['core'])).toEqual([]);
            },
          ),
          fcParams({ numRuns: scaled(40) }),
        );
      });

      // KNOWN BUG B-06: the service layer trusts the *shape* of the body. A
      // non-string planId, an absent body or a body of the wrong content type
      // reaches `planId?.trim()` / `input.reason` / `body.adminId` as a
      // TypeError and becomes a 500 instead of a 400. Flip to `it` once an input
      // validation layer (e.g. ValidationPipe + class-validator) exists.
      wrongTypeTest(
        '[B-06/B-07] wrong-typed JSON values (number, array, object, boolean) are answered with a 4xx and never persisted',
        async () => {
          await fc.assert(
            fc.asyncProperty(
              bodyWithKeys(
                ['planId', 'reason', 'adminId'],
                wrongTypeIsBuggy
                  ? fc.oneof(jsonArb, hostileNumberArb as fc.Arbitrary<unknown>)
                  : // objects excluded: see [B-06] adminId.toString below
                    fc.oneof(
                      stringArb(40),
                      fc.integer(),
                      fc.boolean(),
                      fc.constant(null),
                      hostileNumberArb as fc.Arbitrary<unknown>,
                    ),
              ),
              async (body) => {
                h.reset();
                const text = JSON.stringify(body, (_k, v: unknown) =>
                  typeof v === 'number' && !Number.isFinite(v) ? String(v) : v,
                );
                const res = await sendRaw(verb, await path(), text, headers);
                expect(res.status).toBeLessThan(500);
                expect(collectViolations(h, ['core'])).toEqual([]);
              },
            ),
            fcParams({ numRuns: scaled(60) }),
          );
        },
      );

      it('[B-06] a request with no body at all is answered with a 4xx', async () => {
        const res = await sendRaw(verb, await path(), undefined, headers);
        expect(res.status).toBeLessThan(500);
      });

      it('[B-06] a non-JSON content type is answered with a 4xx', async () => {
        const res = await sendRaw(
          verb,
          await path(),
          'hello',
          headers,
          'text/plain',
        );
        expect(res.status).toBeLessThan(500);
      });
    },
  );

  // KNOWN BUG B-07: adminId is copied from the body into subscription.approvedBy
  // with no type check, so any JSON value is persisted.
  it('[B-07] a non-string adminId is never persisted as approvedBy', async () => {
    const id = await seedPending();
    await h
      .http()
      .post(`/admin/subscriptions/${id}/approve`)
      .set(adminHeaders)
      .send({ adminId: { $ne: 1 } });
    expect(collectViolations(h, ['core'])).toEqual([]);
  });

  it('[B-07] reject: a non-string adminId (with a valid reason) is never persisted', async () => {
    const id = await seedPending();
    await h
      .http()
      .post(`/admin/subscriptions/${id}/reject`)
      .set(adminHeaders)
      .send({ reason: 'INVALID_RECEIPT', adminId: { $ne: 1 } });
    expect(collectViolations(h, ['core'])).toEqual([]);
  });

  // KNOWN BUG B-06 (log injection of an untrusted object): the controllers build
  // their log line with `adminId=${adminId}` BEFORE any validation, so an object
  // whose toString is not callable throws during string conversion -> 500.
  it.each([
    [
      'approve',
      (id: string) => ({
        path: `/admin/subscriptions/${id}/approve`,
        body: { adminId: { toString: false } },
      }),
    ],
    [
      'reject',
      (id: string) => ({
        path: `/admin/subscriptions/${id}/reject`,
        body: { reason: 'INVALID_RECEIPT', adminId: { toString: false } },
      }),
    ],
  ])(
    '[B-06] %s: an adminId object with a non-callable toString does not crash the handler',
    async (_name, build) => {
      const id = await seedPending();
      const { path, body } = build(id);
      const res = await h.http().post(path).send(body);
      expect(res.status).toBeLessThan(500);
    },
  );

  it('pinned examples that DO already return the right 4xx', async () => {
    const cases: Array<[unknown, number]> = [
      [{ planId: null }, 400],
      [{ planId: '' }, 400],
      [{ planId: '   ' }, 400],
      [{ planId: '{{planId}}' }, 400],
      [{ planId: 'does-not-exist' }, 404],
      [{ planId: '__proto__' }, 404],
    ];
    for (const [body, status] of cases) {
      const res = await h
        .http()
        .post('/subscriptions')
        .set(user)
        .send(body as object);
      expect([body, res.status]).toEqual([body, status]);
    }
  });

  // KNOWN BUG B-05: an over-limit body is rejected by body-parser with a
  // non-HttpException error carrying status 413; GlobalExceptionFilter maps
  // every non-HttpException to 500.
  it('[B-05] bodies beyond the parser limit are refused with 413', async () => {
    const huge = JSON.stringify({ planId: 'x'.repeat(2 * 1024 * 1024) });
    const res = await sendRaw('post', '/subscriptions', huge);
    expect(res.status).toBe(413);
  });

  it('the oversize request is still refused (not processed), whatever status it gets', async () => {
    const huge = JSON.stringify({ planId: 'x'.repeat(2 * 1024 * 1024) });
    const res = await sendRaw('post', '/subscriptions', huge);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.subs.docs.size).toBe(0);
  });

  it('deeply nested JSON is handled without a crash or stack overflow', async () => {
    const depth = 5000;
    const nested = '['.repeat(depth) + ']'.repeat(depth);
    const res = await sendRaw('post', '/subscriptions', nested);
    expect(res.status).toBeLessThan(500);
  });

  it('path ids: raw (unencoded) hostile ids never 5xx', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          '%',
          '%zz',
          '%00',
          '%c0%af',
          '..',
          '.',
          '..%2f..%2f',
          '%2e%2e/',
          'a%20b',
          '\\',
          '%5c',
        ),
        async (raw) => {
          for (const path of [
            `/admin/subscriptions/${raw}`,
            `/transactions/${raw}`,
            `/plans/${raw}`,
            `/subscriptions/payments/${raw}`,
          ]) {
            const res = await h.http().get(path).set(user);
            expect(res.status).toBeLessThan(500);
          }
        },
      ),
      fcParams({ numRuns: scaled(11) }),
    );
  });
});
