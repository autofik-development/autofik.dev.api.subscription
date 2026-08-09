import { Module } from '@nestjs/common';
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
import { RabbitMQModule } from './utils/rabbitmq.module';
import { RedisModule } from './utils/redis.module';
import { S3Service } from './utils/s3Utils';
import { SubscriptionRepository } from './repository/subscription';
import { PaymentRepository } from './repository/payment';
import { TransactionRepository } from './repository/transaction';
import { MedusaPlanService } from './service/medusaPlan';
import { SubscriptionService } from './service/subscription';
import { PaymentService } from './service/payment';
import { TransactionService } from './service/transaction';


// Payment approval subscription and timeout handling are now owned by PaymentService.

@Module({
  imports: [
    TypeOrmModule.forRoot(mongodbConfig()),
    TypeOrmModule.forFeature([
      SubscriptionEntity,
      PaymentTransactionEntity,
      TransactionEntity,
    ]),
    RedisModule,
    RabbitMQModule,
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
    MedusaPlanService,
    SubscriptionService,
    PaymentService,
    TransactionService,
    S3Service,
  ],
})
export class AppModule {}
