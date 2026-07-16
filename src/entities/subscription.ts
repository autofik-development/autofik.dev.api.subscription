import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  ObjectIdColumn,
  UpdateDateColumn,
} from 'typeorm';

export type UserRole = 'GARAGE' | 'MECHANIC' | 'CUSTOM';
export type PlanTier = 'FREE' | 'STARTER' | 'STANDARD' | 'PRO';
export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type SubscriptionStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REJECTED';
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';

export interface CurrentUser {
  id: string;
  role: UserRole;
}

export interface PlanFeature {
  id?: string;
  planId?: string;
  feature: string;
  displayOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface Plan {
  id: string;
  key?: string;
  slug?: string;
  name: string;
  tier: PlanTier;
  userRole?: UserRole;
  description?: string;
  price: number;
  currency?: string;
  tokenCredit?: number;
  billingCycle: BillingCycle;
  features: PlanFeature[];
  createdAt?: string;
  updatedAt?: string;
}

@Entity('subscriptions')
export class SubscriptionEntity {
  @ObjectIdColumn()
  id!: ObjectId;

  @Column()
  userId!: string;

  @Column()
  planId!: string;

  @Column({ nullable: true })
  approvedBy?: string;

  @Column({ nullable: true })
  approvedAt?: Date;

  @Column()
  userRole!: UserRole;

  @Column()
  tier!: PlanTier;

  @Column()
  status!: SubscriptionStatus;

  @Column({ nullable: true })
  tokenBalance?: number;

  @Column({ nullable: true })
  rejectionReason?: string;

  @Column({ nullable: true })
  startAt?: Date;

  @Column({ nullable: true })
  expAt?: Date;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}

@Entity('payment_transactions')
export class PaymentTransactionEntity {
  @ObjectIdColumn()
  id!: ObjectId;

  @Column()
  subscriptionId!: ObjectId;

  @Column()
  userId!: string;

  @Column()
  amount!: number;

  @Column()
  currency!: string;

  @Column({ nullable: true })
  transactionHash?: string;

  @Column({ nullable: true })
  receiptUrl?: string;

  @Column({ nullable: true })
  receiptKey?: string;

  @Column()
  status!: PaymentStatus;

  @Column({ nullable: true })
  paidAt?: Date;

  @CreateDateColumn()
  createdAt!: Date;
}

export interface Subscription {
  id: string;
  userId: string;
  planId: string;
  approvedBy?: string;
  approvedAt?: string;
  userRole: UserRole;
  tier: PlanTier;
  status: SubscriptionStatus;
  tokenBalance?: number;
  rejectionReason?: string;
  startAt?: string;
  expAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentTransaction {
  id: string;
  subscriptionId: string;
  userId: string;
  amount: number;
  currency: string;
  transactionHash?: string;
  receiptUrl?: string;
  receiptKey?: string;
  status: PaymentStatus;
  paidAt?: string;
  createdAt: string;
}

export interface CreateSubscriptionInput {
  planId: string;
}

export interface ChangeSubscriptionPlanInput {
  planId: string;
}

export interface CreatePaymentInput {
  subscriptionId: string;
  receiptUrl?: string;
  receiptKey?: string;
  transactionHash?: string;
  amount?: number;
  currency?: string;
}

export interface RejectSubscriptionInput {
  reason: string;
}
