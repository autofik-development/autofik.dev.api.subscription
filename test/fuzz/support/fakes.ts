import { randomUUID } from 'crypto';
import { ObjectId } from 'mongodb';
import type { NotifyInput } from '../../../src/utils/one-signal.service';
import type {
  UploadableFile,
  UploadedReceipt,
} from '../../../src/utils/s3.service';

/* -------------------------------------------------------------------------- */
/* Deterministic scheduler + fault injection                                  */
/* -------------------------------------------------------------------------- */

/** mulberry32 - tiny seeded PRNG so interleavings are reproducible. */
export class Prng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(maxExclusive: number): number {
    return Math.floor(this.next() * maxExclusive);
  }
}

/**
 * Every fake I/O call awaits `tick()`, which yields a seeded number of
 * microtask hops. Concurrent operations therefore interleave at the same
 * points where real network I/O would let them interleave, and the schedule
 * is a pure function of the seed (no sleeps, no wall-clock timing).
 * With `maxHops = 0` execution is effectively sequential.
 */
export class Scheduler {
  constructor(
    private prng: Prng,
    public maxHops = 3,
  ) {}

  reseed(seed: number): void {
    this.prng = new Prng(seed);
  }

  async tick(): Promise<void> {
    const hops = this.maxHops === 0 ? 0 : this.prng.int(this.maxHops + 1);
    for (let i = 0; i < hops; i += 1) {
      await Promise.resolve();
    }
  }
}

/** Fails the Nth call (1-based) of a named operation, or every call. */
export class Faults {
  private readonly counters = new Map<string, number>();
  private readonly failNth = new Map<string, number>();
  private readonly failAll = new Set<string>();

  reset(): void {
    this.counters.clear();
    this.failNth.clear();
    this.failAll.clear();
  }

  failOnCall(op: string, nth: number): void {
    this.failNth.set(op, nth);
  }

  failAlways(op: string): void {
    this.failAll.add(op);
  }

  callCount(op: string): number {
    return this.counters.get(op) ?? 0;
  }

