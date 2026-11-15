import { Logger } from '@nestjs/common';
import fc from 'fast-check';
import { stringArb } from '../support/arbitraries';
import { fcParams, scaled } from '../support/config';
import { knownBug } from '../support/knownBug';

// ---- RabbitMQ: real RabbitMQService over a mocked amqplib ------------------
interface FakeChannel {
  ack: jest.Mock;
  nack: jest.Mock;
  consume: jest.Mock;
  assertExchange: jest.Mock;
  assertQueue: jest.Mock;
  bindQueue: jest.Mock;
  publish: jest.Mock;
  sendToQueue: jest.Mock;
  close: jest.Mock;
}
const channel: FakeChannel = {
  ack: jest.fn(),
  nack: jest.fn(),
  consume: jest.fn(),
  assertExchange: jest.fn().mockResolvedValue(undefined),
  assertQueue: jest.fn().mockResolvedValue(undefined),
  bindQueue: jest.fn().mockResolvedValue(undefined),
  publish: jest.fn().mockReturnValue(true),
  sendToQueue: jest.fn().mockReturnValue(true),
  close: jest.fn().mockResolvedValue(undefined),
};
jest.mock('amqplib', () => ({
  connect: jest.fn().mockResolvedValue({
    on: jest.fn(),
    createChannel: jest.fn().mockImplementation(() => Promise.resolve(channel)),
    close: jest.fn().mockResolvedValue(undefined),
  }),
}));

// ---- OneSignal: real OneSignalService over a mocked SDK --------------------
const sendNotification = jest.fn();
jest.mock('@onesignal/node-onesignal', () => ({
  Notification: class {},
  createConfiguration: jest.fn().mockReturnValue({}),
  createNotificationWithRetry: (...args: unknown[]) => sendNotification(...args),
}));

Logger.overrideLogger(false);
process.env.ONESIGNAL_APP_ID = 'app-id-fuzz';
process.env.ONESIGNAL_API_KEY = 'api-key-fuzz';

import { OneSignalService } from '../../../src/utils/one-signal.service';
import { RabbitMQService } from '../../../src/utils/rabbitmq.service';

describe('RabbitMQService consumer (real class, mocked amqplib) [unit fuzz]', () => {
  let service: RabbitMQService;
  let onMessage: (msg: { content: Buffer } | null) => void;
  let handler: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    channel.consume.mockImplementation((_q: string, cb: typeof onMessage) => {
      onMessage = cb;
      return Promise.resolve({ consumerTag: 'tag' });
    });
    service = new RabbitMQService();
    await service.onModuleInit();
    handler = jest.fn().mockResolvedValue(undefined);
    await service.subscribe('q', 'k.*', handler);
  });

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('a well-formed message is handled and acked exactly once', async () => {
    onMessage({ content: Buffer.from('{"a":1}') });
    await flush();
    expect(handler).toHaveBeenCalledWith({ a: 1 });
    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('a handler failure is moved to q.retry (x-retry-count 1) and the original acked - never requeued in place', async () => {
    handler.mockRejectedValue(new Error('boom'));
    onMessage({ content: Buffer.from('{"a":1}') });
    await flush();
    expect(channel.sendToQueue).toHaveBeenCalledWith(
      'q.retry',
      expect.any(Buffer),
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-retry-count': 1 }),
      }),
    );
    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('still failing after 3 retries: parked in q.dead with the reason', async () => {
    handler.mockRejectedValue(new Error('mongo down'));
    onMessage({
      content: Buffer.from('{"a":1}'),
      properties: { headers: { 'x-retry-count': 3 } },
    } as never);
    await flush();
    expect(channel.sendToQueue).toHaveBeenCalledWith(
      'q.dead',
      expect.any(Buffer),
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-retry-count': 3,
          'x-dead-reason': 'mongo down',
        }),
      }),
    );
  });

  it('declares q.retry (10s, then back to q) and q.dead next to the queue', () => {
    expect(channel.assertQueue).toHaveBeenCalledWith('q.retry', {
      durable: true,
      arguments: {
        'x-message-ttl': 10_000,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': 'q',
      },
    });
    expect(channel.assertQueue).toHaveBeenCalledWith('q.dead', {
      durable: true,
    });
  });

  // Same root cause as the non-JSON case below: only the promise chain is guarded.
  it('[B-10] a handler that throws synchronously is nacked, not thrown out of the consumer', async () => {
    handler.mockImplementation(() => {
      throw new Error('sync boom');
    });
    expect(() => onMessage({ content: Buffer.from('{"a":1}') })).not.toThrow();
    await flush();
    expect(channel.sendToQueue).toHaveBeenCalledWith(
      'q.retry',
      expect.any(Buffer),
      expect.anything(),
    );
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });

  it('a null (consumer-cancelled) delivery is ignored', () => {
    expect(() => onMessage(null)).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it('every message is acked or nacked exactly once, whatever the handler outcome', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('resolve', 'reject'), async (mode) => {
        jest.clearAllMocks();
        handler.mockReset();
        if (mode === 'resolve') handler.mockResolvedValue(undefined);
        if (mode === 'reject') handler.mockRejectedValue(new Error('x'));
        onMessage({ content: Buffer.from('{}') });
        await flush();
        expect(channel.ack.mock.calls.length + channel.nack.mock.calls.length).toBe(1);
      }),
      fcParams({ numRuns: scaled(20) }),
    );
  });

  // KNOWN BUG B-10: the consume callback does JSON.parse(...) *outside* the
  // promise chain, so a message whose body is not valid JSON throws
  // synchronously out of the amqplib callback: it is never acked or nacked
  // (stays unacked until the channel dies) and the exception escapes into the
  // amqplib dispatcher - an uncaught-exception crash of the process.
  it('[B-10] a non-JSON message is nacked (dead-lettered) instead of throwing out of the consumer', async () => {
    await fc.assert(
      fc.asyncProperty(
        stringArb(80).filter((s) => {
          try {
            JSON.parse(s);
            return false;
          } catch {
            return true;
          }
        }),
        async (garbage) => {
          jest.clearAllMocks();
          expect(() => onMessage({ content: Buffer.from(garbage) })).not.toThrow();
          await flush();
          // never retried: straight to the dead queue, then acked
          expect(channel.sendToQueue).toHaveBeenCalledTimes(1);
          expect(channel.sendToQueue.mock.calls[0][0]).toBe('q.dead');
          expect(channel.ack).toHaveBeenCalledTimes(1);
          expect(handler).not.toHaveBeenCalled();
        },
      ),
      fcParams({ numRuns: scaled(40) }),
    );
  });

  it('publish serialises to JSON, persistent, on the configured exchange', () => {
    service.publish('some.key', { a: 1 });
    expect(channel.publish).toHaveBeenCalledWith(
      expect.any(String),
      'some.key',
      Buffer.from('{"a":1}'),
      { contentType: 'application/json', persistent: true },
    );
  });

  it('publish of an unserialisable payload throws instead of silently dropping the event', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => service.publish('k', cyclic)).toThrow();
    expect(channel.publish).not.toHaveBeenCalled();
  });

  it('publish before the channel exists throws (no silent loss)', () => {
    expect(() => new RabbitMQService().publish('k', {})).toThrow(/not initialized/);
  });
});

