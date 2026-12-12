import { ObjectId } from 'mongodb';
import {
  Column,
  Entity,
  Index,
  ObjectIdColumn,
} from 'typeorm';
import type { BillingState, PaymentStatus } from '../enum';

@Entity('payment_transactions')
@Index(['subscriptionId', 'createdAtMs', 'createdAt'])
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

  @Column()
  billingState!: BillingState;

  @Column({ nullable: true })
  paidAt?: string | Date;

  @Column({ nullable: true })
  paidAtMs?: number;

  @Column()
  createdAt!: string | Date;

  @Column({ nullable: true })
  createdAtMs?: number;
}
