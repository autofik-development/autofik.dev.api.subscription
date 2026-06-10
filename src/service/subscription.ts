import { Injectable, NotFoundException } from '@nestjs/common';
import {
  CreateSubscriptionInput,
  Subscription,
  UpdateSubscriptionInput,
} from '../domain/entities/subscription';
import { SubscriptionRepository } from '../repository/subscription';

@Injectable()
export class SubscriptionService {
  constructor(private readonly subscriptionRepository: SubscriptionRepository) {}

  async create(input: CreateSubscriptionInput): Promise<Subscription> {
    return this.subscriptionRepository.create(input);
  }

  async findAll(): Promise<Subscription[]> {
    return this.subscriptionRepository.findAll();
  }

  async findOne(id: string): Promise<Subscription> {
    const subscription = await this.subscriptionRepository.findById(id);

    if (!subscription) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    return subscription;
  }

  async update(id: string, input: UpdateSubscriptionInput): Promise<Subscription> {
    const subscription = await this.subscriptionRepository.update(id, input);

    if (!subscription) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    return subscription;
  }

  async remove(id: string): Promise<{ message: string }> {
    const removed = await this.subscriptionRepository.delete(id);

    if (!removed) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    return { message: 'Subscription deleted successfully' };
  }
}
