import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mongodbConfig } from './config/mongodbConfig';
import {
  AdminSubscriptionController,
  PaymentController,
  PlanController,
  SubscriptionController,
  TransactionController,
} from './controller/subscription';
import { HealthController } from './controller/health';
import {
  PaymentTransactionEntity,
  SubscriptionEntity,
  TransactionEntity,
} from './entities/subscription';
import { RedisModule } from './utils/redis.module';
import { S3Service } from './utils/s3Utils';
import { SubscriptionRepository } from './repository/subscription';
import { MedusaPlanService } from './service/medusaPlan';
import { SubscriptionService } from './service/subscription';

@Module({
  imports: [
    TypeOrmModule.forRoot(mongodbConfig()),
    TypeOrmModule.forFeature([
      SubscriptionEntity,
      PaymentTransactionEntity,
      TransactionEntity,
    ]),
    RedisModule,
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
    MedusaPlanService,
    SubscriptionService,
    S3Service,
  ],
})
export class AppModule {}
