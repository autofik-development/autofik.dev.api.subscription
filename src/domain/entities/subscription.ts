import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type SubscriptionStatus = 'active' | 'inactive' | 'canceled';

@Entity('subscriptions')
export class SubscriptionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  customerName!: string;

  @Column()
  customerEmail!: string;

  @Column()
  plan!: string;

  @Column({ default: 'active' })
  status!: SubscriptionStatus;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}

export interface Subscription {
  id: string;
  customerName: string;
  customerEmail: string;
  plan: string;
  status: SubscriptionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSubscriptionInput {
  customerName: string;
  customerEmail: string;
  plan: string;
  status?: SubscriptionStatus;
}

export interface UpdateSubscriptionInput {
  customerName?: string;
  customerEmail?: string;
  plan?: string;
  status?: SubscriptionStatus;
}
