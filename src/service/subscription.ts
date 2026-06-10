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

  create(input: CreateSubscriptionInput): Subscription {
    return this.subscriptionRepository.create(input);
  }

  findAll(): Subscription[] {
    return this.subscriptionRepository.findAll();
  }

  findOne(id: string): Subscription {
    const subscription = this.subscriptionRepository.findById(id);

    if (!subscription) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    return subscription;
  }

  update(id: string, input: UpdateSubscriptionInput): Subscription {
    const subscription = this.subscriptionRepository.update(id, input);

    if (!subscription) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    return subscription;
  }

  remove(id: string): { message: string } {
    const removed = this.subscriptionRepository.delete(id);

    if (!removed) {
      throw new NotFoundException(`Subscription with id ${id} not found`);
    }

    return { message: 'Subscription deleted successfully' };
  }
}
