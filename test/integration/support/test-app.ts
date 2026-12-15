import {
  Logger,
  Module,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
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
import { PaymentService } from '../../../src/service/payment.service';
import { PlanService } from '../../../src/service/plan.service';
import { SubscriptionService } from '../../../src/service/subscription.service';
import { TelegramService } from '../../../src/service/telegram.service';
import { TransactionService } from '../../../src/service/transaction.service';
import { GlobalExceptionFilter } from '../../../src/utils/global-exception.filter';
import { OneSignalService } from '../../../src/utils/one-signal.service';
import { RabbitMQService } from '../../../src/utils/rabbitmq.service';
import { RedisService } from '../../../src/utils/redis.service';
import { S3Service } from '../../../src/utils/s3.service';
import {
  InMemoryMongoRepository,
  InMemoryOneSignalService,
  InMemoryRabbitMQService,
  InMemoryRedisService,
  InMemoryS3Service,
  InMemoryTelegramService,
  PlanCatalogStub,
} from './in-memory-stores';

export const INTEGRATION_USERS = {
  mechanicA: { uuid: '11111111-1111-4111-8111-111111111111', role: 'MECHANIC' },
  mechanicB: { uuid: '22222222-2222-4222-8222-222222222222', role: 'MECHANIC' },
  customerUser: { uuid: '33333333-3333-4333-8333-333333333333', role: 'user' },
  garage: {
    uuid: '44444444-4444-4444-8444-444444444444',
    role: 'single-garage',
  },
} as const;

export const VALID_JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(32, 1),
]);

export const VALID_PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(24, 2),
]);

export const VALID_PDF_BYTES = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n',
);

export const userHeaders = (
  user: { uuid: string; role: string },
  overrides: Record<string, unknown> = {},
): Record<string, string> => ({
  'user-context': JSON.stringify({
    user: {
      uuid: user.uuid,
      userId: `uid-${user.uuid.slice(0, 4)}`,
      role: user.role,
      otpVerify: true,
      profileVerify: true,
      TokenStatus: 'success',
      isLogout: false,
      ...overrides,
    },
  }),
});

export const adminHeaders = (): Record<string, string> => ({
  microservice_admin_token: String(process.env.MICROSERVICE_ADMIN_TOKEN),
});

export interface IntegrationContext {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  subs: InMemoryMongoRepository;
  payments: InMemoryMongoRepository;
  transactions: InMemoryMongoRepository;
  processedEvents: InMemoryMongoRepository;
  redis: InMemoryRedisService;
  rabbit: InMemoryRabbitMQService;
  s3: InMemoryS3Service;
  oneSignal: InMemoryOneSignalService;
  telegram: InMemoryTelegramService;
  planApi: PlanCatalogStub;
  paymentService: PaymentService;
  planService: PlanService;
  reset: () => void;
  close: () => Promise<void>;
}

export async function createIntegrationApp(): Promise<IntegrationContext> {
  Logger.overrideLogger(false);

  const subs = new InMemoryMongoRepository(true);
  const payments = new InMemoryMongoRepository(false);
  const transactions = new InMemoryMongoRepository(false);
  const processedEvents = new InMemoryMongoRepository(false, ['eventId']);
  const redis = new InMemoryRedisService();
  const rabbit = new InMemoryRabbitMQService();
  const s3 = new InMemoryS3Service();
  const oneSignal = new InMemoryOneSignalService();
  const telegram = new InMemoryTelegramService();
  const planApi = new PlanCatalogStub();

  const fetchSpy = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(planApi.fetch);

  const as = <T>(value: unknown): T => value as T;

  @Module({
    controllers: [
      PlanController,
      SubscriptionController,
      PaymentController,
      AdminSubscriptionController,
      TransactionController,
      HealthController,
    ],
    providers: [
      SubscriptionService,
      PaymentService,
      TransactionService,
      PlanService,
      MicroserviceTokenSdk,
      BillingEventConsumer,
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
      { provide: TelegramService, useValue: telegram },
    ],
  })
  class IntegrationTestModule implements NestModule {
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
    imports: [IntegrationTestModule],
  }).compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();

  const server = app.getHttpServer() as Parameters<typeof request>[0];

  return {
    app,
    http: () => request(server),
    subs,
    payments,
    transactions,
    processedEvents,
    redis,
    rabbit,
    s3,
    oneSignal,
    telegram,
    planApi,
    paymentService: moduleRef.get(PaymentService),
    planService: moduleRef.get(PlanService),
    reset() {
      subs.reset();
      payments.reset();
      transactions.reset();
      processedEvents.reset();
      redis.reset();
      rabbit.reset();
      s3.reset();
      oneSignal.reset();
      telegram.reset();
      planApi.reset();
    },
    async close() {
      fetchSpy.mockRestore();
      await app.close();
    },
  };
}
