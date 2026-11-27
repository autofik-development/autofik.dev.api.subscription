import { Logger } from '@nestjs/common';

const connectMock = jest.fn();
const quitMock = jest.fn();
const getMock = jest.fn();
const setMock = jest.fn();
const delMock = jest.fn();
const onMock = jest.fn();
const redisCtorMock = jest.fn();

jest.mock('ioredis', () => ({
  __esModule: true,
  default: class {
    constructor(opts: unknown) {
      redisCtorMock(opts);
    }
    on = onMock;
    connect = connectMock;
    quit = quitMock;
    get = getMock;
    set = setMock;
    del = delMock;
  },
}));

import { RedisService } from '../../../src/utils/redis.service';

describe('RedisService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('connects on init, disconnects on destroy, and exposes client', async () => {
    connectMock.mockResolvedValue(undefined);
    quitMock.mockResolvedValue('OK');

    const service = new RedisService();
    await service.onModuleInit();
    await service.onModuleDestroy();

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(quitMock).toHaveBeenCalledTimes(1);
    expect(service.getClient()).toBeDefined();
  });

  it('gets parsed JSON or undefined and rethrows errors', async () => {
    getMock
      .mockResolvedValueOnce(JSON.stringify({ id: 'sub-1' }))
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('redis down'));

    const service = new RedisService();

    await expect(service.get<{ id: string }>('k1')).resolves.toEqual({
      id: 'sub-1',
    });
    await expect(service.get('k2')).resolves.toBeUndefined();
    await expect(service.get('k3')).rejects.toThrow('redis down');
  });

  it('sets values with or without TTL and rethrows errors', async () => {
    setMock.mockResolvedValue('OK');
    const service = new RedisService();

    await service.set('k1', { ok: true }, 60);
    expect(setMock).toHaveBeenCalledWith('k1', '{"ok":true}', 'EX', 60);

    await service.set('k2', { ok: false });
    expect(setMock).toHaveBeenCalledWith('k2', '{"ok":false}');

    setMock.mockRejectedValueOnce(new Error('write failed'));
    await expect(service.set('k3', 1)).rejects.toThrow('write failed');
  });

  it('handles setIfAbsent lock semantics and del', async () => {
    setMock.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    delMock
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('del err'));
    const service = new RedisService();

    await expect(service.setIfAbsent('lock', 1, 10)).resolves.toBe(true);
    expect(setMock).toHaveBeenCalledWith('lock', '1', 'EX', 10, 'NX');

    await expect(service.setIfAbsent('lock', 1, 10)).resolves.toBe(false);

    await expect(service.del('lock')).resolves.toBeUndefined();
    await expect(service.del('lock')).rejects.toThrow('del err');
  });
});
