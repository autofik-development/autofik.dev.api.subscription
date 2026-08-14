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
  PlanTier,
  RejectionReason,
  SubscriptionState,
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

  @Column()
  state!: SubscriptionState;

  @Column({ nullable: true })
  tokenBalance?: number;

  @Column({ nullable: true })
  rejectionReason?: RejectionReason;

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

export interface Subscription {
  id: string;
  userId: string;
  planId: string;
  approvedBy?: string;
  approvedAt?: string;
  userRole: UserRole;
  tier: PlanTier;
  status: SubscriptionStatus;
  /** Microservice lifecycle state — tracks the end-to-end flow independently of status. */
  state: SubscriptionState;
  tokenBalance?: number;
  rejectionReason?: RejectionReason;
  startAt?: string;
  expAt?: string;
  transactionHash?: string;
  transactionId?: string;
  createdAt: string;
  updatedAt: string;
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

export interface RejectSubscriptionInput {
  reason: RejectionReason;
  adminId?: string;
}

export interface ApproveSubscriptionInput {
  adminId?: string;
}
