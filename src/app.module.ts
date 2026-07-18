import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mongodbConfig } from './config/mongodbConfig';
import {
  AdminSubscriptionController,
  PaymentController,
  SubscriptionController,
} from './controller/subscription';
import { HealthController } from './controller/health';
import {
  PaymentTransactionEntity,
  SubscriptionEntity,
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
    ]),
    RedisModule,
  ],
  controllers: [
    SubscriptionController,
    PaymentController,
    AdminSubscriptionController,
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
