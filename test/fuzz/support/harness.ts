import {
  Logger,
  Module,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { BillingEventConsumer } from '../../../src/consumer/billing-event.consumer';
import { HealthController } from '../../../src/controller/health.controller';
import { PaymentController } from '../../../src/controller/payment.controller';
import {
  AdminSubscriptionController,
  PlanController,
  SubscriptionController,
} from '../../../src/controller/subscription.controller';
import { TransactionController } from '../../../src/controller/transaction.controller';
import { MicroserviceTokenSdk } from '../../../src/graphql/context/microservice-token-sdk';
import { AdminTokenMiddleware } from '../../../src/middleware/admin-token.middleware';
import { AuthMiddleware } from '../../../src/middleware/auth.middleware';
import { ProcessedBillingEventRepository } from '../../../src/repository/billing-event.repository';
import { PaymentRepository } from '../../../src/repository/payment.repository';
import { SubscriptionRepository } from '../../../src/repository/subscription.repository';
import { TransactionRepository } from '../../../src/repository/transaction.repository';
import { PlanService } from '../../../src/service/plan.service';
import { PaymentService } from '../../../src/service/payment.service';
import { SubscriptionService } from '../../../src/service/subscription.service';
import { TransactionService } from '../../../src/service/transaction.service';
import { GlobalExceptionFilter } from '../../../src/utils/global-exception.filter';
import { OneSignalService } from '../../../src/utils/one-signal.service';
import { RabbitMQService } from '../../../src/utils/rabbitmq.service';
import { RedisService } from '../../../src/utils/redis.service';
import { TelegramService } from '../../../src/service/telegram.service';
import { S3Service } from '../../../src/utils/s3.service';
import {
  FakeOneSignal,
  FakeRabbit,
  FakeRedis,
  FakeS3,
  Faults,
  MemoryMongoRepository,
  Prng,
  Scheduler,
} from './fakes';
import { FUZZ } from './config';

export const BILLING_QUEUE = 'subscription.billing-events';

export interface TestUser {
  uuid: string;
  role: string;
}

/** Stable test identities. uuids are what the gateway puts in user-context. */
export const USERS = {
  mechanicA: { uuid: '11111111-1111-4111-8111-111111111111', role: 'MECHANIC' },
  mechanicB: { uuid: '22222222-2222-4222-8222-222222222222', role: 'MECHANIC' },
  garage: { uuid: '33333333-3333-4333-8333-333333333333', role: 'GARAGE' },
  admin: { uuid: '99999999-9999-4999-8999-999999999999', role: 'ADMIN' },
} satisfies Record<string, TestUser>;

export const validUserContext = (
  user: TestUser,
  overrides: Record<string, unknown> = {},
): string =>
  JSON.stringify({
    user: {
      uuid: user.uuid,
      userId: `legacy-${user.uuid.slice(0, 4)}`,
      role: user.role,
      otpVerify: true,
      profileVerify: true,
      TokenStatus: 'active',
      isLogout: false,
      ...overrides,
    },
  });

export const authHeaders = (user: TestUser): Record<string, string> => ({
  'user-context': validUserContext(user),
});

/** Smallest buffer the receipt validator accepts as a JPEG (magic bytes FF D8 FF). */
export const VALID_RECEIPT = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(32, 1),
]);

/**
 * Headers the gateway sends on the /admin/* routes: the shared
 * microservice_admin_token. An admin call carries no user-context -
 * there is no customer behind it.
 */
export const adminHeaders: Record<string, string> = {
  microservice_admin_token: String(process.env.MICROSERVICE_ADMIN_TOKEN),
};

/* --------------------------- Plan service stub ---------------------------- */

