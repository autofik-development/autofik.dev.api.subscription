import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mongodbConfig } from './config/mongodb.config';
import {
  AdminSubscriptionController,
  PlanController,
  SubscriptionController,
} from './controller/subscription.controller';
import { PaymentController } from './controller/payment.controller';
import { TransactionController } from './controller/transaction.controller';
import { HealthController } from './controller/health.controller';
import { SubscriptionEntity } from './entities/subscription.entity';
import { PaymentTransactionEntity } from './entities/payment.entity';
import { TransactionEntity } from './entities/transaction.entity';
import { ProcessedBillingEventEntity } from './entities/billing-event.entity';
import { RabbitMQModule } from './utils/rabbitmq.module';
import { RedisModule } from './utils/redis.module';
import { NotificationModule } from './utils/notification.module';
import { S3Service } from './utils/s3.service';
import { SubscriptionRepository } from './repository/subscription.repository';
import { PaymentRepository } from './repository/payment.repository';
import { TransactionRepository } from './repository/transaction.repository';
import { ProcessedBillingEventRepository } from './repository/billing-event.repository';
import { PlanService } from './service/plan.service';
import { SubscriptionService } from './service/subscription.service';
import { PaymentService } from './service/payment.service';
import { TransactionService } from './service/transaction.service';
import { BillingEventConsumer } from './consumer/billing-event.consumer';
import { MicroserviceTokenSdk } from './graphql/context/microservice-token-sdk';
import { AdminTokenMiddleware } from './middleware/admin-token.middleware';
import { AuthMiddleware } from './middleware/auth.middleware';
import { TelegramService } from './service/telegram.service';
import { ExactHeaderCaseMiddleware } from './middleware/headerRestrictionMiddleware';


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
    consumer.apply(ExactHeaderCaseMiddleware).forRoutes('*');
  }
}