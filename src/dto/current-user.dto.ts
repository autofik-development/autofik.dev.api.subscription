import { ApiProperty } from '@nestjs/swagger';
import type { UserRole } from '../enum';

export class CurrentUserDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  role: UserRole;
}
