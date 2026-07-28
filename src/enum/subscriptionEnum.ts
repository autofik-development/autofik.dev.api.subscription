export type UserRole = 'GARAGE' | 'MECHANIC' | 'CUSTOM';
export type PlanTier = 'FREE' | 'STARTER' | 'STANDARD' | 'PRO';
export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type SubscriptionStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REJECTED';
export type PaymentStatus = 'DRAFT' | 'PENDING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';
