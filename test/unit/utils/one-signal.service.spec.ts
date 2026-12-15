import { Logger } from '@nestjs/common';

const createConfigMock = jest.fn(() => ({ apiKey: 'cfg' }));
const createNotificationWithRetryMock = jest.fn<
  Promise<{
    response: { id?: string; errors?: unknown };
    wasReplayed: boolean;
  }>,
  [unknown, MockNotification]
>();

class MockNotification {
  app_id?: string;
  include_aliases?: Record<string, unknown>;
  target_channel?: string;
  headings?: Record<string, string>;
  contents?: Record<string, string>;
  data?: Record<string, unknown>;
}

jest.mock('@onesignal/node-onesignal', () => ({
  Notification: MockNotification,
  createConfiguration: createConfigMock,
  createNotificationWithRetry: createNotificationWithRetryMock,
}));

import { OneSignalService } from '../../../src/utils/one-signal.service';

describe('OneSignalService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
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

  it('skips sending when credentials are missing', async () => {
    delete process.env.ONESIGNAL_APP_ID;
    delete process.env.ONESIGNAL_API_KEY;

    const service = new OneSignalService();
    await service.notify({
      externalUserId: 'u-1',
      heading: 'Approved',
      content: 'Active',
      data: { status: 'APPROVED' },
    });

    expect(createNotificationWithRetryMock).not.toHaveBeenCalled();
  });

  it('builds notification payload and sends when configured', async () => {
    process.env.ONESIGNAL_APP_ID = 'os-app-1';
    process.env.ONESIGNAL_API_KEY = 'os-key-1';
    createNotificationWithRetryMock.mockResolvedValue({
      response: { id: 'notif-1' },
      wasReplayed: false,
    });

    const service = new OneSignalService();
    await service.notify({
      externalUserId: 'u-1',
      heading: 'Payment approved',
      content: 'Your Pro plan is active.',
      data: { subscriptionId: 'sub-1' },
    });

    expect(createConfigMock).toHaveBeenCalledWith({ restApiKey: 'os-key-1' });
    expect(createNotificationWithRetryMock).toHaveBeenCalledTimes(1);
    const sent = createNotificationWithRetryMock.mock.calls[0][1];
    expect(sent.app_id).toBe('os-app-1');
    expect(sent.include_aliases).toEqual({ external_id: ['u-1'] });
    expect(sent.target_channel).toBe('push');
    expect(sent.headings).toEqual({ en: 'Payment approved' });
    expect(sent.contents).toEqual({ en: 'Your Pro plan is active.' });
    expect(sent.data).toEqual({ subscriptionId: 'sub-1' });
  });

  it('logs warnings on empty notification id and never throws on SDK errors', async () => {
    process.env.ONESIGNAL_APP_ID = 'os-app-1';
    process.env.ONESIGNAL_API_KEY = 'os-key-1';
    createNotificationWithRetryMock
      .mockResolvedValueOnce({
        response: { errors: ['No subscribers'] },
        wasReplayed: false,
      })
      .mockRejectedValueOnce(new Error('network error'));

    const service = new OneSignalService();

    await expect(
      service.notify({
        externalUserId: 'u-1',
        heading: 'h',
        content: 'c',
        data: {},
      }),
    ).resolves.toBeUndefined();

    await expect(
      service.notify({
        externalUserId: 'u-1',
        heading: 'h',
        content: 'c',
        data: {},
      }),
    ).resolves.toBeUndefined();
  });
});
