import { ObjectId } from 'mongodb';
import { isSubscriberRole } from '../../../src/enum';
import type { Harness } from './harness';

/**
 * Domain invariants, derived from src/service/*.ts, src/consumer/billing-event.consumer.ts
 * and src/enum/subscription.enum.ts (NOT from assumptions):
 *
 *  core       structural truths no code path may ever violate.
 *  coherence  cross-document agreement between subscription, payment and
 *             transaction (these are written by separate, non-atomic calls,
 *             so they are the first thing a race or a partial failure breaks).
 */
export type InvariantTier = 'core' | 'coherence';

const VALID_STATUS_STATE: Record<string, string[]> = {
  DRAFT: ['CREATED'],
  PENDING: ['PAYMENT_PENDING_APPROVAL'],
  ACTIVE: ['APPROVED'],
  REJECTED: ['REJECTED'],
  EXPIRED: ['EXPIRED'],
  CANCELLED: ['CANCELLED'],
};
const TIERS = [
  'Free',
  'Starter',
  'Standard',
  'Pro',
  'Active',
  'Unlimited',
  'Basic',
  'Premium',
];
const REJECTION_REASONS = [
  'INVALID_RECEIPT',
  'AMOUNT_MISMATCH',
  'DUPLICATE_RECEIPT',
  'SUSPECTED_FRAUD',
];

type Doc = Record<string, unknown>;

const validDate = (value: unknown): boolean =>
  value instanceof Date && !Number.isNaN(value.getTime());
const finiteNonNegative = (value: unknown): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const hex = (value: unknown): string =>
  value instanceof ObjectId ? value.toHexString() : String(value);

const dateFields = [
  'createdAt',
  'updatedAt',
  'approvedAt',
  'startAt',
  'expAt',
  'paidAt',
  'approvalDeadline',
];

