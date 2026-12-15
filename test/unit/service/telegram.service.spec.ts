import { Logger } from '@nestjs/common';
import { TelegramService } from '../../../src/service/telegram.service';

describe('TelegramService', () => {
  const originalEnv = process.env;
  let fetchSpy: jest.SpyInstance<
    Promise<Response>,
    [RequestInfo | URL, RequestInit?]
  >;

  beforeEach(() => {
    process.env = { ...originalEnv };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does nothing when TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing', async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;

    const service = new TelegramService();
    await service.notifyPayment({ subscriptionId: 'sub-1' });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends JSON sendMessage when no receipt is attached', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-123';
    process.env.TELEGRAM_CHAT_ID = '-100555';
    process.env.TELEGRAM_MESSAGE_THREAD_ID = '9';

    const service = new TelegramService();
    await service.notifyPayment({
      subscriptionId: 'sub-1',
      userId: 'u-1',
      paymentId: 'pay-1',
      amount: 99,
      currency: 'USD',
      planName: 'Pro',
      tokens: 1200,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.telegram.org/botbot-123/sendMessage',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body,
    ) as Record<string, unknown>;
    expect(body.chat_id).toBe('-100555');
    expect(body.message_thread_id).toBe(9);
    expect(body.text).toContain('Plan: Pro');
    expect(body.text).toContain('Amount: 99 USD');
    expect(body.text).toContain('Tokens: 1200');
  });

  it('uses sendPhoto for image receipts and sendDocument for PDFs', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-123';
    process.env.TELEGRAM_CHAT_ID = '-100555';
    process.env.TELEGRAM_MESSAGE_THREAD_ID = '4';

    const service = new TelegramService();

    await service.notifyPayment({
      subscriptionId: 'sub-1',
      receipt: {
        buffer: Buffer.from([0xff, 0xd8, 0xff]),
        mimetype: 'image/jpeg',
        filename: 'receipt.jpg',
      },
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      'https://api.telegram.org/botbot-123/sendPhoto',
      expect.objectContaining({ method: 'POST' }),
    );
    const photoForm = fetchSpy.mock.calls[0]?.[1]?.body as FormData;
    expect(photoForm).toBeInstanceOf(FormData);
    expect(photoForm.get('chat_id')).toBe('-100555');
    expect(photoForm.get('message_thread_id')).toBe('4');
    expect(photoForm.get('photo')).not.toBeNull();

    await service.notifyPayment({
      subscriptionId: 'sub-2',
      receipt: {
        buffer: Buffer.from('%PDF-1.7%%EOF'),
        mimetype: 'application/pdf',
        filename: 'receipt.pdf',
      },
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      'https://api.telegram.org/botbot-123/sendDocument',
      expect.objectContaining({ method: 'POST' }),
    );
    const docForm = fetchSpy.mock.calls[1]?.[1]?.body as FormData;
    expect(docForm).toBeInstanceOf(FormData);
    expect(docForm.get('document')).not.toBeNull();
  });

  it('swallows HTTP non-ok and network errors safely', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-123';
    process.env.TELEGRAM_CHAT_ID = '-100555';
    fetchSpy
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
      .mockRejectedValueOnce(new Error('network timeout'));

    const service = new TelegramService();

    await expect(
      service.notifyPayment({ subscriptionId: 'sub-1' }),
    ).resolves.toBeUndefined();
    await expect(
      service.notifyPayment({ subscriptionId: 'sub-2' }),
    ).resolves.toBeUndefined();
  });
});
