import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ObjectIdColumn,
} from 'typeorm';
import type { BillingState, PaymentStatus } from '../enum';

@Entity('payment_transactions')
@Index(['subscriptionId', 'createdAt'])
@Index(['status', 'approvalDeadline'])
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

  @Column({ nullable: true })
  approvalDeadline?: Date;

  @Column()
  status!: PaymentStatus;

  @Column()
  billingState!: BillingState;

  @Column({ nullable: true })
  paidAt?: Date;

  @CreateDateColumn()
  createdAt!: Date;
}
