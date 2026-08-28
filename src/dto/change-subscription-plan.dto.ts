import { ApiProperty } from '@nestjs/swagger';

export class ChangeSubscriptionPlanDto {
  @ApiProperty()
  planId: string;
}
