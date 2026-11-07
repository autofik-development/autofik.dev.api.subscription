import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ObjectIdColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  PlanTier,
  RejectionReason,
  SubscriptionState,
  SubscriptionStatus,
  UserRole,
} from '../enum';

@Entity('subscriptions')
@Index(['userId', 'createdAt'])
@Index(['status', 'createdAt'])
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

  /** When Billing computed the stored tokenBalance (cut time or approval time). */
  @Column({ nullable: true })
  tokenBalanceAt?: Date;

  /** The billing whose cut set tokenBalance; null after a renewal / plan change. */
  @Column({ nullable: true })
  tokenBalanceBillingId?: string | null;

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
