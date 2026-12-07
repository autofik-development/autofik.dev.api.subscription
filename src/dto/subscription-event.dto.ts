import type { SubscriptionState, UserRole } from '../enum';

export type SubscriptionEventType =
  | 'subscription.approved'
  | 'subscription.rejected'
  | 'subscription.pending_approval'
  | 'subscription.renewal_due'
  | 'subscription.renewed'
  | 'subscription.plan_changed'
  | 'subscription.cancelled'
  | 'subscription.expired'
  | 'billing.tokens_consumed';

export class SubscriptionApprovedEventDto {
  eventType: Extract<SubscriptionEventType, 'subscription.approved'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  /**
   * The subscriber's role (CUSTOM | MECHANIC | GARAGE), as stored on the
   * subscription at create: SSO's role through the gateway's user-context,
   * never a client value. Billing stores it on the billing it creates.
   */
  userRole: UserRole;
  planId: string;
  tier: string;
  state: SubscriptionState;
  amount: number;
  currency: string;
  transactionId?: string;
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
 * Fired immediately after a user submits a payment receipt and the
 * subscription moves into PAYMENT_PENDING_APPROVAL. Downstream consumers
 * (e.g. notification service) should notify the user their payment is
 * waiting on admin approval.
 */
export class SubscriptionPendingApprovalEventDto {
  eventType: Extract<SubscriptionEventType, 'subscription.pending_approval'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  paymentId: string;
  state: SubscriptionState;
  amount: number;
  currency: string;
  submittedAt: string;
}

/**
 * Fired by Billing's expiry check when a subscription's latest paid billing
 * period has lapsed with no approved renewal/plan-change in time. Flips this
 * subscription's status to EXPIRED on receipt; status flips back to ACTIVE
 * automatically on a later 'subscription.renewed'/'subscription.plan_changed'.
 */
export class SubscriptionExpiredEventDto {
  eventType: Extract<SubscriptionEventType, 'subscription.expired'>;
  eventId: string;
  subscriptionId: string;
  userId: string;
  state: SubscriptionState;
  expiredAt: string;
  previousExpAt?: string;
  freePlan?: {
    billingId: string;
    planId: string;
    startAt: string;
    expAt: string;
    tokenBalance: number;
  };
}

/**
 * Fired by Billing after it cut one token for a completed job (SOS, later
 * booking). Billing owns the balance: overwrite Subscription's tokenBalance
 * with `tokenBalance` (absolute, after the cut), never subtract `consumed`.
 */
export class TokensConsumedEventDto {
  eventType: Extract<SubscriptionEventType, 'billing.tokens_consumed'>;
  eventId: string;
  userId: string;
  subscriptionId: string;
  billingId: string;
  /** The caller's job id; unique per cut. */
  requestId: string;
  consumed: number;
  tokenBalance: number;
  consumedAt: string;
}
