/**
 * The caller's role exactly as SSO sends it in user-context (e.g. "user",
 * "mechanic", "garage"): stored and published as-is, never renamed. Roles are
 * matched to a plan's role with sameRole() below.
 */
export type UserRole = string;

/**
 * Role matching, for comparison only - the user's role is stored and
 * published exactly as SSO sent it.
 *
 * SSO and the super admin catalogue name the same group differently: SSO calls
 * a customer "user", the catalogue calls the customer plan's role "CUSTOMER"
 * (older data says "CUSTOM"); SSO's garage accounts are "garage",
 * "single-garage" or "multiple-garage" ("SHOP" in older callers). Each role is
 * reduced to its group before comparing, case-insensitively. The group is
 * never stored or sent anywhere.
 */
const CUSTOMER_ALIASES = new Set(['USER', 'CUSTOMER', 'CUSTOM']);
const GARAGE_ALIASES = new Set(['SHOP']);

/** The roles that may hold a subscription, as groups. */
export const SUBSCRIBER_ROLE_GROUPS = ['CUSTOMER', 'MECHANIC', 'GARAGE'];

/** The group a role belongs to, or undefined for a missing / non-string role. */
export function roleGroup(role: unknown): string | undefined {
  if (typeof role !== 'string') {
    return undefined;
  }

  const normalized = role.trim().toUpperCase();
  if (!normalized) {
    return undefined;
  }

  if (CUSTOMER_ALIASES.has(normalized)) {
    return 'CUSTOMER';
  }
  if (GARAGE_ALIASES.has(normalized) || normalized.endsWith('GARAGE')) {
    return 'GARAGE';
  }
  return normalized;
}

/** True when both roles are set and belong to the same group. */
export function sameRole(a: unknown, b: unknown): boolean {
  const group = roleGroup(a);
  return group !== undefined && group === roleGroup(b);
}

/** True for a role that may hold a subscription (customer, mechanic, garage). */
export function isSubscriberRole(role: unknown): boolean {
  const group = roleGroup(role);
  return group !== undefined && SUBSCRIBER_ROLE_GROUPS.includes(group);
}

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
