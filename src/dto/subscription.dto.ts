import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  PlanTier,
  RejectionReason,
  SubscriptionState,
  SubscriptionStatus,
  UserRole,
} from '../enum';

export class SubscriptionDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  planId: string;

  @ApiPropertyOptional()
  approvedBy?: string;

  @ApiPropertyOptional()
  approvedAt?: string;

  @ApiProperty()
  userRole: UserRole;

  @ApiProperty()
  tier: PlanTier;

  @ApiProperty()
  status: SubscriptionStatus;

  /** Microservice lifecycle state — tracks the end-to-end flow independently of status. */
  @ApiProperty()
  state: SubscriptionState;

  @ApiPropertyOptional()
  tokenBalance?: number;

  @ApiPropertyOptional()
  rejectionReason?: RejectionReason;

  @ApiPropertyOptional()
  startAt?: string;

  @ApiPropertyOptional()
  expAt?: string;

  @ApiPropertyOptional()
  transactionHash?: string;

  @ApiPropertyOptional()
  transactionId?: string;

  @ApiPropertyOptional()
  planName?: string;

  @ApiPropertyOptional()
  amount?: number;

  @ApiPropertyOptional()
  currency?: string;

  @ApiPropertyOptional()
  tokenCredit?: number;

  @ApiPropertyOptional()
  qrImage?: string;

  @ApiPropertyOptional()
  deepLink?: string;

  @ApiPropertyOptional()
  paymentId?: string;

  @ApiPropertyOptional()
  receiptUrl?: string;

  @ApiPropertyOptional()
  approvalDeadline?: string;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}
