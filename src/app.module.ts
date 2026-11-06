import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mongodbConfig } from './config/mongodbConfig';
import {
  AdminSubscriptionController,
  PlanController,
  SubscriptionController,
} from './controller/subscription';
import { PaymentController } from './controller/payment';
import { TransactionController } from './controller/transaction';
import { HealthController } from './controller/health';
import { SubscriptionEntity } from './entities/subscription';
import { PaymentTransactionEntity } from './entities/payment';
import { TransactionEntity } from './entities/transaction';
import { ProcessedBillingEventEntity } from './entities/billingEvent';
import { RabbitMQModule } from './utils/rabbitmq.module';
import { RedisModule } from './utils/redis.module';
import { NotificationModule } from './utils/notification.module';
import { S3Service } from './utils/s3Utils';
import { SubscriptionRepository } from './repository/subscription';
import { PaymentRepository } from './repository/payment';
import { TransactionRepository } from './repository/transaction';
import { ProcessedBillingEventRepository } from './repository/billingEvent';
import { PlanService } from './service/plan';
import { SubscriptionService } from './service/subscription';
import { PaymentService } from './service/payment';
import { TransactionService } from './service/transaction';
import { BillingEventConsumer } from './consumer/billingEvent';
import { MicroserviceTokenSdk } from './graphql/context/microserviceTokenSdk';
import { AdminTokenMiddleware } from './middleware/adminTokenMiddleware';
import { AuthMiddleware } from './middleware/authMiddleware';
import { TelegramService } from './service/telegrambot';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRoot(mongodbConfig()),
    TypeOrmModule.forFeature([
      SubscriptionEntity,
      PaymentTransactionEntity,
      TransactionEntity,
      ProcessedBillingEventEntity,
    ]),
    RedisModule,
    RabbitMQModule,
    NotificationModule,
  ],
  controllers: [
    PlanController,
    SubscriptionController,
    PaymentController,
    AdminSubscriptionController,
    TransactionController,
    HealthController,
  ],
  providers: [
    SubscriptionRepository,
    PaymentRepository,
    TransactionRepository,
    ProcessedBillingEventRepository,
    PlanService,
    SubscriptionService,
    MicroserviceTokenSdk,
    PaymentService,
    TransactionService,
    BillingEventConsumer,
    S3Service,
    TelegramService,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(AuthMiddleware)
      .forRoutes(
        SubscriptionController,
        PaymentController,
        TransactionController,
      );
    consumer.apply(AdminTokenMiddleware).forRoutes(AdminSubscriptionController);
  }
}