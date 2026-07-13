import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mongodbConfig } from './config/mongodbConfig';
import { SubscriptionController } from './controller/subscription';
import { SubscriptionEntity } from './entities/subscription';
import { RedisModule } from './utils/redis.module';
import { SubscriptionRepository } from './repository/subscription';
import { SubscriptionService } from './service/subscription';

@Module({
  imports: [
    TypeOrmModule.forRoot(mongodbConfig()),
    TypeOrmModule.forFeature([SubscriptionEntity]),
    RedisModule,
  ],
  controllers: [SubscriptionController],
  providers: [SubscriptionRepository, SubscriptionService],
})
export class AppModule {}
