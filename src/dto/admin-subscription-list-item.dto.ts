import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentTransactionDto } from './payment.dto';
import { PlanDto } from './plan.dto';
import { SubscriptionDto } from './subscription.dto';

/**
 * One row of GET /admin/subscriptions: the subscription itself plus what an
 * admin needs to verify its payment, so the console does not have to fetch
 * every row's detail. Additive only: the customer billing gateway passes the
 * list JSON through raw, so the subscription keys stay exactly as they were
 * and the two additions are simply absent when there is nothing to show.
 */
export class AdminSubscriptionListItemDto extends SubscriptionDto {
  /** Absent when the plan catalogue is unavailable or no longer lists the plan. */
  @ApiPropertyOptional({ type: () => PlanDto })
  plan?: PlanDto;

  /** The latest payment (newest createdAt); absent when none was submitted. */
  @ApiPropertyOptional({ type: () => PaymentTransactionDto })
  payment?: PaymentTransactionDto;
}
