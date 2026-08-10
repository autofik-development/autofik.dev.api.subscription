export type SubscriptionEventType =
  | 'subscription.approved'
  | 'subscription.rejected'
  | 'subscription.renewal_due'
  | 'subscription.renewed'
  | 'subscription.plan_changed'
  | 'subscription.cancelled'
  | 'subscription.expired';

export interface SubscriptionApprovedEvent {
  eventType: SubscriptionEventType;
  eventId: string;
  subscriptionId: string;
  userId: string;
  planId: string;
  tier: string;
  amount: number;
  currency: string;
  transactionId: string;
  transactionHash?: string;
  startAt: string;
  expAt: string;
  approvedBy: string;
  approvedAt: string;
  /** Plan's raw token grant for this cycle (informational). */
  tokensGranted?: number;
  /** Absolute running token balance, computed by Billing. Overwrite Subscription's own tokenBalance with this value directly, do not add to it. */
  tokenBalance?: number;
}

/**
 * Fired by Billing's expiry check when a subscription's latest paid billing
 * period has lapsed with no approved renewal/plan-change in time. Flips this
 * subscription's status to EXPIRED on receipt; status flips back to ACTIVE
 * automatically on a later 'subscription.renewed'/'subscription.plan_changed'.
 */
export interface SubscriptionExpiredEvent {
  eventType: Extract<SubscriptionEventType, 'subscription.expired'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  expiredAt: string;
}
