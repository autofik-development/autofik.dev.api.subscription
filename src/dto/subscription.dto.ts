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

  @ApiPropertyOptional({ description: "The plan's description" })
  planDescription?: string;

  @ApiPropertyOptional({
    description: 'Plan features keyed by display order',
    example: {
      items: { '1': 'Up to ~15 service bookings', '2': 'AI recommendations' },
    },
  })
  features?: { items: Record<string, string> };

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

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Recorded payment time in Cambodia time (YYYY-MM-DD HH:mm:ss)',
  })
  paidAt?: string | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}
