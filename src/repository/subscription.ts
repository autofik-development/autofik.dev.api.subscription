import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ObjectId } from 'mongodb';
import {
  CreateSubscriptionInput,
  Subscription,
  SubscriptionEntity,
  UpdateSubscriptionInput,
} from '../domain/entities/subscription';
import { Repository } from 'typeorm';

@Injectable()
export class SubscriptionRepository {
  constructor(
    @InjectRepository(SubscriptionEntity)
    private readonly repository: Repository<SubscriptionEntity>,
  ) {}

  async findAll(): Promise<Subscription[]> {
    const subscriptions = await this.repository.find();
    return subscriptions.map((subscription) => this.toDomain(subscription));
  }

  async findById(id: string): Promise<Subscription | undefined> {
    const subscription = await this.repository.findOne({
      where: { id: new ObjectId(id) },
    });
    return subscription ? this.toDomain(subscription) : undefined;
  }

  async create(input: CreateSubscriptionInput): Promise<Subscription> {
    const subscription = this.repository.create({
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      plan: input.plan,
      status: input.status ?? 'active',
    });

    const savedSubscription = await this.repository.save(subscription);
    return this.toDomain(savedSubscription);
  }

  async update(
    id: string,
    input: UpdateSubscriptionInput,
  ): Promise<Subscription | undefined> {
    const subscription = await this.repository.findOne({
      where: { id: new ObjectId(id) },
    });

    if (!subscription) {
      return undefined;
    }

    const updatedSubscription = this.repository.merge(subscription, {
      ...subscription,
      ...input,
    });

    const savedSubscription = await this.repository.save(updatedSubscription);
    return this.toDomain(savedSubscription);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.repository.delete({ id: new ObjectId(id) });
    return Boolean(result.affected);
  }

  private toDomain(subscription: SubscriptionEntity): Subscription {
    return {
      id: subscription.id.toHexString(),
      customerName: subscription.customerName,
      customerEmail: subscription.customerEmail,
      plan: subscription.plan,
      status: subscription.status,
      createdAt: subscription.createdAt.toISOString(),
      updatedAt: subscription.updatedAt.toISOString(),
    };
  }
}
