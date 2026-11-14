export type UserRole = 'GARAGE' | 'MECHANIC' | 'CUSTOM';
export type PlanTier =
  | 'Free'
  | 'Starter'
  | 'Standard'
  | 'Pro'
  | 'Active'
  | 'Unlimited'
  | 'Basic'
  | 'Premium';
export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type SubscriptionStatus =
  'DRAFT' | 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'REJECTED';
export type PaymentStatus =
  'DRAFT' | 'PENDING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';
export type RejectionReason =
  | 'INVALID_RECEIPT'
  | 'AMOUNT_MISMATCH'
  | 'DUPLICATE_RECEIPT'
  | 'SUSPECTED_FRAUD';

export type SubscriptionState =
  | 'CREATED'
  | 'PAYMENT_SUBMITTED'
  | 'PAYMENT_PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED';

export type BillingState =
  | 'CREATED'
  | 'PAYMENT_SUBMITTED'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'FAILED'
  | 'TIMEOUT';
