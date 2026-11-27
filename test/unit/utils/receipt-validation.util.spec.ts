import { BadRequestException } from '@nestjs/common';
import {
  ACCEPTED_RECEIPT_TYPES,
  MAX_RECEIPT_BYTES,
  assertTrustedReceiptReference,
  validateReceipt,
} from '../../../src/utils/receipt-validation.util';
import type { UploadableFile } from '../../../src/utils/s3.service';

const makeFile = (
  buffer: Buffer,
  overrides: Partial<UploadableFile> = {},
): UploadableFile => ({
  originalname: 'receipt.bin',
  mimetype: 'application/octet-stream',
  buffer,
  size: buffer.length,
  ...overrides,
});

const heifBuffer = (brand: string): Buffer => {
  const buf = Buffer.alloc(16, 0);
  buf.write('ftyp', 4, 'latin1');
  buf.write(brand, 8, 'latin1');
  return buf;
};

describe('receipt-validation.util', () => {
  describe('validateReceipt', () => {
    it('exports expected accepted MIME types and 15 MB limit', () => {
      expect(MAX_RECEIPT_BYTES).toBe(15 * 1024 * 1024);
      expect(ACCEPTED_RECEIPT_TYPES).toEqual([
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/heic',
        'application/pdf',
      ]);
    });

    it('accepts JPEG, PNG, WebP, HEIC/HEIF, and valid PDF regardless of declared mimetype', () => {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10]);
      const png = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
      ]);
      const webp = Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.from([0x10, 0x00, 0x00, 0x00]),
        Buffer.from('WEBP'),
      ]);
      const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

      expect(
        validateReceipt(
          makeFile(jpeg, {
            mimetype: 'application/octet-stream',
            originalname: 'photo.heic',
          }),
        ),
      ).toEqual({ mimetype: 'image/jpeg', extension: 'jpg' });

      expect(validateReceipt(makeFile(png))).toEqual({
        mimetype: 'image/png',
        extension: 'png',
      });

      expect(validateReceipt(makeFile(webp))).toEqual({
        mimetype: 'image/webp',
        extension: 'webp',
      });

      expect(
        validateReceipt(
          makeFile(heifBuffer('heic'), { originalname: 'IMG_001.JPG' }),
        ),
      ).toEqual({ mimetype: 'image/heic', extension: 'heic' });

      expect(validateReceipt(makeFile(heifBuffer('mif1')))).toEqual({
        mimetype: 'image/heic',
        extension: 'heic',
      });

      expect(validateReceipt(makeFile(pdf))).toEqual({
        mimetype: 'application/pdf',
        extension: 'pdf',
      });
    });

    it('rejects missing, empty, or oversized files', () => {
      expect(() =>
        validateReceipt(undefined as unknown as UploadableFile),
      ).toThrow(BadRequestException);

      expect(() => validateReceipt(makeFile(Buffer.alloc(0)))).toThrow(
        'The receipt file is empty',
      );

      const oversized = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff]),
        Buffer.alloc(MAX_RECEIPT_BYTES - 2, 0),
      ]);
      expect(() => validateReceipt(makeFile(oversized))).toThrow(
        'The receipt file exceeds 15 MB',
      );
    });

    it('rejects spoofed scripts, executables, MP4 video ftyp brands, and truncated PDFs', () => {
      expect(() =>
        validateReceipt(
          makeFile(Buffer.from('<html><script>alert(1)</script></html>'), {
            mimetype: 'image/jpeg',
            originalname: 'receipt.jpg',
          }),
        ),
      ).toThrow(BadRequestException);

      expect(() => validateReceipt(makeFile(heifBuffer('isom')))).toThrow(
        BadRequestException,
      );

      expect(() =>
        validateReceipt(makeFile(Buffer.from('%PDF-1.7\nno-eof-marker'))),
      ).toThrow(BadRequestException);
    });
  });

  describe('assertTrustedReceiptReference', () => {
    const base = 'https://cdn.test.invalid/receipts';

    it('allows empty/undefined references and valid storage URLs and keys', () => {
      expect(() => assertTrustedReceiptReference({}, base)).not.toThrow();
      expect(() =>
        assertTrustedReceiptReference(
          {
            receiptUrl:
              'https://cdn.test.invalid/receipts/payment-receipts/2026-11-15/abc.jpg',
            receiptKey: 'payment-receipts/2026-11-15/abc.jpg',
          },
          base,
        ),
      ).not.toThrow();
    });

    it('rejects untrusted hosts, protocols, userinfo, traversal, and missing base URL', () => {
      const badUrls = [
        'https://evil.example/receipts/a.jpg',
        'http://cdn.test.invalid/receipts/a.jpg',
        'javascript:alert(1)',
        'https://user:pass@cdn.test.invalid/receipts/a.jpg',
        'https://cdn.test.invalid/other/a.jpg',
        'https://cdn.test.invalid/receipts/',
        'https://cdn.test.invalid/receipts/../secret.jpg',
        'https://cdn.test.invalid/receipts/%2e%2e/secret.jpg',
        'https://cdn.test.invalid/receipts/a%5Cb.jpg',
      ];

      for (const receiptUrl of badUrls) {
        expect(() =>
          assertTrustedReceiptReference({ receiptUrl }, base),
        ).toThrow('Receipt must be uploaded to our storage');
      }

      expect(() =>
        assertTrustedReceiptReference(
          { receiptUrl: 'https://cdn.test.invalid/receipts/a.jpg' },
          '',
        ),
      ).toThrow('Receipt must be uploaded to our storage');

      const savedS3FileUrl = process.env.S3_FILE_URL;
      delete process.env.S3_FILE_URL;
      try {
        expect(() =>
          assertTrustedReceiptReference({
            receiptUrl: 'https://cdn.test.invalid/receipts/a.jpg',
          }),
        ).toThrow('Receipt must be uploaded to our storage');
      } finally {
        process.env.S3_FILE_URL = savedS3FileUrl;
      }
    });

    it('rejects invalid or path-traversal receiptKey values', () => {
      const badKeys = [
        '../other-user/r.jpg',
        '/absolute/path.jpg',
        '.hidden',
        'payment-receipts/a..b.jpg',
        'spaces not allowed.jpg',
        'a'.repeat(513),
        123,
      ];

      for (const receiptKey of badKeys) {
        expect(() =>
          assertTrustedReceiptReference({ receiptKey }, base),
        ).toThrow('Invalid receipt key');
      }
    });
  });
});
