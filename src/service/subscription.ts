import { Injectable, NotFoundException } from '@nestjs/common';
import {
  CreateSubscriptionInput,
  Subscription,
  UpdateSubscriptionInput,
} from '../entities/subscription';
import { RedisService } from '../redis/redis.service';
import { SubscriptionRepository } from '../repository/subscription';

const CACHE_TTL_SECONDS = 60;

@Injectable()
export class SubscriptionService {
  constructor(
    private readonly subscriptionRepository: SubscriptionRepository,
    private readonly redisService: RedisService,
  ) {}

  async create(input: CreateSubscriptionInput): Promise<Subscription> {
    return this.subscriptionRepository.create(input);
  }

  async findAll(): Promise<Subscription[]> {
    return this.subscriptionRepository.findAll();
  }

  async findOne(id: string): Promise<Subscription> {
    const cached = await this.redisService.get<Subscription>(this.cacheKey(id));
    if (cached) {
      return cached;
    }

    const subscription = await this.subscriptionRepository.findById(id);

    if (!subscription) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    await this.redisService.set(
      this.cacheKey(id),
      subscription,
      CACHE_TTL_SECONDS,
    );

    return subscription;
  }

  async update(id: string, input: UpdateSubscriptionInput): Promise<Subscription> {
    const subscription = await this.subscriptionRepository.update(id, input);

    if (!subscription) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    await this.redisService.set(
      this.cacheKey(id),
      subscription,
      CACHE_TTL_SECONDS,
    );

    return subscription;
  }

  async remove(id: string): Promise<{ message: string }> {
    const removed = await this.subscriptionRepository.delete(id);

    if (!removed) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    await this.redisService.del(this.cacheKey(id));

    return { message: 'Subscription deleted successfully' };
  }

  private cacheKey(id: string): string {
    return `subscription:${id}`;
  }
}
