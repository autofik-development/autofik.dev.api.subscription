import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { RejectionReason } from '../enum';

export class RejectSubscriptionDto {
  @ApiProperty({
    enum: [
      'INVALID_RECEIPT',
      'AMOUNT_MISMATCH',
      'DUPLICATE_RECEIPT',
      'SUSPECTED_FRAUD',
    ],
  })
  reason: RejectionReason;

  @ApiPropertyOptional()
  adminId?: string;
}
