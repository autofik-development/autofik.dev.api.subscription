import { Module } from '@nestjs/common';
import { SubscriptionController } from './controller/subscription';
import { SubscriptionRepository } from './repository/subscription';
import { SubscriptionService } from './service/subscription';

@Module({
  controllers: [SubscriptionController],
  providers: [SubscriptionRepository, SubscriptionService],
})
export class AppModule {}
