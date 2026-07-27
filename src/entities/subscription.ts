import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  ObjectIdColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  BillingCycle,
  PaymentStatus,
  PlanTier,
  SubscriptionStatus,
  UserRole,
} from '../enum';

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
  qrImage?: string;
  deepLink?: string;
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

  @Column({ nullable: true })
  transactionHash?: string;

  @Column({ nullable: true })
  transactionId?: ObjectId;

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

@Entity('transactions')
export class TransactionEntity {
  @ObjectIdColumn()
  id!: ObjectId;

  @Column()
  subscriptionId!: ObjectId;

  @Column()
  userId!: string;

  @Column()
  planId!: string;

  @Column()
  amount!: number;

  @Column()
  currency!: string;

  @Column()
  status!: PaymentStatus;

  @Column({ nullable: true })
  transactionHash?: string;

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
  transactionHash?: string;
  transactionId?: string;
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

export interface Transaction {
  id: string;
  subscriptionId: string;
  userId: string;
  planId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  transactionHash?: string;
  paidAt?: string;
  createdAt: string;
}

export interface CreateSubscriptionInput {
  planId: string;
  userId?: string;
  role?: string;
}

export interface ChangeSubscriptionPlanInput {
  planId: string;
  userId?: string;
  role?: string;
}

export interface CreatePaymentInput {
  subscriptionId: string;
  userId?: string;
  role?: string;
  receiptUrl?: string;
  receiptKey?: string;
}

export interface RejectSubscriptionInput {
  reason: string;
  adminId?: string;
}

export interface ApproveSubscriptionInput {
  adminId?: string;
}