  hit(op: string): void {
    const count = (this.counters.get(op) ?? 0) + 1;
    this.counters.set(op, count);

    if (this.failAll.has(op) || this.failNth.get(op) === count) {
      throw new Error(`injected fault: ${op} (call #${count})`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* In-memory stand-in for TypeORM's MongoRepository                           */
/* -------------------------------------------------------------------------- */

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
  // Mongo serialises `undefined` as null, so `{field: undefined}` matches
  // documents that lack the field.
  return (a ?? null) === (b ?? null);
}

function compare(a: unknown, b: unknown): number {
  const av = a instanceof Date ? a.getTime() : (a as number);
  const bv = b instanceof Date ? b.getTime() : (b as number);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

/**
 * Evaluates one Mongo field condition. Operator objects are *honoured*, exactly
 * as the real driver would, so a query-injection bug in the service shows up
 * as real wrong data here instead of being masked by the fake.
 */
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
        return actual != null && compare(actual, operand) > 0;
      case '$gte':
        return actual != null && compare(actual, operand) >= 0;
      case '$lt':
        return actual != null && compare(actual, operand) < 0;
      case '$lte':
        return actual != null && compare(actual, operand) <= 0;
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
      case '$regex':
        return typeof actual === 'string' && new RegExp(String(operand)).test(actual);
      default:
        throw new Error(`MongoServerError: unknown operator: ${op}`);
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

const clone = (doc: Doc): Doc => ({ ...doc });

/**
 * Implements exactly the MongoRepository surface the real repositories use
 * (create/save/merge/findOneBy/find). Semantics that matter for races:
 *
 *  - findOneBy returns a *detached copy* (the driver builds a new entity).
 *  - save on an existing document writes every *defined* property of the
 *    (possibly stale) entity back, like TypeORM's changed-column $set against
 *    the freshly loaded DB row: last writer wins field by field.
 *  - every I/O point yields through the scheduler.
 */
export class MemoryMongoRepository {
  readonly docs = new Map<string, Doc>();
  private insertionSeq = 0;
  private readonly seq = new Map<string, number>();

  constructor(
    readonly name: string,
    private readonly scheduler: Scheduler,
    private readonly faults: Faults,
    private readonly clock: () => Date,
    private readonly hasUpdatedAt = false,
    /** Fields under a unique index (E11000 on a duplicate insert). */
    private readonly uniqueFields: string[] = [],
  ) {}

  reset(): void {
    this.docs.clear();
    this.seq.clear();
    this.insertionSeq = 0;
  }

  create(partial: Doc): Doc {
    return { ...partial };
  }

  merge(entity: Doc, ...parts: Doc[]): Doc {
    for (const part of parts) {
      for (const [key, value] of Object.entries(part)) {
        // TypeORM's merge skips undefined (it never clears a column).
        if (value !== undefined) {
          entity[key] = value;
        }
      }
    }
    return entity;
  }

  async save(entity: Doc): Promise<Doc> {
    this.faults.hit(`${this.name}.save`);
    await this.scheduler.tick();

    const now = this.clock();
    const existingId = entity.id as ObjectId | undefined;
    const key = existingId?.toHexString();
    const current = key ? this.docs.get(key) : undefined;

    if (current) {
      const next = clone(current);
      for (const [field, value] of Object.entries(entity)) {
        if (value !== undefined) {
          next[field] = value;
        }
      }
      if (this.hasUpdatedAt) {
        next.updatedAt ??= now;
      }
      this.docs.set(key as string, next);
      return clone(next);
    }

    for (const field of this.uniqueFields) {
      const duplicate = [...this.docs.values()].some((doc) =>
        scalarEquals(doc[field], entity[field]),
      );
      if (duplicate) {
        throw Object.assign(
          new Error(`E11000 duplicate key error: ${this.name}.${field}`),
          { code: 11000 },
        );
      }
    }

    const id = existingId ?? new ObjectId();
    const stored: Doc = { ...entity, id, createdAt: entity.createdAt ?? now };
    if (this.hasUpdatedAt) {
      stored.updatedAt ??= now;
    }
    this.docs.set(id.toHexString(), stored);
    this.insertionSeq += 1;
    this.seq.set(id.toHexString(), this.insertionSeq);
    return clone(stored);
  }

  /** Atomic single-document update: match + apply happen in one synchronous step. */
  async updateOne(
    where: Doc,
    update: { $set: Doc; $unset?: Doc },
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    this.faults.hit(`${this.name}.save`);
    await this.scheduler.tick();

    for (const [key, doc] of this.docs.entries()) {
      if (matches(doc, where)) {
        const next = clone(doc);
        for (const [field, value] of Object.entries(update.$set)) {
          if (value !== undefined) {
            next[field] = value;
          }
        }
        for (const field of Object.keys(update.$unset ?? {})) {
          delete next[field];
        }
        this.docs.set(key, next);
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }

    return { matchedCount: 0, modifiedCount: 0 };
  }

  async deleteMany(where: Doc): Promise<void> {
    this.faults.hit(`${this.name}.save`);
    await this.scheduler.tick();

    for (const [key, doc] of [...this.docs.entries()]) {
      if (matches(doc, where)) {
        this.docs.delete(key);
      }
    }
  }

  async findOneBy(where: Doc): Promise<Doc | null> {
    this.faults.hit(`${this.name}.find`);
    await this.scheduler.tick();

    for (const doc of this.docs.values()) {
      if (matches(doc, where)) {
        return clone(doc);
      }
    }
    return null;
  }

  async find(options: {
    where?: Doc;
    order?: Record<string, 'ASC' | 'DESC'>;
    take?: number;
  }): Promise<Doc[]> {
    this.faults.hit(`${this.name}.find`);
    await this.scheduler.tick();

    let rows = [...this.docs.values()].filter((doc) =>
      matches(doc, options.where ?? {}),
    );

    const [orderField, direction] = Object.entries(options.order ?? {})[0] ?? [];
    if (orderField) {
      const sign = direction === 'DESC' ? -1 : 1;
      rows = rows.sort((a, b) => {
        for (const [field, dir] of Object.entries(options.order ?? {})) {
          const left = a[field];
          const right = b[field];
          const byField = left == null || right == null
            ? Number(left != null) - Number(right != null)
            : compare(left, right);
          if (byField !== 0) return dir === 'DESC' ? -byField : byField;
        }
        // Equal timestamps: later insertion is "newer".
        return (
          sign *
          ((this.seq.get((a.id as ObjectId).toHexString()) ?? 0) -
            (this.seq.get((b.id as ObjectId).toHexString()) ?? 0))
        );
      });
    }

    return rows.slice(0, options.take).map(clone);
  }
}

/* -------------------------------------------------------------------------- */
/* Redis / RabbitMQ / S3 / OneSignal                                          */
/* -------------------------------------------------------------------------- */

/** Mirrors RedisService's JSON (de)serialisation, which is where bugs hide. */
export class FakeRedis {
  readonly store = new Map<string, string>();

  constructor(
    private readonly scheduler: Scheduler,
    private readonly faults: Faults,
  ) {}

  reset(): void {
    this.store.clear();
  }

  async get<T>(key: string): Promise<T | undefined> {
    this.faults.hit('redis.get');
    await this.scheduler.tick();
    const value = this.store.get(key);
    return value ? (JSON.parse(value) as T) : undefined;
  }

  async set(key: string, value: unknown, _ttlSeconds?: number): Promise<void> {
    this.faults.hit('redis.set');
    await this.scheduler.tick();
    this.store.set(key, JSON.stringify(value));
  }

  /** SET NX: the check and the write happen in one step, like Redis. TTL is not modelled. */
  async setIfAbsent(
    key: string,
    value: unknown,
    _ttlSeconds: number,
  ): Promise<boolean> {
    this.faults.hit('redis.set');
    await this.scheduler.tick();
    if (this.store.has(key)) {
      return false;
    }
    this.store.set(key, JSON.stringify(value));
    return true;
  }

  async del(key: string): Promise<void> {
    this.faults.hit('redis.del');
    await this.scheduler.tick();
    this.store.delete(key);
  }
}

export interface PublishedMessage {
  routingKey: string;
  payload: Record<string, unknown>;
}

export type DeliveryOutcome = 'acked' | 'nacked' | 'unrouted';

export class FakeRabbit {
  readonly published: PublishedMessage[] = [];
  private readonly handlers = new Map<
    string,
    (payload: unknown) => Promise<void> | void
  >();

  constructor(private readonly faults: Faults) {}

  reset(): void {
    this.published.length = 0;
  }

  publish(routingKey: string, payload: unknown): void {
    this.faults.hit('rabbit.publish');
    // Round-trip through JSON exactly like the real publisher does.
    this.published.push({
      routingKey,
      payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
    });
  }

  async subscribe(
    queue: string,
    _routingKey: string,
    handler: (payload: unknown) => Promise<void> | void,
  ): Promise<void> {
    this.handlers.set(queue, handler);
  }

  /**
   * Mirrors RabbitMQService.subscribe's consume callback: JSON-decode the raw
   * bytes, run the handler, ack on success, nack-without-requeue on error.
   */
  async deliverRaw(queue: string, body: string): Promise<DeliveryOutcome> {
    const handler = this.handlers.get(queue);
    if (!handler) {
      return 'unrouted';
    }

    try {
      await handler(JSON.parse(body));
      return 'acked';
    } catch {
      return 'nacked';
    }
  }

  deliver(queue: string, payload: unknown): Promise<DeliveryOutcome> {
    return this.deliverRaw(queue, JSON.stringify(payload));
  }

  ofType(routingKey: string): PublishedMessage[] {
    return this.published.filter((m) => m.routingKey === routingKey);
  }
}

export class FakeS3 {
  readonly uploads: UploadableFile[] = [];

  constructor(private readonly faults: Faults) {}

  reset(): void {
    this.uploads.length = 0;
  }

  async uploadPaymentReceipt(file: UploadableFile): Promise<UploadedReceipt> {
    this.faults.hit('s3.upload');
    this.uploads.push(file);
    const key = `payment-receipts/fuzz/${randomUUID()}`;
    return { receiptKey: key, receiptUrl: `https://s3.fuzz.invalid/${key}` };
  }
}

export class FakeOneSignal {
  readonly notifications: NotifyInput[] = [];

  reset(): void {
    this.notifications.length = 0;
  }

  // The real service never throws (see one-signal.service.ts); neither does this.
  async notify(input: NotifyInput): Promise<void> {
    this.notifications.push(input);
  }
}
