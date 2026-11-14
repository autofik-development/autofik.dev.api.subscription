import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * The app reads the plan from the super admin and may send its fields back.
 * Each field sent is checked against the catalogue (409 "Plan has changed,
 * please refresh" when it differs); the subscription is always built from the
 * catalogue's values, never from these.
 */
export class CreateSubscriptionDto {
  @ApiProperty()
  planId: string;

  @ApiPropertyOptional({ example: 'Pro' })
  tier?: string;

  @ApiPropertyOptional({ example: 99 })
  price?: number;

  @ApiPropertyOptional({ example: 'USD' })
  currency?: string;

  @ApiPropertyOptional({ example: 1200 })
  tokenCredit?: number;

  @ApiPropertyOptional({ example: 'YEARLY' })
  billingCycle?: string;
}
