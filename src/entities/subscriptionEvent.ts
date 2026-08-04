export type SubscriptionEventType =
  | 'subscription.approved'
  | 'subscription.rejected'
  | 'subscription.renewal_due'
  | 'subscription.renewed'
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
}
