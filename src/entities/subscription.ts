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
