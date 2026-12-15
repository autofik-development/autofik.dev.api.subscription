import { BadRequestException, Logger } from '@nestjs/common';

interface PutCommandLike {
  input: Record<string, unknown>;
}

const sendMock = jest.fn<Promise<unknown>, [PutCommandLike]>();
const s3ClientCtorMock = jest.fn();

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    constructor(opts: unknown) {
      s3ClientCtorMock(opts);
    }
    send(command: PutCommandLike) {
      return sendMock(command);
    }
  },
  PutObjectCommand: class {
    constructor(public readonly input: Record<string, unknown>) {}
  },
}));

import { S3Service } from '../../../src/utils/s3.service';

describe('S3Service', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('throws BadRequestException when S3_BUCKET_NAME is empty', async () => {
    process.env.S3_BUCKET_NAME = '';
    const s3 = new S3Service();

    await expect(
      s3.uploadPaymentReceipt({
        originalname: 'receipt.jpg',
        mimetype: 'image/jpeg',
        buffer: Buffer.from('img'),
        size: 3,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('uploads receipt with safe key and builds publicUrl without double slashes', async () => {
    process.env.S3_BUCKET_NAME = 'my-bucket';
    process.env.S3_REGION = 'ap-southeast-1';
    process.env.S3_FILE_URL = 'https://cdn.example.com/files/';
    process.env.S3_ENDPOINT = 'http://minio:9000';
    process.env.S3_FORCE_PATH_STYLE = 'true';
    process.env.S3_ACCESS_KEY_ID = 'ak';
    process.env.S3_SECRET_ACCESS_KEY = 'sk';
    sendMock.mockResolvedValue({});

    const s3 = new S3Service();
    const res = await s3.uploadPaymentReceipt({
      originalname: '../evil/receipt.png',
      mimetype: 'image/png',
      buffer: Buffer.from('pngdata'),
      size: 7,
    });

    expect(s3ClientCtorMock).toHaveBeenCalledWith({
      region: 'ap-southeast-1',
      endpoint: 'http://minio:9000',
      forcePathStyle: true,
      credentials: { accessKeyId: 'ak', secretAccessKey: 'sk' },
    });
    expect(res.receiptKey).toMatch(
      /^payment-receipts\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.png$/,
    );
    expect(res.receiptUrl).toBe(
      `https://cdn.example.com/files/${res.receiptKey}`,
    );
    expect(sendMock).toHaveBeenCalledTimes(1);
    const cmd = sendMock.mock.calls[0][0];
    expect(cmd.input).toEqual({
      Bucket: 'my-bucket',
      Key: res.receiptKey,
      Body: Buffer.from('pngdata'),
      ContentType: 'image/png',
    });
  });

  it('drops unsafe extensions and falls back to AWS S3 URL when S3_FILE_URL is unset', async () => {
    process.env.S3_BUCKET_NAME = 'prod-bucket';
    process.env.S3_REGION = 'us-west-2';
    delete process.env.S3_FILE_URL;
    sendMock.mockResolvedValue({});

    const s3 = new S3Service();
    const res = await s3.uploadPaymentReceipt({
      originalname: 'receipt.jpg?foo=1#bar',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('data'),
      size: 4,
    });

    expect(res.receiptKey).toMatch(
      /^payment-receipts\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}$/,
    );
    expect(res.receiptUrl).toBe(
      `https://prod-bucket.s3.us-west-2.amazonaws.com/${res.receiptKey}`,
    );
  });

  it('logs and rethrows when S3Client.send fails', async () => {
    process.env.S3_BUCKET_NAME = 'my-bucket';
    sendMock.mockRejectedValue(new Error('S3 unreachable'));

    const s3 = new S3Service();
    await expect(
      s3.uploadPaymentReceipt({
        originalname: 'r.jpg',
        mimetype: 'image/jpeg',
        buffer: Buffer.from('data'),
        size: 4,
      }),
    ).rejects.toThrow('S3 unreachable');
  });
});
