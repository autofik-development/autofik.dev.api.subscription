import fc from 'fast-check';
import { HttpException } from '@nestjs/common';
import {
  MAX_RECEIPT_BYTES,
  validateReceipt,
} from '../../../src/utils/receipt-validation.util';
import { FUZZ, fcParams, scaled } from '../support/config';
import { USERS, authHeaders, createHarness, type Harness } from '../support/harness';
import {
  DECLARED_TYPES,
  DETECTED,
  NOT_RECEIPTS,
  RECEIPT_KINDS,
  receiptBytes,
  receiptFile,
  type ReceiptKind,
} from '../support/receipts';

/**
 * Receipt validation must protect storage WITHOUT blocking genuine customers:
 * the file type is decided from the file's bytes, never from the type or
 * filename the phone declares.
 */

const outcome = (fn: () => unknown): 'accepted' | number => {
  try {
    fn();
    return 'accepted';
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw new Error(`uncontrolled error: ${String(error)}`);
  }
};

describe('receipt validation - phone and app uploads [unit fuzz]', () => {
  it.each(
    RECEIPT_KINDS.flatMap((kind) =>
      DECLARED_TYPES[kind].map((declared) => [kind, declared] as [ReceiptKind, string]),
    ),
  )('accepts %s sent as %j', (kind, declared) => {
    expect(outcome(() => validateReceipt(receiptFile(kind, { mimetype: declared })))).toBe('accepted');
  });

  it('accepts every genuine format whatever type or filename the client declares, and types it by content', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...RECEIPT_KINDS),
        fc.nat({ max: 5_000 }),
        fc.oneof(fc.constantFrom(...Object.values(DECLARED_TYPES).flat()), fc.string(), fc.constantFrom(undefined, null, 0)),
        fc.string(),
        (kind, pad, declared, filename) => {
          const buffer = receiptBytes(kind, receiptBytes(kind).length + pad);
          const result = validateReceipt({
            originalname: filename,
            mimetype: declared as string,
            buffer,
            size: buffer.length,
          });
          expect(result).toEqual(DETECTED[kind]);
        },
      ),
      fcParams({ numRuns: scaled(200) }),
    );
  });

  it('accepts a file at the size limit and refuses one byte more', () => {
    for (const kind of ['jpeg-exif', 'heic', 'png'] as const) {
      const atLimit = receiptBytes(kind, MAX_RECEIPT_BYTES);
      expect(outcome(() => validateReceipt(receiptFile(kind, { buffer: atLimit })))).toBe('accepted');
      const over = receiptBytes(kind, MAX_RECEIPT_BYTES + 1);
      expect(outcome(() => validateReceipt(receiptFile(kind, { buffer: over })))).toBe(400);
    }
  });

  it('leaves room for a 50 MP phone photo (limit is at least 12 MB)', () => {
    expect(MAX_RECEIPT_BYTES).toBeGreaterThanOrEqual(12 * 1024 * 1024);
  });

  it.each(Object.entries(NOT_RECEIPTS))('refuses %s even when labelled as an image', (_name, buffer) => {
    for (const mimetype of ['image/jpeg', 'image/png', 'application/pdf', 'image/heic', 'application/octet-stream', '']) {
      expect(outcome(() => validateReceipt(receiptFile('png', { buffer, mimetype, originalname: 'receipt.jpg' })))).toBe(400);
    }
  });

  it('refuses an empty file and non-file input with a 400, never a crash', () => {
    expect(outcome(() => validateReceipt(receiptFile('png', { buffer: Buffer.alloc(0) })))).toBe(400);
    for (const bad of [undefined, null, {}, { buffer: 'x' }, { buffer: 5 }, { buffer: [1, 2] }]) {
      expect(outcome(() => validateReceipt(bad as never))).toBe(400);
    }
  });

  it('never accepts bytes that carry no receipt signature', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2_048 }), (bytes) => {
        const buffer = Buffer.from(bytes);
        const result = outcome(() => validateReceipt({ originalname: 'x', mimetype: 'image/png', buffer, size: buffer.length }));
        const signature =
          (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
          buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
          (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') ||
          buffer.subarray(4, 8).toString('latin1') === 'ftyp' ||
          buffer.subarray(0, 1024).includes('%PDF-');
        if (result === 'accepted') expect(signature).toBe(true);
      }),
      fcParams({ numRuns: scaled(300) }),
    );
  });
});

