import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { BillingState, PaymentStatus } from '../enum';

export class PaymentTransactionDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  subscriptionId: string;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  amount: number;

  @ApiProperty()
  currency: string;

  @ApiPropertyOptional()
  transactionHash?: string;

  @ApiPropertyOptional()
  receiptUrl?: string;

  @ApiPropertyOptional()
  receiptKey?: string;

  @ApiPropertyOptional()
  approvalDeadline?: string;

  @ApiProperty()
  status: PaymentStatus;

  /** Billing microservice lifecycle state — tracks the billing flow independently of payment status. */
  @ApiProperty()
  billingState: BillingState;

  @ApiPropertyOptional()
  planName?: string;

  @ApiPropertyOptional()
  tier?: string;

  @ApiPropertyOptional()
  tokenCredit?: number;

  @ApiPropertyOptional()
  qrImage?: string;

  @ApiPropertyOptional()
  deepLink?: string;

  @ApiPropertyOptional()
  paidAt?: string;

  @ApiProperty()
  createdAt: string;
}

export class CreatePaymentDto {
  @ApiProperty()
  subscriptionId: string;

  @ApiPropertyOptional()
  userId?: string;

  @ApiPropertyOptional()
  role?: string;

  @ApiPropertyOptional()
  receiptUrl?: string;

  @ApiPropertyOptional()
  receiptKey?: string;

  @ApiPropertyOptional()
  transactionHash?: string;
}

export class PaymentApprovalRequestedEventDto {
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

export class PaymentApprovalTimeoutEventDto {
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