export const DEFAULT_PLANS = [
  {
    id: 'plan_mech_free',
    key: 'mechanic-free',
    name: 'Mechanic Free',
    price: 0,
    currency_code: 'usd',
    billing_cycle: 'monthly',
    role: 'MECHANIC',
    tier: 'free',
  },
  {
    id: 'plan_mech_pro',
    key: 'mechanic-pro',
    name: 'Mechanic Pro',
    price: 99,
    currency_code: 'usd',
    billing_cycle: 'yearly',
    role: 'MECHANIC',
    tier: 'pro',
    yearly_tokens: 1200,
    qr_image: 'https://qr.fuzz.invalid/pro.png',
  },
  {
    id: 'plan_mech_std',
    key: 'mechanic-standard',
    name: 'Mechanic Standard',
    price: 29.5,
    currency_code: 'usd',
    billing_cycle: 'monthly',
    role: 'MECHANIC',
    tier: 'standard',
    metadata: { token_credit: 100 },
  },
  {
    id: 'plan_garage_pro',
    key: 'garage-pro',
    name: 'Garage Pro',
    price: 199,
    currency_code: 'usd',
    billing_cycle: 'yearly',
    role: 'GARAGE',
    tier: 'pro',
    yearly_tokens: 5000,
  },
];

export type PlanServiceMode =
  | { kind: 'ok'; body?: unknown }
  | { kind: 'status'; status: number; body?: unknown }
  | { kind: 'throw' }
  | { kind: 'raw'; status: number; text: string };

export class PlanServiceStub {
  plans: unknown[] = DEFAULT_PLANS;
  mode: PlanServiceMode = { kind: 'ok' };
  calls = 0;
  /** What the service sent: the URL and its X-Service-Key header. */
  requests: Array<{ url: string; serviceKey: string | undefined }> = [];

  reset(): void {
    this.plans = DEFAULT_PLANS;
    this.mode = { kind: 'ok' };
    this.calls = 0;
    this.requests = [];
  }

  readonly fetch = async (
    url: string | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    this.calls += 1;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    this.requests.push({
      url: String(url),
      serviceKey: headers['X-Service-Key'],
    });
    const mode = this.mode;

    switch (mode.kind) {
      case 'throw':
        throw new TypeError('fetch failed (injected)');
      case 'raw':
        return new Response(mode.text, { status: mode.status });
      case 'status':
        return new Response(JSON.stringify(mode.body ?? {}), {
          status: mode.status,
        });
      default:
        return new Response(
          JSON.stringify(mode.body ?? { plans: this.plans }),
          { status: 200 },
        );
    }
  };
}

/* -------------------------------- Harness --------------------------------- */

export const CONTROLLERS = [
  PlanController,
  SubscriptionController,
  PaymentController,
  AdminSubscriptionController,
  TransactionController,
  HealthController,
];

export const PROVIDER_CLASSES = [
  SubscriptionService,
  PaymentService,
  TransactionService,
  PlanService,
  MicroserviceTokenSdk,
  BillingEventConsumer,
];

export interface Harness {
  app: INestApplication;
  http: () => {
    get: (path: string) => request.Test;
    post: (path: string) => request.Test;
    patch: (path: string) => request.Test;
    put: (path: string) => request.Test;
    delete: (path: string) => request.Test;
  };
  subs: MemoryMongoRepository;
  payments: MemoryMongoRepository;
  transactions: MemoryMongoRepository;
  processedEvents: MemoryMongoRepository;
  redis: FakeRedis;
  rabbit: FakeRabbit;
  s3: FakeS3;
  oneSignal: FakeOneSignal;
  planApi: PlanServiceStub;
  faults: Faults;
  scheduler: Scheduler;
  subscriptionService: SubscriptionService;
  paymentService: PaymentService;
  /** Clears all state and re-seeds the interleaving schedule. */
  reset: (seed?: number, maxHops?: number) => void;
  close: () => Promise<void>;
}

/**
 * Boots the *real* controllers, AuthMiddleware wiring, services, repositories
 * and exception filter. Only the leaf infrastructure is replaced: the Mongo
 * driver (MemoryMongoRepository), Redis, RabbitMQ, S3, OneSignal and the
 * outbound plan service `fetch`. No test ever touches a real network resource.
 */
