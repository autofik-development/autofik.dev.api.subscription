import { CreateSubscriptionDto } from './create-subscription.dto';

/** Same body as create: planId, plus the plan fields the app may send to check. */
export class ChangeSubscriptionPlanDto extends CreateSubscriptionDto {}
