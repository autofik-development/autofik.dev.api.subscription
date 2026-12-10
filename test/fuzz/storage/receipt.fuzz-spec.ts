import { VALID_RECEIPT } from '../support/harness';
import fc from 'fast-check';
import {
  fileBytesArb,
  fileNameArb,
  mimeArb,
  stringArb,
} from '../support/arbitraries';
import { FUZZ, fcParams, scaled } from '../support/config';
import {
  USERS,
  authHeaders,
  createHarness,
  type Harness,
} from '../support/harness';
import { collectViolations } from '../support/invariants';
import { knownBug } from '../support/knownBug';

// ---- real S3Service on a mocked AWS client (no network) -------------------
const putInputs: Array<Record<string, unknown>> = [];
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    send(command: { input: Record<string, unknown> }) {
      putInputs.push(command.input);
      return Promise.resolve({});
    }
  },
  PutObjectCommand: class {
    constructor(public input: Record<string, unknown>) {}
  },
}));

process.env.S3_BUCKET_NAME = 'fuzz-bucket';
process.env.S3_REGION = 'us-east-1';
process.env.S3_FILE_URL = 'https://cdn.fuzz.invalid/files/';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { S3Service } = require('../../../src/utils/s3.service') as typeof import('../../../src/utils/s3.service');

const file = (originalname: string, mimetype = 'image/jpeg', buffer = Buffer.from('x')) => ({
  originalname,
  mimetype,
  buffer,
  size: buffer.length,
});

