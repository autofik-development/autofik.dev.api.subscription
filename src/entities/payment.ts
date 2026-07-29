import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  ObjectIdColumn,
} from 'typeorm';
import type { PaymentStatus } from '../enum';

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

export interface CreatePaymentInput {
  subscriptionId: string;
  userId?: string;
  role?: string;
  receiptUrl?: string;
  receiptKey?: string;
}