describe('OneSignalService (real class, mocked SDK) [unit fuzz]', () => {
  const service = new OneSignalService();
  beforeEach(() => sendNotification.mockReset());

  it('NEVER throws, whatever the SDK does (a push failure must not break the caller)', async () => {
    const outcomes: Array<() => Promise<unknown>> = [
      () => Promise.reject(new Error('timeout')),
      () => Promise.reject('a string, not an Error'),
      () => Promise.reject(undefined),
      () => Promise.resolve({ response: { id: 'n1' }, wasReplayed: false }),
      () => Promise.resolve({ response: { errors: ['No subscribers'] }, wasReplayed: true }),
      () => Promise.resolve({ response: {}, wasReplayed: false }),
      () => Promise.resolve({ response: { id: '', errors: { invalid_aliases: 1 } } }),
      () => Promise.resolve(undefined), // malformed SDK result
      () => Promise.resolve({}), // missing response
      () => { throw new Error('sync throw'); },
    ];
    for (const outcome of outcomes) {
      sendNotification.mockImplementation(outcome);
      await expect(
        service.notify({ externalUserId: 'u', heading: 'h', content: 'c', data: {} }),
      ).resolves.toBeUndefined();
    }
  });

  it('hostile heading / content / user id strings are passed through safely and never throw', async () => {
    sendNotification.mockResolvedValue({ response: { id: 'ok' }, wasReplayed: false });
    await fc.assert(
      fc.asyncProperty(stringArb(), stringArb(), stringArb(), async (user, heading, content) => {
        await expect(
          service.notify({ externalUserId: user, heading, content, data: { k: heading } }),
        ).resolves.toBeUndefined();
        const sent = sendNotification.mock.calls.at(-1)?.[1];
        expect(sent.include_aliases).toEqual({ external_id: [user] });
        expect(sent.target_channel).toBe('push');
      }),
      fcParams({ numRuns: scaled(100) }),
    );
  });

  it('without credentials it skips the call entirely', async () => {
    const saved = [process.env.ONESIGNAL_APP_ID, process.env.ONESIGNAL_API_KEY];
    process.env.ONESIGNAL_APP_ID = '';
    process.env.ONESIGNAL_API_KEY = '';
    const unconfigured = new OneSignalService();
    await unconfigured.notify({ externalUserId: 'u', heading: 'h', content: 'c', data: {} });
    expect(sendNotification).not.toHaveBeenCalled();
    [process.env.ONESIGNAL_APP_ID, process.env.ONESIGNAL_API_KEY] = saved as [string, string];
  });
});
