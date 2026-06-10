import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CreateSubscriptionInput,
  Subscription,
  UpdateSubscriptionInput,
} from '../domain/entities/subscription';

@Injectable()
export class SubscriptionRepository {
  private readonly subscriptions: Subscription[] = [];

  findAll(): Subscription[] {
    return [...this.subscriptions];
  }

  findById(id: string): Subscription | undefined {
    return this.subscriptions.find((subscription) => subscription.id === id);
  }

  create(input: CreateSubscriptionInput): Subscription {
    const now = new Date().toISOString();

    const subscription: Subscription = {
      id: randomUUID(),
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      plan: input.plan,
      status: input.status ?? 'active',
      createdAt: now,
      updatedAt: now,
    };

    this.subscriptions.push(subscription);

    return subscription;
  }

  update(id: string, input: UpdateSubscriptionInput): Subscription | undefined {
    const subscription = this.findById(id);

    if (!subscription) {
      return undefined;
    }

    const updatedSubscription: Subscription = {
      ...subscription,
      ...input,
      updatedAt: new Date().toISOString(),
    };

    const index = this.subscriptions.findIndex(
      (item) => item.id === subscription.id,
    );

    this.subscriptions[index] = updatedSubscription;

    return updatedSubscription;
  }

  delete(id: string): boolean {
    const index = this.subscriptions.findIndex((item) => item.id === id);

    if (index === -1) {
      return false;
    }

    this.subscriptions.splice(index, 1);
    return true;
  }
}
