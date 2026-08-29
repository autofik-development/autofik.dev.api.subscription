import { ApiPropertyOptional } from '@nestjs/swagger';

export class ApproveSubscriptionDto {
  @ApiPropertyOptional()
  adminId?: string;
}
