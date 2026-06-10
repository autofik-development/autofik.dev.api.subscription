import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { postgresConfig } from './config/postgresConfig';
import { SubscriptionController } from './controller/subscription';
import { SubscriptionEntity } from './domain/entities/subscription';
import { SubscriptionRepository } from './repository/subscription';
import { SubscriptionService } from './service/subscription';

@Module({
  imports: [TypeOrmModule.forRoot(postgresConfig()), TypeOrmModule.forFeature([SubscriptionEntity])],
  controllers: [SubscriptionController],
  providers: [SubscriptionRepository, SubscriptionService],
})
export class AppModule {}
