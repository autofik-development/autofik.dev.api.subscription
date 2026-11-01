import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { PaymentStatus } from '../enum';

export class TransactionDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  subscriptionId: string;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  planId: string;

  @ApiProperty()
  amount: number;

  @ApiProperty()
  currency: string;

  @ApiProperty()
  status: PaymentStatus;

  @ApiPropertyOptional()
  transactionHash?: string;

  @ApiPropertyOptional()
  paidAt?: string;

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

  @ApiProperty()
  createdAt: string;
}
