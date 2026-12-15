import { Logger } from '@nestjs/common';

const ackMock = jest.fn();
const assertExchangeMock = jest.fn();
const assertQueueMock = jest.fn();
const bindQueueMock = jest.fn();
const consumeMock = jest.fn();
const publishMock = jest.fn();
const sendToQueueMock = jest.fn<
  boolean,
  [string, Buffer, { headers?: Record<string, unknown> }?]
>();
const channelCloseMock = jest.fn();
const connectionCloseMock = jest.fn();
const connectionOnMock = jest.fn();

const fakeChannel = {
  ack: ackMock,
  assertExchange: assertExchangeMock,
  assertQueue: assertQueueMock,
  bindQueue: bindQueueMock,
  consume: consumeMock,
  publish: publishMock,
  sendToQueue: sendToQueueMock,
  close: channelCloseMock,
};

jest.mock('amqplib', () => ({
  connect: jest.fn(() =>
    Promise.resolve({
      on: connectionOnMock,
      createChannel: jest.fn(() => Promise.resolve(fakeChannel)),
      close: connectionCloseMock,
    }),
  ),
}));

import { RabbitMQService } from '../../../src/utils/rabbitmq.service';

describe('RabbitMQService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      RABBITMQ_EXCHANGE: 'autofik.billing',
      RABBITMQ_RETRY_DELAY_MS: '5000',
      RABBITMQ_MAX_RETRIES: '2',
    };
    assertExchangeMock.mockResolvedValue(undefined);
    assertQueueMock.mockResolvedValue(undefined);
    bindQueueMock.mockResolvedValue(undefined);
    channelCloseMock.mockResolvedValue(undefined);
    connectionCloseMock.mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

  it('throws if publish is called before initialization', () => {
    const service = new RabbitMQService();
    expect(() => service.publish('subscription.approved', { a: 1 })).toThrow(
      'RabbitMQ channel is not initialized',
    );
  });

  it('connects, asserts exchange, publishes JSON payloads, and closes cleanly', async () => {
    const service = new RabbitMQService();
    await service.onModuleInit();

    expect(assertExchangeMock).toHaveBeenCalledWith(
      'autofik.billing',
      'topic',
      { durable: true },
    );

    service.publish('subscription.approved', { ok: true });
    expect(publishMock).toHaveBeenCalledWith(
      'autofik.billing',
      'subscription.approved',
      Buffer.from('{"ok":true}'),
      { contentType: 'application/json', persistent: true },
    );

    await service.onModuleDestroy();
    expect(channelCloseMock).toHaveBeenCalledTimes(1);
    expect(connectionCloseMock).toHaveBeenCalledTimes(1);
  });

  it('subscribes, declares retry/dead queues, and routes successes, retries, and dead letters', async () => {
    let onMessage!: (msg: unknown) => void;
    consumeMock.mockImplementation((_q: string, cb: (msg: unknown) => void) => {
      onMessage = cb;
      return Promise.resolve({ consumerTag: 'ctag-1' });
    });

    const service = new RabbitMQService();
    await service.onModuleInit();

    const handler = jest.fn();
    await service.subscribe('sub.q', 'billing.*', handler, {
      isPermanentError: (err) =>
        err instanceof Error && err.message.startsWith('PERMANENT'),
    });

    expect(assertQueueMock).toHaveBeenCalledWith('sub.q', { durable: true });
    expect(bindQueueMock).toHaveBeenCalledWith(
      'sub.q',
      'autofik.billing',
      'billing.*',
    );
    expect(assertQueueMock).toHaveBeenCalledWith('sub.q.retry', {
      durable: true,
      arguments: {
        'x-message-ttl': 5000,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': 'sub.q',
      },
    });
    expect(assertQueueMock).toHaveBeenCalledWith('sub.q.dead', {
      durable: true,
    });

    onMessage(null);
    expect(handler).not.toHaveBeenCalled();

    onMessage({
      content: Buffer.from('{bad-json'),
      fields: { routingKey: 'billing.test' },
      properties: { headers: {} },
    });
    expect(sendToQueueMock).toHaveBeenLastCalledWith(
      'sub.q.dead',
      Buffer.from('{bad-json'),
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-retry-count': 0,
          'x-original-routing-key': 'billing.test',
        }) as unknown,
      }),
    );
    expect(ackMock).toHaveBeenCalledTimes(1);

    handler.mockResolvedValueOnce(undefined);
    onMessage({ content: Buffer.from('{"id":1}') });
    await flushPromises();
    expect(handler).toHaveBeenCalledWith({ id: 1 });
    expect(ackMock).toHaveBeenCalledTimes(2);

    handler.mockRejectedValueOnce(new Error('db timeout'));
    onMessage({
      content: Buffer.from('{"id":2}'),
      fields: { routingKey: 'billing.renew' },
      properties: { headers: { 'x-death': [{ count: 1 }] } },
    });
    await flushPromises();
    expect(sendToQueueMock).toHaveBeenLastCalledWith(
      'sub.q.retry',
      Buffer.from('{"id":2}'),
      expect.any(Object),
    );
    const retryOpts = sendToQueueMock.mock.calls.at(-1)?.[2] as {
      headers: Record<string, unknown>;
    };
    expect(retryOpts.headers['x-death']).toBeUndefined();
    expect(retryOpts.headers['x-retry-count']).toBe(1);

    handler.mockRejectedValueOnce(new Error('PERMANENT: bad schema'));
    onMessage({
      content: Buffer.from('{"id":3}'),
      fields: { routingKey: 'billing.renew' },
      properties: { headers: {} },
    });
    await flushPromises();
    expect(sendToQueueMock).toHaveBeenLastCalledWith(
      'sub.q.dead',
      Buffer.from('{"id":3}'),
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-dead-reason': 'PERMANENT: bad schema',
        }) as unknown,
      }),
    );

    handler.mockRejectedValueOnce(new Error('still down'));
    onMessage({
      content: Buffer.from('{"id":4}'),
      fields: { routingKey: 'billing.renew' },
      properties: { headers: { 'x-retry-count': 2 } },
    });
    await flushPromises();
    expect(sendToQueueMock).toHaveBeenLastCalledWith(
      'sub.q.dead',
      Buffer.from('{"id":4}'),
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-retry-count': 2,
          'x-dead-reason': 'still down',
        }) as unknown,
      }),
    );
  });

  it('swallows channel ack/sendToQueue errors without unhandled rejections', async () => {
    let onMessage!: (msg: unknown) => void;
    consumeMock.mockImplementation((_q: string, cb: (msg: unknown) => void) => {
      onMessage = cb;
      return Promise.resolve({ consumerTag: 'ctag-2' });
    });

    const service = new RabbitMQService();
    await service.onModuleInit();

    const handler = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('handler fail'));
    await service.subscribe('sub.q', 'billing.*', handler);

    ackMock.mockImplementationOnce(() => {
      throw new Error('channel closed');
    });
    onMessage({ content: Buffer.from('{"ok":1}') });
    await flushPromises();

    sendToQueueMock.mockImplementationOnce(() => {
      throw new Error('channel closed');
    });
    onMessage({ content: Buffer.from('{"ok":2}') });
    await flushPromises();
  });
});