export async function createHarness(): Promise<Harness> {
  Logger.overrideLogger(false);

  const faults = new Faults();
  const scheduler = new Scheduler(new Prng(FUZZ.seed));
  const clock = () => new Date();

  const subs = new MemoryMongoRepository(
    'subscriptions',
    scheduler,
    faults,
    clock,
    true,
  );
  const payments = new MemoryMongoRepository(
    'payments',
    scheduler,
    faults,
    clock,
  );
  const transactions = new MemoryMongoRepository(
    'transactions',
    scheduler,
    faults,
    clock,
  );
  const processedEvents = new MemoryMongoRepository(
    'processed_billing_events',
    scheduler,
    faults,
    clock,
    false,
    ['eventId'], // mirrors the unique index on ProcessedBillingEventEntity.eventId
  );
  const redis = new FakeRedis(scheduler, faults);
  const rabbit = new FakeRabbit(faults);
  const s3 = new FakeS3(faults);
  const oneSignal = new FakeOneSignal();
  const planApi = new PlanServiceStub();

  jest.spyOn(globalThis, 'fetch').mockImplementation(planApi.fetch as never);

  // The REAL repositories run on top of the in-memory Mongo stand-in.
  const as = <T>(value: unknown): T => value as T;
  const providers = [
    ...PROVIDER_CLASSES,
    {
      provide: SubscriptionRepository,
      useValue: new SubscriptionRepository(as(subs)),
    },
    {
      provide: PaymentRepository,
      useValue: new PaymentRepository(as(payments)),
    },
    {
      provide: TransactionRepository,
      useValue: new TransactionRepository(as(transactions)),
    },
    {
      provide: ProcessedBillingEventRepository,
      useValue: new ProcessedBillingEventRepository(as(processedEvents)),
    },
    { provide: RedisService, useValue: redis },
    { provide: RabbitMQService, useValue: rabbit },
    { provide: S3Service, useValue: s3 },
    { provide: OneSignalService, useValue: oneSignal },
    // Outbound admin alert on a new payment: never reach Telegram in a test.
    {
      provide: TelegramService,
      useValue: { notifyPayment: () => Promise.resolve() },
    },
  ];

  // Mirrors AppModule.configure(); see the wiring-parity spec.
  @Module({ controllers: CONTROLLERS, providers })
  class FuzzAppModule implements NestModule {
    configure(consumer: MiddlewareConsumer): void {
      consumer
        .apply(AuthMiddleware)
        .forRoutes(
          SubscriptionController,
          PaymentController,
          TransactionController,
        );
      consumer
        .apply(AdminTokenMiddleware)
        .forRoutes(AdminSubscriptionController);
    }
  }

  const moduleRef = await Test.createTestingModule({
    imports: [FuzzAppModule],
  }).compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();

  // Listen ONCE and reuse sockets. supertest's default (a fresh listen + fresh
  // TCP connection per request) exhausts the OS ephemeral-port range after a
  // few thousand requests (EADDRINUSE), which high FUZZ_NUM_RUNS reaches.
  await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
  const verbs = {
    get: (path: string) => request(baseUrl).get(path).agent(agent),
    post: (path: string) => request(baseUrl).post(path).agent(agent),
    patch: (path: string) => request(baseUrl).patch(path).agent(agent),
    put: (path: string) => request(baseUrl).put(path).agent(agent),
    delete: (path: string) => request(baseUrl).delete(path).agent(agent),
  };

  const all = [subs, payments, transactions, processedEvents];

  return {
    app,
    http: () => verbs,
    subs,
    payments,
    transactions,
    processedEvents,
    redis,
    rabbit,
    s3,
    oneSignal,
    planApi,
    faults,
    scheduler,
    subscriptionService: moduleRef.get(SubscriptionService),
    paymentService: moduleRef.get(PaymentService),
    reset(seed = FUZZ.seed, maxHops = 3) {
      all.forEach((repo) => repo.reset());
      redis.reset();
      rabbit.reset();
      s3.reset();
      oneSignal.reset();
      planApi.reset();
      faults.reset();
      scheduler.reseed(seed);
      scheduler.maxHops = maxHops;
    },
    async close() {
      jest.restoreAllMocks();
      agent.destroy();
      await app.close();
    },
  };
}