export function collectViolations(
  h: Harness,
  tiers: InvariantTier[] = ['core', 'coherence'],
  /** Invariant codes (e.g. 'H4') to ignore, so one known defect can be isolated. */
  skip: string[] = [],
): string[] {
  const out: string[] = [];
  const want = (tier: InvariantTier) => tiers.includes(tier);
  const subs = [...h.subs.docs.values()];
  const payments = [...h.payments.docs.values()];
  const transactions = [...h.transactions.docs.values()];
  const txById = new Map(transactions.map((t) => [hex(t.id), t]));
  const subById = new Map(subs.map((s) => [hex(s.id), s]));

  const paymentsOf = (sub: Doc): Doc[] =>
    payments.filter((p) => hex(p.subscriptionId) === hex(sub.id));
  // Same ordering the repository uses for "latest".
  const latestPayment = (sub: Doc): Doc | undefined => paymentsOf(sub).at(-1);

  for (const sub of subs) {
    const label = `subscription ${hex(sub.id)} [${String(sub.status)}/${String(sub.state)}]`;

    if (want('core')) {
      if (!VALID_STATUS_STATE[String(sub.status)]?.includes(String(sub.state))) {
        out.push(`C1 ${label}: illegal status/state pair`);
      }
      if (typeof sub.userId !== 'string' || sub.userId.length === 0) {
        out.push(`C2 ${label}: userId must be a non-empty string`);
      }
      if (typeof sub.planId !== 'string' || sub.planId.length === 0) {
        out.push(`C2 ${label}: planId must be a non-empty string`);
      }
      if (sub.approvedBy !== undefined && typeof sub.approvedBy !== 'string') {
        out.push(`C2 ${label}: approvedBy must be a string, got ${JSON.stringify(sub.approvedBy)}`);
      }
      if (!isSubscriberRole(sub.userRole)) {
        out.push(`C2 ${label}: invalid userRole ${String(sub.userRole)}`);
      }
      if (!TIERS.includes(String(sub.tier))) {
        out.push(`C2 ${label}: invalid tier ${String(sub.tier)}`);
      }
      for (const field of dateFields) {
        if (sub[field] !== undefined && !validDate(sub[field])) {
          out.push(`C3 ${label}: ${field} is not a valid Date`);
        }
      }
      if (sub.tokenBalance !== undefined && !finiteNonNegative(sub.tokenBalance)) {
        out.push(
          `C4 ${label}: tokenBalance must be a finite number >= 0, got ${JSON.stringify(sub.tokenBalance)}`,
        );
      }
      if (
        sub.status === 'REJECTED' &&
        !REJECTION_REASONS.includes(String(sub.rejectionReason))
      ) {
        out.push(`C5 ${label}: REJECTED without a valid rejectionReason`);
      }
      if (sub.status === 'ACTIVE') {
        if (!validDate(sub.startAt) || !validDate(sub.expAt)) {
          out.push(`C8 ${label}: ACTIVE without valid startAt/expAt`);
        } else if (
          (sub.expAt as Date).getTime() <= (sub.startAt as Date).getTime()
        ) {
          out.push(`C8 ${label}: expAt must be after startAt`);
        }
      }
      if (sub.transactionId !== undefined) {
        const tx = txById.get(hex(sub.transactionId));
        if (!tx) {
          out.push(`C6 ${label}: dangling transactionId`);
        } else {
          if (hex(tx.subscriptionId) !== hex(sub.id)) {
            out.push(`C6 ${label}: transaction points at another subscription`);
          }
          if (tx.userId !== sub.userId) {
            out.push(`C6 ${label}: transaction belongs to another user`);
          }
        }
      }
      if (sub.status === 'PENDING') {
        if (!sub.transactionId) {
          out.push(`C9 ${label}: PENDING without a transaction`);
        }
        if (!paymentsOf(sub).some((p) => p.receiptUrl || p.receiptKey)) {
          out.push(`C9 ${label}: PENDING without a receipt-bearing payment`);
        }
      }
    }

    if (want('coherence')) {
      const latest = latestPayment(sub);
      const tx = sub.transactionId ? txById.get(hex(sub.transactionId)) : undefined;

      if (sub.status === 'ACTIVE' && sub.approvedBy) {
        if (latest && latest.status !== 'SUCCESS') {
          out.push(
            `H1 ${label}: approved but latest payment is ${String(latest.status)}`,
          );
        }
        if (tx && tx.status !== 'SUCCESS') {
          out.push(`H1 ${label}: approved but transaction is ${String(tx.status)}`);
        }
      }
      if (sub.status === 'REJECTED') {
        if (latest && latest.status !== 'FAILED') {
          out.push(
            `H2 ${label}: rejected but latest payment is ${String(latest.status)}`,
          );
        }
        if (tx && tx.status !== 'FAILED') {
          out.push(`H2 ${label}: rejected but transaction is ${String(tx.status)}`);
        }
      }
      if (paymentsOf(sub).filter((p) => p.receiptUrl || p.receiptKey).length > 1) {
        out.push(`H3 ${label}: more than one receipt-bearing payment`);
      }
      if (tx && tx.planId !== sub.planId) {
        out.push(
          `H4 ${label}: transaction is for plan ${String(tx.planId)} but subscription is on ${String(sub.planId)}`,
        );
      }
    }
  }

  if (want('core')) {
    for (const tx of transactions) {
      if (!finiteNonNegative(tx.amount)) {
        out.push(
          `C6 transaction ${hex(tx.id)}: amount must be finite >= 0, got ${JSON.stringify(tx.amount)}`,
        );
      }
      if (typeof tx.currency !== 'string' || tx.currency.length === 0) {
        out.push(`C6 transaction ${hex(tx.id)}: missing currency`);
      }
    }
    for (const p of payments) {
      const sub = subById.get(hex(p.subscriptionId));
      if (!sub) {
        out.push(`C7 payment ${hex(p.id)}: dangling subscriptionId`);
      } else if (sub.userId !== p.userId) {
        out.push(`C7 payment ${hex(p.id)}: belongs to another user than its subscription`);
      }
      if (!finiteNonNegative(p.amount)) {
        out.push(`C7 payment ${hex(p.id)}: amount must be finite >= 0`);
      }
    }
  }

  return out.filter((v) => !skip.some((code) => v.startsWith(`${code} `)));
}

/** Throws with every violation plus the caller-supplied reproduction context. */
export function expectInvariants(
  h: Harness,
  context: unknown = '',
  tiers?: InvariantTier[],
  skip: string[] = [],
): void {
  const violations = collectViolations(h, tiers, skip);
  if (violations.length > 0) {
    throw new Error(
      `Domain invariant violation(s):\n  - ${violations.join('\n  - ')}\nContext: ${
        typeof context === 'string' ? context : JSON.stringify(context, null, 2)
      }`,
    );
  }
}

/** Order-stable, JSON-comparable copy of the whole persistent state. */
export function snapshot(h: Harness): string {
  const dump = (repo: { docs: Map<string, Doc> }) =>
    [...repo.docs.entries()].map(([id, doc]) => [id, doc]);

  return JSON.stringify({
    subs: dump(h.subs),
    payments: dump(h.payments),
    transactions: dump(h.transactions),
    processed: dump(h.processedEvents),
  });
}