describe('receipt storage - S3 key generation [unit fuzz]', () => {
  const s3 = new S3Service();
  beforeEach(() => {
    putInputs.length = 0;
  });

  it('every filename produces a key confined to payment-receipts/<date>/<uuid>[ext] (3 segments, no traversal)', async () => {
    await fc.assert(
      fc.asyncProperty(fileNameArb, mimeArb, async (name, mime) => {
        const { receiptKey } = await s3.uploadPaymentReceipt(file(name, mime));
        const segments = receiptKey.split('/');
        expect(segments).toHaveLength(3);
        expect(segments[0]).toBe('payment-receipts');
        expect(segments[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(segments[2]).toMatch(/^[0-9a-f-]{36}/);
        expect(segments).not.toContain('..');
        expect(segments).not.toContain('.');
        expect(putInputs.at(-1)?.Key).toBe(receiptKey);
        expect(putInputs.at(-1)?.Bucket).toBe('fuzz-bucket');
      }),
      fcParams({ numRuns: scaled(300) }),
    );
  });

  it('the client-supplied name never leaks into the stored key except as a lowercase extension', async () => {
    await fc.assert(
      // The last character must not be '.', '/' or '\\', otherwise `${base}.jpg`
      // is a dotfile / directory name and legitimately has no extension.
      fc.asyncProperty(stringArb(40).filter((b) => /[^./\\]$/.test(b)), async (base) => {
        const { receiptKey } = await s3.uploadPaymentReceipt(file(`${base}.jpg`));
        expect(receiptKey.endsWith('.jpg')).toBe(true);
        if (base.length > 3 && /^[A-Za-z0-9]+$/.test(base)) {
          expect(receiptKey).not.toContain(base);
        }
      }),
      fcParams({ numRuns: scaled(100) }),
    );
  });

  it('keys are unique even for identical filenames', async () => {
    const keys = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      keys.add((await s3.uploadPaymentReceipt(file('same.jpg'))).receiptKey);
    }
    expect(keys.size).toBe(200);
  });

  // KNOWN BUG B-21: the extension is copied from the client filename verbatim
  // (lower-cased only). Spaces, '?', '#', '%', control characters, unicode and
  // arbitrarily long extensions all end up in the object key and in the
  // receiptUrl, which is built by plain string concatenation without encoding:
  // `.../uuid.jpg?x=1` and `.../uuid.jpg#f` point at a different resource than
  // the object that was stored.
  it('[B-21] the stored key has a strict, URL-safe shape whatever the filename', async () => {
    await fc.assert(
      fc.asyncProperty(fileNameArb, async (name) => {
        const { receiptKey, receiptUrl } = await s3.uploadPaymentReceipt(file(name));
        expect(receiptKey).toMatch(/^payment-receipts\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}(\.[a-z0-9]{1,8})?$/);
        expect(new URL(receiptUrl).pathname).toBe(`/files/${receiptKey}`);
      }),
      fcParams({ numRuns: scaled(300) }),
    );
  });

  it.each([['receipt.jpg?x=1'], ['receipt.jpg#frag'], ['receipt.j pg'], ['receipt.' + 'x'.repeat(300)]])(
    '[B-21] pinned: filename %s',
    async (name) => {
      const { receiptKey, receiptUrl } = await s3.uploadPaymentReceipt(file(name));
      // A hostile extension is dropped; what remains is the strict key shape.
      expect(receiptKey).toMatch(/^payment-receipts\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}(\.[a-z0-9]{1,8})?$/);
      expect(receiptKey).not.toMatch(/[?# ]/);
      expect(new URL(receiptUrl).pathname).toBe(`/files/${receiptKey}`);
    },
  );
});

describe('receipt upload over HTTP [integration fuzz]', () => {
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

  const upload = (id: string, name: string, type: string, bytes: Buffer, field = 'receipt') =>
    h.http().post(`/subscriptions/${id}/payment`).set(user).attach(field, bytes, { filename: name, contentType: type || undefined });

  it('arbitrary filenames / mime types / bytes never cause a 5xx and never break invariants', async () => {
    await fc.assert(
      fc.asyncProperty(fileNameArb, mimeArb, fileBytesArb, async (name, type, bytes) => {
        h.reset(FUZZ.seed, 0);
        const id = await createDraft();
        let status: number;
        try {
          status = (await upload(id, name, type, bytes)).status;
        } catch {
          return; // the HTTP *client* refused to build this multipart body
        }
        expect(status).toBeLessThan(500);
        expect(collectViolations(h, ['core'])).toEqual([]);
      }),
      fcParams({ numRuns: Math.max(30, FUZZ.numRuns) }),
    );
  });

  it('a wrong / duplicated / hostile multipart field name is a 4xx or ignored, never a 5xx', async () => {
    await fc.assert(
      fc.asyncProperty(stringArb(30).filter((s) => s.length > 0 && !/[\r\n"\\]/.test(s)), async (field) => {
        h.reset(FUZZ.seed, 0);
        const id = await createDraft();
        let status: number;
        try {
          status = (await upload(id, 'r.jpg', 'image/jpeg', VALID_RECEIPT, field)).status;
        } catch {
          return;
        }
        expect(status).toBeLessThan(500);
      }),
      fcParams({ numRuns: scaled(60) }),
    );
  });

  it('two files in one request are handled without a 5xx', async () => {
    const id = await createDraft();
    const res = await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .attach('receipt', VALID_RECEIPT, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .attach('receipt', VALID_RECEIPT, { filename: 'b.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBeLessThan(500);
  });

  it('an upload stores exactly the bytes sent and records the generated (not the client) key', async () => {
    const id = await createDraft();
    const bytes = Buffer.concat([VALID_RECEIPT, Buffer.from([0, 255, 254])]);
    const res = await upload(id, '../../evil.jpg', 'image/jpeg', bytes);
    expect(res.status).toBe(201);
    expect(h.s3.uploads).toHaveLength(1);
    expect(Buffer.compare(h.s3.uploads[0].buffer, bytes)).toBe(0);
    expect(res.body.data.payment.receiptKey).toMatch(/^payment-receipts\//);
    expect(res.body.data.payment.receiptKey).not.toContain('evil');
  });

  // KNOWN BUG B-22: no content validation at all. A zero-byte file, an HTML
  // "receipt", an executable MIME type, or bytes that are not the declared
  // image/PDF are all accepted, uploaded and the subscription moves to PENDING.
  it.each([
    ['zero-byte file', 'r.jpg', 'image/jpeg', Buffer.alloc(0)],
    ['HTML posing as jpg', 'r.jpg', 'image/jpeg', Buffer.from('<html><script>alert(1)</script>')],
    ['PHP source', 'r.php', 'application/x-httpd-php', Buffer.from('<?php echo 1;')],
    ['executable mime', 'r.exe', 'application/x-msdownload', Buffer.from('MZ....')],
    ['corrupt PDF', 'r.pdf', 'application/pdf', Buffer.from('%PDF-corrupt')],
    ['empty mime type', 'r', '', Buffer.from('x')],
  ])('[B-22] %s is refused before upload', async (_label, name, type, bytes) => {
    const id = await createDraft();
    const res = await upload(id, name, type, bytes);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.s3.uploads).toHaveLength(0);
  });

  // KNOWN BUG B-23: when no file is sent, receiptUrl / receiptKey from the
  // multipart body are trusted verbatim. A user can move their subscription to
  // PENDING (and make an admin look at it) with any URL string - including
  // javascript:/internal-network URLs - without uploading anything.
  it.each([
    ['external URL', { receiptUrl: 'https://evil.example/r.jpg' }],
    ['javascript: URL', { receiptUrl: 'javascript:alert(1)' }],
    ['internal URL', { receiptUrl: 'http://169.254.169.254/latest/meta-data/' }],
    ['arbitrary key', { receiptKey: '../../another-users-receipt.jpg' }],
  ])('[B-23] client-supplied %s without an upload does not mark the payment submitted', async (_label, fields) => {
    const id = await createDraft();
    let req = h.http().post(`/subscriptions/${id}/payment`).set(user);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    await req;
    expect([...h.subs.docs.values()][0].status).toBe('DRAFT');
  });

  it('a receiptUrl into OUR storage (the app uploaded to S3 itself) is accepted', async () => {
    const id = await createDraft();
    const res = await h
      .http()
      .post(`/subscriptions/${id}/payment`)
      .set(user)
      .field('receiptUrl', `${String(process.env.S3_FILE_URL).replace(/\/+$/, '')}/payment-receipts/2026-11-14/a.jpg`);
    expect(res.status).toBe(201);
    expect([...h.subs.docs.values()][0].status).toBe('PENDING');
  });
});
