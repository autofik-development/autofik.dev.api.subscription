import type * as nestTypeorm from '@nestjs/typeorm';

jest.mock('@nestjs/config', () => ({
  ConfigModule: {
    forRoot: jest.fn(() => ({ module: class MockConfigModule {} })),
  },
}));

jest.mock('@nestjs/typeorm', () => {
  const actual = jest.requireActual<typeof nestTypeorm>('@nestjs/typeorm');
  return {
    ...actual,
    TypeOrmModule: {
      forRoot: jest.fn(() => ({ module: class MockTypeOrmRootModule {} })),
      forFeature: jest.fn((entities: Array<new () => unknown> = []) => ({
        module: class MockTypeOrmFeatureModule {},
        providers: entities.map((entity) => ({
          provide: actual.getRepositoryToken(entity),
          useValue: {},
        })),
        exports: entities.map((entity) => actual.getRepositoryToken(entity)),
      })),
    },
  };
});

import { Logger, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { AppModule } from '../../../src/app.module';
import { ProcessedBillingEventEntity } from '../../../src/entities/billing-event.entity';
import { PaymentTransactionEntity } from '../../../src/entities/payment.entity';
import { SubscriptionEntity } from '../../../src/entities/subscription.entity';
import { TransactionEntity } from '../../../src/entities/transaction.entity';
import { PaymentService } from '../../../src/service/payment.service';
import { PlanService } from '../../../src/service/plan.service';
import { TelegramService } from '../../../src/service/telegram.service';
import { AppLogger } from '../../../src/utils/app.logger';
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
} from '../../integration/support/in-memory-stores';

export interface E2eContext {
  app: INestApplication;
  baseUrl: string;
  http: () => {
    get: (path: string) => request.Test;
    post: (path: string) => request.Test;
    patch: (path: string) => request.Test;
  };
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

export async function createE2eApp(): Promise<E2eContext> {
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

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(getRepositoryToken(SubscriptionEntity))
    .useValue(subs)
    .overrideProvider(getRepositoryToken(PaymentTransactionEntity))
    .useValue(payments)
    .overrideProvider(getRepositoryToken(TransactionEntity))
    .useValue(transactions)
    .overrideProvider(getRepositoryToken(ProcessedBillingEventEntity))
    .useValue(processedEvents)
    .overrideProvider(RedisService)
    .useValue(redis)
    .overrideProvider(RabbitMQService)
    .useValue(rabbit)
    .overrideProvider(S3Service)
    .useValue(s3)
    .overrideProvider(OneSignalService)
    .useValue(oneSignal)
    .overrideProvider(TelegramService)
    .useValue(telegram)
    .compile();

  const app = moduleRef.createNestApplication({
    logger: new AppLogger(),
  });
  app.useGlobalFilters(new GlobalExceptionFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Autofik Subscription API')
    .setDescription('Subscription, payment, and admin endpoints')
    .setVersion('1.0')
    .build();
  const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api-docs', app, swaggerDocument);

  await app.init();
  await app.listen(0, '127.0.0.1');

  const server = app.getHttpServer() as http.Server;
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });

  return {
    app,
    baseUrl,
    http: () => ({
      get: (path: string) => request(baseUrl).get(path).agent(agent),
      post: (path: string) => request(baseUrl).post(path).agent(agent),
      patch: (path: string) => request(baseUrl).patch(path).agent(agent),
    }),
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
      agent.destroy();
      await app.close();
    },
  };
}
