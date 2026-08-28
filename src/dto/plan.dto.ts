import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { BillingCycle, PlanTier, UserRole } from '../enum';

export class PlanFeatureDto {
  @ApiPropertyOptional()
  id?: string;

  @ApiPropertyOptional()
  planId?: string;

  @ApiProperty()
  feature: string;

  @ApiProperty()
  displayOrder: number;

  @ApiPropertyOptional()
  createdAt?: string;

  @ApiPropertyOptional()
  updatedAt?: string;
}

export class PlanDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional()
  key?: string;

  @ApiPropertyOptional()
  slug?: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  tier: PlanTier;

  @ApiPropertyOptional()
  userRole?: UserRole;

  @ApiPropertyOptional()
  description?: string;

  @ApiProperty()
  price: number;

  @ApiPropertyOptional()
  currency?: string;

  @ApiPropertyOptional()
  tokenCredit?: number;

  @ApiProperty()
  billingCycle: BillingCycle;

  @ApiPropertyOptional()
  qrImage?: string;

  @ApiPropertyOptional()
  deepLink?: string;

  @ApiProperty({ type: [PlanFeatureDto] })
  features: PlanFeatureDto[];

  @ApiPropertyOptional()
  createdAt?: string;

  @ApiPropertyOptional()
  updatedAt?: string;
}
