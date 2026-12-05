# Fuzz testing the subscription service

Property-based and model-based fuzz tests for the subscription service, built on
[`fast-check`](https://fast-check.dev) and run by Jest with `@swc/jest`.
Everything lives in [`test/fuzz/`](.). Production code was changed only to fix the defects the fuzzing found
(see [Defects found and fixed](#defects-found-and-fixed)).

- **213 tests in 10 suites**, about 10 s at the default 60 runs/property, about 20 s at 600.
- Needs **no infrastructure**: no MongoDB, Redis, RabbitMQ, S3, OneSignal or the plan service. It never touches the network.
- The 23 defects it found are **all fixed**; their `[B-xx]` tests stay as permanent regression tests.

## Quick start

```bash
npm run test:fuzz                    # everything, seed 20260503, 60 runs per property
npm run test:fuzz:unit               # only [unit fuzz] describes
npm run test:fuzz:integration        # only [integration fuzz] describes
npm run test:fuzz:heavy              # 1000 runs per property
npm run test:fuzz -- --seed 42 --runs 500
npm run test:fuzz:known-bugs         # runs any still-open `knownBug(...)` pins as plain tests (none are open right now)
npm run test:fuzz:typecheck          # tsc over the fuzz suite (+ the src it imports)
```

| Variable (or flag) | Default | Meaning |
|---|---|---|
| `FUZZ_SEED` (`--seed`) | `20260503` | fast-check seed. Fixed by default so a plain run is reproducible. |
| `FUZZ_NUM_RUNS` (`--runs`, `--heavy`) | `60` | Baseline runs per property. Every property scales from it (`scaled(80)` = 80 at the default). |
| `FUZZ_MAX_STRING_LENGTH` | `256` | Generated string length bound. |
| `FUZZ_MAX_OPERATIONS` | `14` | Operations per generated lifecycle sequence. |
| `FUZZ_CONCURRENCY` | `8` | Parallel operations in the "many subscriptions at once" test. |
| `FUZZ_MAX_PAYLOAD_BYTES` | `65536` | Upper bound for generated upload bodies. |
| `FUZZ_REPLAY_PATH` (`--replay`) | – | fast-check `path` to replay one exact case. |
| `FUZZ_SHOW_KNOWN_BUGS` (`--known-bugs`) | – | Run open `knownBug(...)` pins as plain tests (they fail and show the defect). |

The test environment is fixed in [`support/env.ts`](support/env.ts) (`NODE_ENV=test`, tracing off, a
timeout timer that never fires on its own). Telemetry is disabled, so no traces reach Jaeger.

### Why not `npm test`?

`npm test` is currently **broken independently of this work**: `ts-jest@29` refuses TypeScript 7 ("does not expose the JavaScript
compiler API"). The fuzz suite uses its own Jest config ([`test/jest-fuzz.json`](../jest-fuzz.json)) with `@swc/jest`, which
transpiles without the TypeScript API, so it works today and does not depend on the default config. Specs end in `.fuzz-spec.ts`, so
neither the default (`*.spec.ts`) nor the e2e (`*.e2e-spec.ts`) runner picks them up.

## Architecture

```text
test/fuzz/
  run.mjs                 cross-platform launcher (sets FUZZ_* env, spawns jest)
  tsconfig.json           type-check config (jest + node types)
  support/
    env.ts                test environment, runs before any import
    config.ts             FUZZ knobs, fcParams(), scaled()
    fakes.ts              MemoryMongoRepository, FakeRedis/Rabbit/S3/OneSignal, Scheduler, Faults
    harness.ts            boots the REAL controllers + middleware + services + repositories
    invariants.ts         domain invariants + outbound event contract
    arbitraries.ts        hostile-input generators
    knownBug.ts           it.failing / it switch for [B-xx] pins
  auth/identity           user-context + IDOR + admin/transaction exposure
  http/inputs             body / query / header / path / content-type fuzzing
  subscription/lifecycle  model-based state-machine fuzzing and approval of older pending payments
  subscription/idempotency  1, 2, 10, 100 repeats
  billing/events          RabbitMQ billing-event consumer fuzzing
  concurrency/race        seeded-interleaving race fuzzing
  integrations/failures   plan service / Redis / Mongo / RabbitMQ / S3 fault injection
  integrations/clients    real RabbitMQService + OneSignalService over mocked SDKs
  storage/receipt         S3 key generation + multipart upload fuzzing
  persistence/queries     Mongo query semantics + AppModule wiring parity
```

**Real code, fake leaves.** The harness imports the production controllers, `AuthMiddleware` wiring, services, repositories,
`GlobalExceptionFilter` and `PlanService`, and replaces only the I/O leaves:

| Replaced | By | Fidelity notes |
|---|---|---|
| TypeORM `MongoRepository` | `MemoryMongoRepository` | Honours Mongo operators (`$ne`, `$gt`, `$in`, `$regex`, …), so an injection bug returns *real wrong data*. `findOneBy` returns detached copies; `save` writes every defined field of a possibly stale entity (last writer wins), which is what makes lost-update races observable. |
| `RedisService` | `FakeRedis` | Same JSON (de)serialisation as the real service. |
| `RabbitMQService` | `FakeRabbit` | JSON round trip on publish; the real consume/ack/nack logic is tested separately over a mocked `amqplib`. |
| `S3Service` | `FakeS3` | The real `S3Service` is tested over a mocked AWS client. |
| `OneSignalService` | `FakeOneSignal` | The real class is tested over a mocked SDK. |
| `fetch` to the plan service | `PlanServiceStub` | Supports timeout, 4xx/5xx, malformed JSON, arbitrary catalogues. |

**Why the HTTP layer is real.** Requests go over a real loopback socket (one listener, keep-alive agent), so routing, body parsing,
multer, middleware order and the exception filter are all exercised. `support/harness.ts` keeps the module wiring in sync with
`AppModule`, and `persistence/queries` fails if the controller list, provider list or `AuthMiddleware` routes drift apart.

**Deterministic interleavings.** Every fake I/O call awaits `Scheduler.tick()`, which yields a *seeded* number of microtask hops.
Concurrent operations therefore interleave exactly where real I/O would let them, and one `seed` is one exact schedule: found by
search, replayed by seed, with no sleeps or wall-clock dependence. Race tests call the **service layer** with `Promise.all`; over
loopback HTTP the second request would only arrive in a later event-loop turn, after the first had already finished.

**Fault injection.** `Faults.failOnCall(op, n)` / `failAlways(op)` throw inside any repository, Redis, RabbitMQ or S3 call.

## What is covered

### Test matrix

| Area | Target | Fuzz cases | Expected safety property |
|---|---|---|---|
| Auth | `user-context` header, SDK level (full Unicode) | arbitrary strings, 7 type-mutated fields, missing/empty/duplicate headers, session flags | Invalid identity rejected with 401/403; only a verified user resolves; id comes from `uuid` only |
| Auth | `user-context` over HTTP | header-safe hostile strings, path mutations (case, `/x/../`, `;`, encoded, query smuggling) | No route is reachable without identity; nothing echoed back |
| Authorization | subscription / payment / transaction ids | own, foreign, random, malformed, over-long ids; intruder × resource | No cross-user read or write; state byte-identical afterwards |
| HTTP input | 9 endpoints × body / path / query / header | hostile strings, wrong-typed JSON, `__proto__` keys, no body, wrong content-type, 2 MB and deeply nested bodies | Clean envelope, no 5xx, no stack leak, no prototype pollution |
| State machine | create / change plan / pay / approve / reject / billing events / repeat | generated sequences (≤14 ops) incl. wrong actors and wrong plans, **model checked against persistence after every step** | Every response code predicted; no invalid state; invariants hold |
| Billing | renewed / plan_changed / expired | arbitrary JSON, type-mutated fields, duplicates, reordering, nonexistent subs, every start status | Documented transitions only; no corruption |
| RabbitMQ (consume) | `subscription.billing-events` queue | malformed / unknown / duplicated / reordered events | Safe, idempotent processing |
| RabbitMQ (publish) | 5 published event types | every run | Schema, routing-key agreement, unique `eventId`, ≤1 approved/pending per subscription |
| Idempotency | submit / approve / reject / plan change / event | 1, 2, 10, 100 repeats | Effect of exactly one execution |
| Concurrency | approve∥reject, approve∥approve, submit∥submit, reject∥reject, approve∥expired, plan change∥submit, N independent | thousands of seeded interleavings | One winner; payment, transaction and subscription agree |
| Persistence | ids, status filter, bodies, event ids | hostile strings through every endpoint + consumer | Nothing reaches Mongo as an operator; filters exact; ordering newest-first |
| Storage | S3 key + multipart upload | hostile filenames, MIME types, bytes, field names, duplicate files | Key confined to `payment-receipts/<date>/<uuid>`; no 5xx |
| Integrations | Plan service (9 modes + malformed catalogues), Redis (down, corrupt, wrong-shape, set failure), Mongo/RabbitMQ/S3 single-fault | every op × every fault point × calls 1..8 | Clean error envelope; structural invariants hold; retry converges |
| Clients | real `RabbitMQService`, `OneSignalService` | arbitrary bodies / SDK outcomes | Exactly one ack or nack; push failure never throws |

### Endpoint inventory (derived from the controllers)

| Route | Auth | Body / input | State impact | Dependencies |
|---|---|---|---|---|
| `GET /plans`, `GET /plans/:planId` | none | `x-user-role` | none | plan service (super admin), Redis |
| `POST /subscriptions` | gateway | `{planId}` | none → DRAFT (+ transaction) | plan service, Mongo, Redis |
| `PATCH /subscriptions/:id/plan` | gateway, owner | `{planId}` | DRAFT → DRAFT | plan service, Mongo, Redis |
| `GET /subscriptions/me` | gateway | – | none | Mongo, plan service |
| `POST /subscriptions/:id/payment` | gateway, owner | multipart `receipt` (JPEG/PNG/WebP/HEIC/PDF, ≤ 15 MB) | DRAFT → PENDING (with receipt) | S3, Mongo, RabbitMQ |
| `GET /subscriptions/payments/:id` | gateway, owner | – | none | Mongo |
| `GET /admin/subscriptions[?status]`, `GET /admin/subscriptions/:id` | `microservice_admin_token` | – | none | Mongo, plan service |
| `POST /admin/subscriptions/:id/approve` | `microservice_admin_token` | – (no admin id) | PENDING → ACTIVE | Mongo, Redis, RabbitMQ, OneSignal |
| `POST /admin/subscriptions/:id/reject` | `microservice_admin_token` | `{reason}` | PENDING → REJECTED | same |
| `GET /transactions/:id` | gateway, owner | – | none | Mongo |
| `GET /health` | none | – | none | – |

### RabbitMQ inventory

| Event | Producer | Consumer | Fuzz coverage |
|---|---|---|---|
| `subscription.approved` | `SubscriptionService.approveSubscription` | external | schema, once per subscription |
| `subscription.pending_approval` | `PaymentService.submitPayment` | external | schema, once per subscription |
| `subscription.expired` | reject, timeout checker | this service (via `billing.*`) and external | schema |
| `payment.approval.requested` | `submitPayment` | `PaymentService` (own queue) | schema |
| `payment.approval.timeout` | timeout checker | external | schema |
| `subscription.renewed` / `plan_changed` / `expired` | Billing service | `BillingEventConsumer` | the whole `billing/events` suite |

### Domain invariants ([`support/invariants.ts`](support/invariants.ts))

Derived from `src/service/*`, `src/consumer/billing-event.consumer.ts` and `src/enum/subscription.enum.ts`.

| Tier | Id | Invariant |
|---|---|---|
| core | C1 | `(status, state)` is one of DRAFT/CREATED, PENDING/PAYMENT_PENDING_APPROVAL, ACTIVE/APPROVED, REJECTED/REJECTED, EXPIRED/EXPIRED, CANCELLED/CANCELLED |
| core | C2 | `userId`, `planId` non-empty strings; `userRole`, `tier` valid; `approvedBy` a string |
| core | C3 | Every date field is a valid `Date` |
| core | C4 | `tokenBalance` finite and ≥ 0 |
| core | C5 | REJECTED ⇒ a valid `rejectionReason` |
| core | C6 | A subscription's transaction exists, belongs to it and to the same user; amount finite ≥ 0 |
| core | C7 | A payment's subscription exists, same user; amount finite ≥ 0 |
| core | C8 | ACTIVE ⇒ valid `startAt` < `expAt` |
| core | C9 | PENDING ⇒ has a transaction and a receipt-bearing payment |
| coherence | H1 | Admin-approved ACTIVE ⇒ latest payment and transaction SUCCESS |
| coherence | H2 | REJECTED ⇒ latest payment and transaction FAILED |
| coherence | H3 | ≤ 1 receipt-bearing payment per subscription |
| coherence | H4 | Transaction `planId` = subscription `planId` |
| events | E1–E4 | Schema, routing key = `eventType`, unique `eventId`, ≤ 1 approved / pending / "approved" push per subscription |

### Lifecycle model

```text
create ─► DRAFT ──pay(receipt)──► PENDING ──approve──► ACTIVE ◄─renewed/plan_changed─┐
            │  ▲                     │                   │                          │
            │  └─ changePlan(owner)  └──reject──► REJECTED                           │
            └─ pay(no receipt): stays DRAFT        ACTIVE ──expired──► EXPIRED ──────┘
```

Generated invalid attempts (wrong actor, wrong status, wrong-role plan, repeats) must be refused with the predicted 400/403 and leave the
rows byte-for-byte unchanged. A coverage guard fails the test if the generator stops reaching DRAFT, PENDING, ACTIVE, REJECTED or EXPIRED.

## Reproducing a failure

Every failure prints fast-check's report, for example:

```text
Property failed after 1 tests
{ seed: 20260503, path: "0:0:0", endOnFailure: true }
Counterexample: [0,1]            # e.g. a race test: interleaving seed 0, 1 hop
```

and the lifecycle test additionally prints the interleaving seed and the **numbered operation sequence**.

```bash
npm run test:fuzz -- --seed 20260503 --replay "0:0:0" test/fuzz/concurrency   # replay one case
npm run test:fuzz:known-bugs                                                   # run any still-open knownBug pins as plain tests
```

- CI prints `FUZZ_SEED` / `FUZZ_NUM_RUNS` in the log and the job summary, with the exact replay command.
- The seed determines both the generated inputs *and* (via the counterexample) the race interleaving, so a replay is exact.
- If a property fails on a fresh seed, copy the printed `seed` + `path`; shrinking has already minimised the input.

## Running in Docker and CI

No services are needed, so a container is enough:

```bash
tar --exclude=node_modules --exclude=.git -cf - . | docker run --rm -i node:24-bookworm-slim sh -c \
  "mkdir /app && tar -xf - -C /app && cd /app && npm ci --legacy-peer-deps && npm run test:fuzz:typecheck && npm run test:fuzz"
```

This exact recipe was run on `node:24-bookworm-slim` (Linux, Node 24.21): `npm ci` OK, typecheck OK, 211/211 passing.

[`.github/workflows/fuzz.yml`](../../.github/workflows/fuzz.yml):

| Trigger | Seed | Runs | Why |
|---|---|---|---|
| pull request | fixed `20260503` | 100 | deterministic, never flaky |
| push to `master`, nightly 02:00 UTC, manual | `github.run_id` (or input) | 1000 (or input) | keeps exploring new inputs |

Install uses `npm ci --legacy-peer-deps` because `ts-jest@29` declares `typescript <7` while the repo pins TypeScript 7
(a strict `npm ci` / `npm install` already fails on the original `package.json` + lockfile).

## Defects found and fixed

All 23 defects the fuzzing found are fixed. Each keeps its `[B-xx]` test as a permanent regression test (the tests were first
written against the broken code, where they failed for exactly the stated reason). A defect that re-appears fails the suite.

| Id | Defect (before) | Fix | Regression test |
|---|---|---|---|
| B-01 | A non-string `TokenStatus`/`role` in `user-context` threw a `TypeError` → **500** from `AuthMiddleware`. | `MicroserviceTokenSdk` type-checks every claim; wrong types are 401/403. | `auth/identity` |
| B-02 | A non-string `uuid` (incl. a Mongo operator object) became the caller id; `GET /subscriptions/me` returned **another user's subscription**. | `uuid` must be a non-empty string. | `auth/identity` (incl. the end-to-end exploit) |
| B-03 | `GET /transactions/:id` had no auth and no ownership check. | Behind `AuthMiddleware`; `getOwnedTransaction` returns 403 for another user's transaction. | `auth/identity` |
| B-04 | All `/admin/*` routes were unauthenticated; `adminId` came from the body. | `AdminTokenMiddleware` on `AdminSubscriptionController`: the caller must send `microservice_admin_token` equal to `MICROSERVICE_ADMIN_TOKEN` (the gateway's shared admin secret); unset = 401 for everyone. Admin calls carry no user-context, so there is no admin uuid. | `auth/identity`, every admin call in the suite |
| B-05 | An over-limit body returned **500** instead of 413. | `GlobalExceptionFilter` honours the 4xx status of non-`HttpException` errors (safe message only). | `http/inputs` |
| B-06 | No input validation: missing body, wrong content-type, non-string `planId`, hostile `adminId.toString` → **500**. | `planId` is validated as a string (service + plan lookup); the admin id no longer comes from the body. | `http/inputs` |
| B-07 | A non-string `adminId` was persisted as `approvedBy`. | Body `adminId` removed (see B-04). | `http/inputs` |
| B-08 | Changing the plan left the transaction on the old plan: Free → Pro paid **0**. | The plan change updates the transaction's plan, amount and currency. | `subscription/lifecycle` |
| B-09 | The old approval timeout could never fire for payments created as `SUCCESS`. | Receipt payments are created `PENDING` and stay pending until an admin decides. | `subscription/lifecycle` |
| B-10 | A non-JSON RabbitMQ message (or a synchronously throwing handler) escaped the consume callback: never acked/nacked, uncaught exception. | Parse and handler call run inside the promise chain → `nack`. | `integrations/clients` |
| B-11 | The billing consumer persisted unvalidated fields: an Invalid Date made every later read of the subscription 500; negative/object `tokenBalance`; bad `tier`/`planId`. | Strict event validation; malformed events are nacked, nothing is written. | `billing/events` |
| B-12 | An event `subscriptionId` operator object was applied to an arbitrary subscription. | Must be a 24-hex string. | `billing/events` |
| B-13 | Renewed/plan-changed events made DRAFT, PENDING and **REJECTED** subscriptions ACTIVE. | Only ACTIVE or EXPIRED subscriptions can be renewed / plan-changed. *(Assumes Billing only renews paid subscriptions; revisit if Billing is meant to be authoritative.)* | `billing/events` |
| B-14 / B-14b | Check-then-act idempotency with a non-unique index: concurrent duplicates all applied and recorded; events without `eventId` bypassed the guard. | Unique index on `eventId`; the id is **claimed first** (atomic insert) and released if applying fails; events without an id are refused. | `billing/events` |
| B-15 | `approve ∥ reject`: both returned 201 and the writes interleaved (subscription REJECTED while payment SUCCESS, or the reverse). | Atomic compare-and-set on the status (`transitionSubscriptionStatus`) **before** any side effect; the loser gets 400. | `concurrency/race` |
| B-16 | `approve ∥ approve`: two events, two pushes. | Same atomic claim. | `concurrency/race` |
| B-17 | `submit ∥ submit`: two payments, two uploads, two events. | DRAFT → PENDING is claimed atomically before upload/payment; rolled back if a later step fails. | `concurrency/race` |
| B-18 | A malformed plan catalogue (`null`, `null` entry, numeric `currency_code`) → **500** on every plan flow. | Each entry is validated; unusable entries are skipped with a warning. | `integrations/failures` |
| B-19 | A bad plan price (`"abc"`, negative, `"1e999"`, object) became the transaction amount. | The price must be a finite number ≥ 0, otherwise the plan is skipped. | `integrations/failures` |
| B-20 | Dual write: a failed cache delete or broker publish after the commit gave a 500 with the change committed, the event lost, and a stale copy allowing a second approval. | Cache invalidation is best-effort; a decision that cannot be completed (e.g. broker down) is **rolled back** (subscription, payment, transaction → PENDING) so the 500 is true and a retry succeeds with exactly one event. | `integrations/failures` |
| B-21 | The S3 key copied the client's filename extension (`?`, `#`, spaces, 300 chars); the URL was not encoded. | Only `.[a-z0-9]{1,8}` survives; the URL path is encoded. | `storage/receipt` |
| B-22 | No receipt validation (0-byte, HTML/PHP as jpg, exe MIME, corrupt PDF, no size limit). | Content check by magic bytes (`validateReceipt`): JPEG, PNG, WebP, HEIC/HEIF (brand-checked, so MP4/MOV video is refused), PDF (needs `%PDF-` and `%%EOF`) + 15 MB limit (multer `limits`, 413 before buffering). The declared MIME type and filename are **ignored** on purpose: phones send `application/octet-stream`, `image/jpg`, or a HEIC labelled JPEG, and the file is stored under the type and extension detected from its bytes. | `storage/receipt`, `storage/receipt-phone` |
| B-23 | A client-supplied `receiptUrl`/`receiptKey` moved the subscription to PENDING without an upload. | Only a server-side upload counts as a receipt; the fields were removed from the DTO. | `storage/receipt`, `subscription/lifecycle` |

### Behaviour changes to be aware of (deploy notes)

- **Admin routes require the `microservice_admin_token` header** equal to `MICROSERVICE_ADMIN_TOKEN` (see B-04), not a
  `user-context`. The customer billing gateway no longer serves admin routes or sends that header, so they are reached
  through the admin gateway only. `adminId` in request bodies is ignored, and `approvedBy` is not set.
- **`GET /transactions/:id` now needs a verified user and returns 403 for someone else's transaction.**
- **Receipts**: JPEG, PNG, WebP, HEIC/HEIF or PDF up to 15 MB, typed by content (not by the declared MIME type); `receiptUrl`/`receiptKey` form fields are no longer accepted.
- **`processed_billing_events.eventId` is now a unique index.** With `synchronize: true` TypeORM builds it on startup, which **fails if the
  collection already contains duplicate `eventId`s**; de-duplicate first.
- Payments are created `PENDING` (not `SUCCESS`) when a receipt is submitted. Existing `SUCCESS` payments of still-PENDING subscriptions
  will not be picked up by the timeout checker.
- **Residual risk (B-20)**: a *crash* of the process between the Mongo commit and the broker publish still loses the event. Closing that
  window needs a transactional outbox (new collection + relay worker, ideally Mongo transactions on a replica set); not done here.

## Known fuzz-testing limitations

| Status | Item |
|---|---|
| **Implemented** | All areas in the matrix above; deterministic seeds; replay; Docker/Linux run; CI workflow; type-check. |
| **Partially implemented** | **MongoDB** is simulated (`MemoryMongoRepository`) rather than a real server. It models operator matching, detached reads and last-writer-wins saves, but not indexes, unique-key errors, transactions or TypeORM's exact change detection. | **Partially implemented** | **Duplicate-key / validation errors from Mongo** are injected as generic write failures, not as real `E11000`s (there are no unique indexes to violate; see B-14). |
| **Partially implemented** | **Race fuzzing** drives the service layer directly and models I/O yields with a seeded scheduler. It finds ordering bugs reliably but cannot reproduce multi-process or multi-replica races (the timeout checker runs on every replica). |
| **Not currently testable** | **Event ordering semantics**: events carry no sequence number or version, so "out of order" has no defined correct result (a stale `expired` after a `renewed` wins as last-writer). The suite asserts only validity and no corruption. |
| **Not currently testable** | **Upload size limits / memory exhaustion**: `FileInterceptor('receipt')` has no limits (memory storage), which is itself a risk, but a size limit is a product decision, so no test asserts a number. Generated uploads are capped at 64 KB. |
| **Not currently testable** | **Pagination, sorting and filtering parameters** other than `?status=`: they do not exist. |
| **Not currently testable** | **Real broker behaviour** (redelivery, dead-letter exchange, prefetch): the real `RabbitMQService` is tested over a mocked `amqplib`. |
| **Requires architectural change** | A transactional outbox for the crash-between-commit-and-publish window (see B-20), request validation via DTO classes instead of ad-hoc checks. |
| **Requires a decision** | B-13 as fixed assumes Billing only renews paid subscriptions; `POST /subscriptions` still has no idempotency key (retries create new drafts; characterised in `idempotency.fuzz-spec.ts`); admin calls are identified by the shared `microservice_admin_token`, not a user (B-04), so `approvedBy` has no admin uuid. |
| **Environment** | `npm test`, `nest build` and `eslint` are broken under TypeScript 7 (ts-jest, Nest CLI and typescript-eslint need the TS 6 JavaScript API), and strict `npm ci`/`npm install` fail with ERESOLVE. All pre-existing; the fuzz suite works around them (`@swc/jest`, `tsc` type-check, `--legacy-peer-deps`). |

## Adding tests

- A new endpoint or event: add it to the relevant spec and, if it adds a rule, an invariant in `invariants.ts`.
- A confirmed defect: add a `knownBug('[B-xx] …')` test that asserts the **correct** behaviour. Check it with `npm run test:fuzz:known-bugs`
  that it fails *for the stated reason* (`it.failing` also passes on a harness mistake).
- Keep properties deterministic: take randomness from `fast-check` or the seeded `Scheduler`, never `Math.random()`, `Date.now()` or sleeps.
