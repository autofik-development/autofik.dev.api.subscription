import type { SubscriptionState } from '../enum';

export type SubscriptionEventType =
  | 'subscription.approved'
  | 'subscription.rejected'
  | 'subscription.pending_approval'
  | 'subscription.renewal_due'
  | 'subscription.renewed'
  | 'subscription.plan_changed'
  | 'subscription.cancelled'
  | 'subscription.expired';

export interface SubscriptionApprovedEvent {
  eventType: Extract<SubscriptionEventType, 'subscription.approved'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  planId: string;
  tier: string;
  state: SubscriptionState;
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
 * Fired when an admin explicitly rejects a pending subscription. Downstream
 * consumers (e.g. notification service) should notify the user with the
 * rejection reason so they can re-submit or contact support.
 */
export interface SubscriptionRejectedEvent {
  eventType: Extract<SubscriptionEventType, 'subscription.rejected'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  planId: string;
  tier: string;
  state: SubscriptionState;
  amount: number;
  currency: string;
  rejectionReason: string;
  rejectedBy: string;
  rejectedAt: string;
}

/**
 * Fired immediately after a user submits a payment receipt and the
 * subscription moves into PAYMENT_PENDING_APPROVAL. Downstream consumers
 * (e.g. notification service) should notify the user their payment is
 * waiting on admin approval, and that it will auto-expire if not approved
 * by approvalDeadline.
 */
export interface SubscriptionPendingApprovalEvent {
  eventType: Extract<SubscriptionEventType, 'subscription.pending_approval'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  paymentId: string;
  state: SubscriptionState;
  amount: number;
  currency: string;
  submittedAt: string;
  approvalDeadline: string;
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
  state: SubscriptionState;
  expiredAt: string;
}
