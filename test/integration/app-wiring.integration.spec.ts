jest.mock('@nestjs/config', () => ({
  ConfigModule: {
    forRoot: jest.fn(() => ({ module: class MockConfigModule {} })),
  },
}));

import { AppModule } from '../../src/app.module';
import { HealthController } from '../../src/controller/health.controller';
import { PaymentController } from '../../src/controller/payment.controller';
import {
  AdminSubscriptionController,
  PlanController,
  SubscriptionController,
} from '../../src/controller/subscription.controller';
import { TransactionController } from '../../src/controller/transaction.controller';
import { AdminTokenMiddleware } from '../../src/middleware/admin-token.middleware';
import { AuthMiddleware } from '../../src/middleware/auth.middleware';
import { BillingEventConsumer } from '../../src/consumer/billing-event.consumer';
import { PaymentService } from '../../src/service/payment.service';
import { PlanService } from '../../src/service/plan.service';
import { SubscriptionService } from '../../src/service/subscription.service';
import { TransactionService } from '../../src/service/transaction.service';
import {
  createIntegrationApp,
  type IntegrationContext,
} from './support/test-app';

describe('AppModule wiring & health integration', () => {
  let ctx: IntegrationContext;

  beforeAll(async () => {
    ctx = await createIntegrationApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('registers all expected controllers and core providers on AppModule', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      AppModule,
    ) as unknown[];
    const providers = Reflect.getMetadata('providers', AppModule) as unknown[];

    expect(new Set(controllers)).toEqual(
      new Set([
        PlanController,
        SubscriptionController,
        PaymentController,
        AdminSubscriptionController,
        TransactionController,
        HealthController,
      ]),
    );

    for (const provider of [
      SubscriptionService,
      PaymentService,
      TransactionService,
      PlanService,
      BillingEventConsumer,
    ]) {
      expect(providers).toContain(provider);
    }
  });

  it('applies AuthMiddleware and AdminTokenMiddleware to their respective controllers', () => {
    const forRoutes = jest.fn();
    const apply = jest.fn().mockReturnValue({ forRoutes });

    new AppModule().configure({ apply });

    expect(apply).toHaveBeenCalledWith(AuthMiddleware);
    expect(forRoutes).toHaveBeenCalledWith(
      SubscriptionController,
      PaymentController,
      TransactionController,
    );
    expect(apply).toHaveBeenCalledWith(AdminTokenMiddleware);
    expect(forRoutes).toHaveBeenCalledWith(AdminSubscriptionController);
  });

  it('GET /health returns 200 OK envelope without authentication', async () => {
    const res = await ctx.http().get('/health').expect(200);
    expect(res.body).toEqual({
      status: 'success',
      message: 'Health check successful',
      code: 'HEALTH_CHECK_SUCCESS',
      data: { status: 'ok' },
    });
  });
});