describe('receipt upload over HTTP - what a phone actually sends [integration fuzz]', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => h.reset(FUZZ.seed, 0));

  const user = authHeaders(USERS.mechanicA);
  const createDraft = async () =>
    (await h.http().post('/subscriptions').set(user).send({ planId: 'plan_mech_pro' })).body.data.id as string;
  const statusOfDraft = () => [...h.subs.docs.values()][0].status;

  const upload = (id: string, kind: ReceiptKind, filename: string, type: string | undefined, size?: number) =>
    h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', receiptBytes(kind, size), { filename, contentType: type });

  it.each([
    ['Android camera JPEG', 'jpeg-exif', 'IMG_20261003_101530.jpg', 'image/jpeg'],
    ['Android gallery pick (no real type)', 'jpeg-exif', 'image_picker_8F2A.jpg', 'application/octet-stream'],
    ['Android "image/jpg"', 'jpeg-exif', 'photo.jpg', 'image/jpg'],
    ['iPhone HEIC photo', 'heic', 'IMG_4821.HEIC', 'image/heic'],
    ['iPhone HEIF labelled image/heif', 'heic-mif1', 'IMG_4822.heif', 'image/heif'],
    ['iPhone HEIC from a cross-platform app', 'heic', 'IMG_4823.HEIC', 'application/octet-stream'],
    ['iPhone HEIC mislabelled as JPEG', 'heic', 'IMG_4824.jpeg', 'image/jpeg'],
    ['screenshot PNG', 'png', 'Screenshot 2026-10-03 at 10.15.30.png', 'image/png'],
    ['Android WebP screenshot', 'webp', 'Screenshot_2026.webp', 'image/webp'],
    ['banking app PDF', 'pdf', 'receipt.pdf', 'application/pdf'],
    ['file with no extension', 'jpeg-exif', 'blob', 'image/jpeg'],
    ['Khmer filename', 'jpeg-exif', 'វិក្កយបត្រ.jpg', 'image/jpeg'],
    ['emoji filename', 'png', '🧾 payment.png', 'image/png'],
  ] as const)('accepts: %s', async (_label, kind, filename, type) => {
    const id = await createDraft();
    const res = await upload(id, kind, filename, type);
    expect(res.status).toBe(201);
    expect(h.s3.uploads).toHaveLength(1);
    // stored under the type/extension detected from the bytes, not the client's claim
    expect(h.s3.uploads[0].mimetype).toBe(DETECTED[kind].mimetype);
    expect(h.s3.uploads[0].originalname).toBe(`receipt.${DETECTED[kind].extension}`);
    expect(statusOfDraft()).toBe('PENDING');
  });

  it('accepts a large (14 MB) phone photo', async () => {
    const id = await createDraft();
    const res = await upload(id, 'jpeg-exif', 'IMG_BIG.jpg', 'image/jpeg', 14 * 1024 * 1024);
    expect(res.status).toBe(201);
    expect(h.s3.uploads).toHaveLength(1);
  });

  it('cuts off an oversized upload with 413 before anything is uploaded; the draft stays a draft', async () => {
    const id = await createDraft();
    const res = await upload(id, 'jpeg-exif', 'huge.jpg', 'image/jpeg', MAX_RECEIPT_BYTES + 1024);
    expect(res.status).toBe(413);
    expect(h.s3.uploads).toHaveLength(0);
    expect(statusOfDraft()).toBe('DRAFT');
  });

  it.each(Object.keys(NOT_RECEIPTS))('refuses %s sent as receipt.jpg: 400, nothing uploaded, still a draft', async (name) => {
    const id = await createDraft();
    const res = await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', NOT_RECEIPTS[name], { filename: 'receipt.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(h.s3.uploads).toHaveLength(0);
    expect(statusOfDraft()).toBe('DRAFT');
  });

  it('never refuses a genuine file, for any filename / declared-type combination', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...RECEIPT_KINDS),
        fc.constantFrom('a.jpg', 'a.JPG', 'photo', '.hidden', 'x.exe', 'x.html', 'a b c.png', '../../x.png', 'é.heic'),
        fc.constantFrom(...Object.values(DECLARED_TYPES).flat()),
        async (kind, filename, type) => {
          h.reset(FUZZ.seed, 0);
          const id = await createDraft();
          const res = await upload(id, kind, filename, type || undefined);
          expect(res.status).toBe(201);
          expect(h.s3.uploads[0].originalname).toBe(`receipt.${DETECTED[kind].extension}`);
        },
      ),
      fcParams({ numRuns: Math.max(30, FUZZ.numRuns) }),
    );
  });
});
