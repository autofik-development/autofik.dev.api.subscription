import { ObjectId } from 'mongodb';
import {
  Column,
  Entity,
  Index,
  ObjectIdColumn,
} from 'typeorm';
import type {
  PlanTier,
  RejectionReason,
  SubscriptionState,
  SubscriptionStatus,
  UserRole,
} from '../enum';

@Entity('subscriptions')
@Index(['userId', 'createdAtMs', 'createdAt'])
@Index(['status', 'createdAtMs', 'createdAt'])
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
  approvedAt?: string | Date;

  @Column({ nullable: true })
  approvedAtMs?: number;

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

  /** When Billing computed the stored tokenBalance (cut time or approval time). */
  @Column({ nullable: true })
  tokenBalanceAt?: string | Date;

  @Column({ nullable: true })
  tokenBalanceAtMs?: number;

  /** The billing whose cut set tokenBalance; null after a renewal / plan change. */
  @Column({ nullable: true })
  tokenBalanceBillingId?: string | null;

  @Column({ nullable: true })
  rejectionReason?: RejectionReason;

  @Column({ nullable: true })
  startAt?: string | Date;

  @Column({ nullable: true })
  startAtMs?: number;

  @Column({ nullable: true })
  expAt?: string | Date;

  @Column({ nullable: true })
  expAtMs?: number;

  @Column({ nullable: true })
  transactionHash?: string;

  @Column({ nullable: true })
  transactionId?: ObjectId;

  @Column()
  createdAt!: string | Date;

  @Column({ nullable: true })
  createdAtMs?: number;

  @Column()
  updatedAt!: string | Date;

  @Column({ nullable: true })
  updatedAtMs?: number;
}
