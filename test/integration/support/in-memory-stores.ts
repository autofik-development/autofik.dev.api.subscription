import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import type { PaymentNotice } from '../../../src/service/telegram.service';
import type { NotifyInput } from '../../../src/utils/one-signal.service';
import type {
  UploadableFile,
  UploadedReceipt,
} from '../../../src/utils/s3.service';

type Doc = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !(value instanceof ObjectId);

function scalarEquals(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId && b instanceof ObjectId) {
    return a.equals(b);
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b) || isPlainObject(a)) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return (a ?? null) === (b ?? null);
}

function compareValues(a: unknown, b: unknown): number {
  const av = a instanceof Date ? a.getTime() : (a as number);
  const bv = b instanceof Date ? b.getTime() : (b as number);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function matchesCondition(actual: unknown, condition: unknown): boolean {
  if (!isPlainObject(condition)) {
    return scalarEquals(actual, condition);
  }

  const keys = Object.keys(condition);
  if (keys.length === 0 || !keys.every((key) => key.startsWith('$'))) {
    return scalarEquals(actual, condition);
  }

  return keys.every((op) => {
    const operand = condition[op];
    switch (op) {
      case '$ne':
        return !scalarEquals(actual, operand);
      case '$eq':
        return scalarEquals(actual, operand);
      case '$gt':
        return actual != null && compareValues(actual, operand) > 0;
      case '$gte':
        return actual != null && compareValues(actual, operand) >= 0;
      case '$lt':
        return actual != null && compareValues(actual, operand) < 0;
      case '$lte':
        return actual != null && compareValues(actual, operand) <= 0;
      case '$in':
        return (
          Array.isArray(operand) &&
          operand.some((candidate) => scalarEquals(actual, candidate))
        );
      case '$nin':
        return (
          Array.isArray(operand) &&
          !operand.some((candidate) => scalarEquals(actual, candidate))
        );
      case '$exists':
        return operand ? actual !== undefined : actual === undefined;
      default:
        throw new Error(`Unsupported query operator in test store: ${op}`);
    }
  });
}

function matches(doc: Doc, where: Doc): boolean {
  return Object.entries(where).every(([field, condition]) => {
    if (field === '$or') {
      return (
        Array.isArray(condition) &&
        condition.some((branch) => matches(doc, branch as Doc))
      );
    }
    const key = field === '_id' ? 'id' : field;
    return matchesCondition(doc[key], condition);
  });
}

export class InMemoryMongoRepository {
  readonly docs = new Map<string, Doc>();
  private insertionSeq = 0;
  private readonly seq = new Map<string, number>();
  failNextSaveError?: Error;

  constructor(
    private readonly hasUpdatedAt = false,
    private readonly uniqueFields: string[] = [],
  ) {}

  reset(): void {
    this.docs.clear();
    this.seq.clear();
    this.insertionSeq = 0;
    this.failNextSaveError = undefined;
  }

  create(partial: Doc): Doc {
    return { ...partial };
  }

  merge(entity: Doc, ...parts: Doc[]): Doc {
    for (const part of parts) {
      for (const [key, value] of Object.entries(part)) {
        if (value !== undefined) {
          entity[key] = value;
        }
      }
    }
    return entity;
  }

  save(entity: Doc): Promise<Doc> {
    if (this.failNextSaveError) {
      const err = this.failNextSaveError;
      this.failNextSaveError = undefined;
      return Promise.reject(err);
    }

    const now = new Date();
    const existingId = entity.id as ObjectId | undefined;
    const key = existingId?.toHexString();
    const current = key ? this.docs.get(key) : undefined;

    if (current && key) {
      const next: Doc = { ...current };
      for (const [field, value] of Object.entries(entity)) {
        if (value !== undefined) {
          next[field] = value;
        }
      }
      if (this.hasUpdatedAt) {
        next.updatedAt = now;
      }
      this.docs.set(key, next);
      return Promise.resolve({ ...next });
    }

    for (const field of this.uniqueFields) {
      const duplicate = [...this.docs.values()].some((doc) =>
        scalarEquals(doc[field], entity[field]),
      );
      if (duplicate) {
        return Promise.reject(
          Object.assign(new Error(`E11000 duplicate key on ${field}`), {
            code: 11000,
          }),
        );
      }
    }

    const id = existingId ?? new ObjectId();
    const stored: Doc = { ...entity, id, createdAt: entity.createdAt ?? now };
    if (this.hasUpdatedAt) {
      stored.updatedAt = now;
    }
    this.docs.set(id.toHexString(), stored);
    this.insertionSeq += 1;
    this.seq.set(id.toHexString(), this.insertionSeq);
    return Promise.resolve({ ...stored });
  }

  updateOne(
    where: Doc,
    update: { $set: Doc },
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    if (this.failNextSaveError) {
      const err = this.failNextSaveError;
      this.failNextSaveError = undefined;
      return Promise.reject(err);
    }

    for (const [key, doc] of this.docs.entries()) {
      if (matches(doc, where)) {
        const next: Doc = { ...doc };
        for (const [field, value] of Object.entries(update.$set)) {
          if (value !== undefined) {
            next[field] = value;
          }
        }
        this.docs.set(key, next);
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      }
    }
    return Promise.resolve({ matchedCount: 0, modifiedCount: 0 });
  }

  deleteMany(where: Doc): Promise<void> {
    for (const [key, doc] of [...this.docs.entries()]) {
      if (matches(doc, where)) {
        this.docs.delete(key);
      }
    }
    return Promise.resolve();
  }

  findOneBy(where: Doc): Promise<Doc | null> {
    for (const doc of this.docs.values()) {
      if (matches(doc, where)) {
        return Promise.resolve({ ...doc });
      }
    }
    return Promise.resolve(null);
  }

  find(options: {
    where?: Doc;
    order?: Record<string, 'ASC' | 'DESC'>;
    take?: number;
  }): Promise<Doc[]> {
    let rows = [...this.docs.values()].filter((doc) =>
      matches(doc, options.where ?? {}),
    );

    const [orderField, direction] =
      Object.entries(options.order ?? {})[0] ?? [];
    if (orderField) {
      const sign = direction === 'DESC' ? -1 : 1;
      rows = rows.sort((a, b) => {
        const byField = compareValues(a[orderField], b[orderField]);
        if (byField !== 0) {
          return sign * byField;
        }
        return (
          sign *
          ((this.seq.get((a.id as ObjectId).toHexString()) ?? 0) -
            (this.seq.get((b.id as ObjectId).toHexString()) ?? 0))
        );
      });
    }

    return Promise.resolve(
      rows.slice(0, options.take).map((doc) => ({ ...doc })),
    );
  }
}

export class InMemoryRedisService {
  readonly store = new Map<string, string>();
  failNextOp?: Error;

  reset(): void {
    this.store.clear();
    this.failNextOp = undefined;
  }

  get<T>(key: string): Promise<T | undefined> {
    if (this.failNextOp) {
      const err = this.failNextOp;
      this.failNextOp = undefined;
      return Promise.reject(err);
    }
    const raw = this.store.get(key);
    return Promise.resolve(raw ? (JSON.parse(raw) as T) : undefined);
  }

  set(key: string, value: unknown, _ttlSeconds?: number): Promise<void> {
    this.store.set(key, JSON.stringify(value));
    return Promise.resolve();
  }

  setIfAbsent(
    key: string,
    value: unknown,
    _ttlSeconds: number,
  ): Promise<boolean> {
    if (this.store.has(key)) {
      return Promise.resolve(false);
    }
    this.store.set(key, JSON.stringify(value));
    return Promise.resolve(true);
  }

  del(key: string): Promise<void> {
    this.store.delete(key);
    return Promise.resolve();
  }
}

export interface PublishedEvent {
  routingKey: string;
  payload: Record<string, unknown>;
}

export class InMemoryRabbitMQService {
  readonly published: PublishedEvent[] = [];
  private readonly subscriptions = new Map<
    string,
    {
      handler: (payload: unknown) => Promise<void> | void;
      isPermanentError?: (error: unknown) => boolean;
    }
  >();
  failNextPublishError?: Error;

  reset(): void {
    this.published.length = 0;
    this.failNextPublishError = undefined;
  }

  publish(routingKey: string, payload: unknown): void {
    if (this.failNextPublishError) {
      const err = this.failNextPublishError;
      this.failNextPublishError = undefined;
      throw err;
    }
    this.published.push({
      routingKey,
      payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
    });
  }

  subscribe(
    queue: string,
    _routingKey: string,
    handler: (payload: unknown) => Promise<void> | void,
    options?: { isPermanentError?: (error: unknown) => boolean },
  ): Promise<void> {
    this.subscriptions.set(queue, {
      handler,
      isPermanentError: options?.isPermanentError,
    });
    return Promise.resolve();
  }

  async deliver(
    queue: string,
    payload: unknown,
  ): Promise<'acked' | 'retried' | 'dead' | 'unrouted'> {
    const entry = this.subscriptions.get(queue);
    if (!entry) {
      return 'unrouted';
    }
    try {
      await entry.handler(JSON.parse(JSON.stringify(payload)));
      return 'acked';
    } catch (error) {
      return entry.isPermanentError?.(error) ? 'dead' : 'retried';
    }
  }

  ofType(routingKey: string): PublishedEvent[] {
    return this.published.filter((event) => event.routingKey === routingKey);
  }
}

export class InMemoryS3Service {
  readonly uploads: UploadableFile[] = [];
  failNextUploadError?: Error;

  reset(): void {
    this.uploads.length = 0;
    this.failNextUploadError = undefined;
  }

  uploadPaymentReceipt(file: UploadableFile): Promise<UploadedReceipt> {
    if (this.failNextUploadError) {
      const err = this.failNextUploadError;
      this.failNextUploadError = undefined;
      return Promise.reject(err);
    }
    this.uploads.push(file);
    const key = `payment-receipts/2026-11-28/${randomUUID()}`;
    return Promise.resolve({
      receiptKey: key,
      receiptUrl: `${String(process.env.S3_FILE_URL).replace(/\/+$/, '')}/${key}`,
    });
  }
}

export class InMemoryOneSignalService {
  readonly notifications: NotifyInput[] = [];

  reset(): void {
    this.notifications.length = 0;
  }

  notify(input: NotifyInput): Promise<void> {
    this.notifications.push(input);
    return Promise.resolve();
  }
}

export class InMemoryTelegramService {
  readonly notices: PaymentNotice[] = [];

  reset(): void {
    this.notices.length = 0;
  }

  notifyPayment(notice: PaymentNotice): Promise<void> {
    this.notices.push(notice);
    return Promise.resolve();
  }
}

export const INTEGRATION_PLANS = [
  {
    id: 'plan_mech_free',
    key: 'mechanic-free',
    slug: 'mechanic-free',
    name: 'Mechanic Free',
    price: 0,
    currency_code: 'usd',
    billing_cycle: 'monthly',
    role: 'MECHANIC',
    tier: 'free',
    metadata: { token_credit: 10 },
  },
  {
    id: 'plan_mech_pro',
    key: 'mechanic-pro',
    slug: 'mechanic-pro',
    name: 'Mechanic Pro',
    price: 99,
    currency_code: 'usd',
    billing_cycle: 'yearly',
    role: 'MECHANIC',
    tier: 'pro',
    yearly_tokens: 1200,
    qr_image: 'https://qr.test.invalid/pro.png',
    deep_link: 'autofik://pro',
  },
  {
    id: 'plan_customer_std',
    key: 'customer-std',
    slug: 'customer-std',
    name: 'Customer Standard',
    price: 29.5,
    currency_code: 'usd',
    billing_cycle: 'monthly',
    role: 'CUSTOMER',
    tier: 'standard',
    metadata: { token_credit: 250 },
  },
  {
    id: 'plan_garage_pro',
    key: 'garage-pro',
    slug: 'garage-pro',
    name: 'Garage Pro',
    price: 199,
    currency_code: 'usd',
    billing_cycle: 'yearly',
    role: 'GARAGE',
    tier: 'pro',
    yearly_tokens: 5000,
  },
];

export class PlanCatalogStub {
  plans: unknown[] = INTEGRATION_PLANS;
  calls = 0;
  nextResponse?: () => Response | Promise<Response>;

  reset(): void {
    this.plans = INTEGRATION_PLANS;
    this.calls = 0;
    this.nextResponse = undefined;
  }

  readonly fetch = async (): Promise<Response> => {
    this.calls += 1;
    if (this.nextResponse) {
      const responder = this.nextResponse;
      this.nextResponse = undefined;
      return responder();
    }
    return new Response(JSON.stringify({ plans: this.plans }), { status: 200 });
  };
}
