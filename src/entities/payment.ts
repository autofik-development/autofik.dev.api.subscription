import { ObjectId } from 'mongodb';
import {
  Column,
  CreateDateColumn,
  Entity,
  ObjectIdColumn,
} from 'typeorm';
import type { BillingState, PaymentStatus } from '../enum';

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

export interface PaymentTransaction {
  id: string;
  subscriptionId: string;
  userId: string;
  amount: number;
  currency: string;
  transactionHash?: string;
  receiptUrl?: string;
  receiptKey?: string;
  approvalDeadline?: string;
  status: PaymentStatus;
  /** Billing microservice lifecycle state — tracks the billing flow independently of payment status. */
  billingState: BillingState;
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

export interface PaymentApprovalRequestedEvent {
  eventType: 'payment.approval.requested';
  paymentId: string;
  subscriptionId: string;
  userId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  requestedAt: string;
  deadline: string;
}

export interface PaymentApprovalTimeoutEvent {
  eventType: 'payment.approval.timeout';
  paymentId: string;
  subscriptionId: string;
  userId: string;
  amount: number;
  currency: string;
  requestedAt: string;
  deadline: string;
  expiredAt: string;
  reason: string;
}
