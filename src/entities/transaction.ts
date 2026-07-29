import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  ObjectIdColumn,
} from 'typeorm';
import type { PaymentStatus } from '../enum';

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