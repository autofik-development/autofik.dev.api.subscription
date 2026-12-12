import { ObjectId } from 'mongodb';
import { Column, Entity, ObjectIdColumn } from 'typeorm';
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
  paidAt?: string | Date;

  @Column({ nullable: true })
  paidAtMs?: number;

  @Column()
  createdAt!: string | Date;

  @Column({ nullable: true })
  createdAtMs?: number;
}