/* ------------------------- published-event contract ------------------------ */

const isoString = (v: unknown): boolean =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v));
const nonEmptyString = (v: unknown): boolean =>
  typeof v === 'string' && v.length > 0;

const EVENT_SCHEMAS: Record<string, Record<string, (v: unknown) => boolean>> = {
  'subscription.approved': {
    eventId: nonEmptyString,
    subscriptionId: nonEmptyString,
    userId: nonEmptyString,
    // The role as SSO sent it ("user", "mechanic", ...), never renamed.
    userRole: isSubscriberRole,
    planId: nonEmptyString,
    tier: nonEmptyString,
    state: nonEmptyString,
    amount: finiteNonNegative,
    currency: nonEmptyString,
    transactionId: nonEmptyString,
    startAt: isoString,
    expAt: isoString,
    approvedAt: isoString,
  },
  'subscription.pending_approval': {
    eventId: nonEmptyString,
    subscriptionId: nonEmptyString,
    userId: nonEmptyString,
    paymentId: nonEmptyString,
    state: nonEmptyString,
    amount: finiteNonNegative,
    currency: nonEmptyString,
    submittedAt: isoString,
    approvalDeadline: isoString,
  },
  'subscription.expired': {
    eventId: nonEmptyString,
    subscriptionId: nonEmptyString,
    userId: nonEmptyString,
    state: nonEmptyString,
    expiredAt: isoString,
  },
  'payment.approval.requested': {
    paymentId: nonEmptyString,
    subscriptionId: nonEmptyString,
    userId: nonEmptyString,
    amount: finiteNonNegative,
    currency: nonEmptyString,
    requestedAt: isoString,
    deadline: isoString,
  },
  'payment.approval.timeout': {
    paymentId: nonEmptyString,
    subscriptionId: nonEmptyString,
    userId: nonEmptyString,
    expiredAt: isoString,
    reason: nonEmptyString,
  },
};

/** Outbound-event contract: schema, routing-key agreement, id uniqueness. */
export function collectEventViolations(h: Harness): string[] {
  const out: string[] = [];
  const eventIds = new Set<string>();
  const perKey = new Map<string, number>();

  for (const { routingKey, payload } of h.rabbit.published) {
    const schema = EVENT_SCHEMAS[routingKey];
    if (!schema) {
      out.push(`E0 unexpected routingKey ${routingKey}`);
      continue;
    }
    if (payload.eventType !== routingKey) {
      out.push(`E1 ${routingKey}: payload.eventType=${String(payload.eventType)}`);
    }
    for (const [field, ok] of Object.entries(schema)) {
      if (!ok(payload[field])) {
        out.push(
          `E1 ${routingKey}: field "${field}" invalid: ${JSON.stringify(payload[field])}`,
        );
      }
    }
    if (typeof payload.eventId === 'string') {
      if (eventIds.has(payload.eventId)) {
        out.push(`E2 ${routingKey}: duplicate eventId ${payload.eventId}`);
      }
      eventIds.add(payload.eventId);
    }
    if (routingKey === 'subscription.approved') {
      const startAt = Date.parse(String(payload.startAt));
      const expAt = Date.parse(String(payload.expAt));
      if (!(expAt > startAt)) {
        out.push(`E1 ${routingKey}: expAt must be after startAt`);
      }
    }
    if (
      routingKey === 'subscription.approved' ||
      routingKey === 'subscription.pending_approval'
    ) {
      const key = `${routingKey}:${String(payload.subscriptionId)}`;
      perKey.set(key, (perKey.get(key) ?? 0) + 1);
    }
  }

  for (const [key, count] of perKey) {
    if (count > 1) {
      out.push(`E3 ${key} was published ${count} times (expected at most once)`);
    }
  }

  const approvedNotifications = new Map<string, number>();
  for (const n of h.oneSignal.notifications) {
    if (n.data.status === 'APPROVED') {
      const id = String(n.data.subscriptionId);
      approvedNotifications.set(id, (approvedNotifications.get(id) ?? 0) + 1);
    }
  }
  for (const [id, count] of approvedNotifications) {
    if (count > 1) {
      out.push(`E4 subscription ${id} got ${count} "approved" push notifications`);
    }
  }

  return out;
}

export function expectEventContract(h: Harness, context: unknown = ''): void {
  const violations = collectEventViolations(h);
  if (violations.length > 0) {
    throw new Error(
      `Event contract violation(s):\n  - ${violations.join('\n  - ')}\nContext: ${
        typeof context === 'string' ? context : JSON.stringify(context, null, 2)
      }`,
    );
  }
}
