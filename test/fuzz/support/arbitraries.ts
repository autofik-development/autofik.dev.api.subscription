import fc from 'fast-check';
import { FUZZ } from './config';

/** Values from the hostile-input checklist. They are inputs, not assumptions. */
export const HOSTILE_STRINGS: string[] = [
  '',
  ' ',
  '   ',
  '\n',
  '\r\n',
  '\t',
  'null',
  'undefined',
  'NaN',
  'true',
  '{}',
  '[]',
  '{"$ne":null}',
  '[{"$gt":""}]',
  '$ne',
  '$gt',
  '$where',
  '$regex',
  '.*',
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  "' OR '1'='1",
  "'; DROP TABLE subscriptions; --",
  '${7*7}',
  '{{planId}}',
  '{{planId}}',
  '%00',
  '\u0000',
  'a\u0000b',
  '\\u0000',
  '\\"escaped\\"',
  '../../etc/passwd',
  '..\\..\\windows\\system32',
  'សួស្តី ពិភពលោក',
  'ក្រុមហ៊ុន\u200bខ្មែរ',
  '😀🔥👨‍👩‍👧',
  '\u202eevil',
  '\ufeffbom',
  'ＡＢＣ',
  '__proto__',
  'constructor',
  'prototype',
  'hasOwnProperty',
  '0'.repeat(24),
  'f'.repeat(24),
  'F'.repeat(24),
  'a'.repeat(23),
  'a'.repeat(25),
  ' ' + 'a'.repeat(24),
  'a'.repeat(24) + '\n',
  '1e999',
  '-1',
  '0x10',
];

export const stringArb = (
  maxLength = FUZZ.maxStringLength,
): fc.Arbitrary<string> =>
  fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...HOSTILE_STRINGS) },
    { weight: 3, arbitrary: fc.string({ maxLength }) },
    { weight: 2, arbitrary: fc.string({ unit: 'grapheme', maxLength }) },
    { weight: 2, arbitrary: fc.string({ unit: 'binary', maxLength }) },
    {
      weight: 1,
      arbitrary: fc
        .integer({ min: maxLength, max: maxLength * 8 })
        .map((n) => 'A'.repeat(n)),
    },
  );

const HEX = '0123456789abcdef'.split('');
export const hex24Arb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...HEX), { minLength: 24, maxLength: 24 })
  .map((chars) => chars.join(''));

/** Path ids: sometimes well-formed, mostly hostile. */
export const idArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: hex24Arb },
  { weight: 5, arbitrary: stringArb(80) },
);

/** Characters Node's HTTP client accepts in a header value. */
const headerChar = fc.oneof(
  fc.integer({ min: 0x20, max: 0x7e }).map((c) => String.fromCharCode(c)),
  fc.integer({ min: 0x80, max: 0xff }).map((c) => String.fromCharCode(c)),
  fc.constant('\t'),
);
export const headerSafeStringArb: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.constantFrom(
      ...HOSTILE_STRINGS.filter((s) => /^[\t\x20-\x7e\x80-\xff]*$/.test(s)),
    ),
  },
  { weight: 4, arbitrary: fc.string({ unit: headerChar, maxLength: 200 }) },
  {
    weight: 1,
    arbitrary: fc.integer({ min: 4000, max: 9000 }).map((n) => '{'.repeat(n)),
  },
);

export const hostileNumberArb: fc.Arbitrary<unknown> = fc.constantFrom(
  0,
  -0,
  -1,
  1,
  0.1,
  -0.5,
  1e308,
  -1e308,
  Number.MAX_SAFE_INTEGER,
  Number.MAX_SAFE_INTEGER + 2,
  Number.MIN_SAFE_INTEGER,
  Number.EPSILON,
  NaN,
  Infinity,
  -Infinity,
  '0',
  '-1',
  '1e999',
  '99999999999999999999',
  '',
  ' ',
  '0x1f',
);

/** Arbitrary JSON, bounded in depth/width so a run stays cheap. */
export const jsonArb: fc.Arbitrary<unknown> = fc.jsonValue({
  maxDepth: 4,
  stringUnit: 'grapheme',
});

const POLLUTION_TEXT = [
  '{"__proto__":{"polluted":true}}',
  '{"constructor":{"prototype":{"polluted":true}}}',
  '{"planId":"x","__proto__":{"polluted":true}}',
  '{"a":{"__proto__":{"polluted":true}}}',
  '{"$where":"1"}',
  '{"planId":{"$ne":null}}',
  '{"planId":["a","b"]}',
  '{"reason":{"$in":["INVALID_RECEIPT"]}}',
];

/** Raw request bodies (as text) for application/json endpoints. */
export const rawJsonBodyArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: jsonArb.map((v) => JSON.stringify(v) ?? 'null') },
  { weight: 2, arbitrary: fc.constantFrom(...POLLUTION_TEXT) },
  { weight: 2, arbitrary: stringArb(120) }, // not JSON at all
  {
    weight: 1,
    arbitrary: fc.constantFrom('', ' ', 'null', '[]', '""', '0', '{'),
  },
);

/** Object bodies whose *values* are hostile but whose *keys* are the real ones. */
export const bodyWithKeys = (
  keys: string[],
  valueArb: fc.Arbitrary<unknown>,
): fc.Arbitrary<Record<string, unknown>> =>
  fc
    .array(
      fc.tuple(
        fc.constantFrom(...keys, 'extra', '__proto__', 'constructor'),
        valueArb,
      ),
      {
        maxLength: keys.length + 2,
      },
    )
    .map((pairs) => {
      const body: Record<string, unknown> = {};
      for (const [key, value] of pairs) {
        // Object.defineProperty so a "__proto__" key is an own property, as
        // it would be after JSON.parse, instead of re-pointing the prototype.
        Object.defineProperty(body, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return body;
    });

/* ------------------------------ upload inputs ------------------------------ */

export const HOSTILE_FILENAMES: string[] = [
  'receipt.jpg',
  'RECEIPT.JPG',
  'receipt.pdf',
  'receipt',
  '.hidden',
  'receipt.',
  'receipt..',
  '../../receipt.jpg',
  '..\\..\\receipt.jpg',
  '/etc/passwd',
  'C:\\Windows\\win.ini',
  'a/b/c/d.jpg',
  'receipt.jpg.exe',
  'receipt.php',
  'receipt.jpg?x=1',
  'receipt.jpg#frag',
  'receipt.jp g',
  'receipt.jpg\n',
  'receipt.j%70g',
  'ក្រុម.jpg',
  '😀.png',
  'a'.repeat(300) + '.jpg',
  'receipt.' + 'x'.repeat(300),
  '',
];

export const fileNameArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...HOSTILE_FILENAMES) },
  { weight: 2, arbitrary: fc.string({ unit: 'grapheme', maxLength: 80 }) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(fc.string({ maxLength: 12 }), fc.string({ maxLength: 12 }))
      .map(([base, ext]) => `${base}.${ext}`),
  },
);

export const mimeArb: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom(
      'image/jpeg',
      'image/png',
      'application/pdf',
      'application/octet-stream',
      'text/html',
      'image/svg+xml',
      'application/x-msdownload',
      'text/plain',
      'multipart/form-data',
      '',
    ),
  },
  {
    weight: 1,
    arbitrary: fc
      .string({ maxLength: 40 })
      .map((s) => s.replace(/[^\x21-\x7e]/g, 'x')),
  },
);

export const fileBytesArb: fc.Arbitrary<Buffer> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(Buffer.alloc(0)) },
  {
    weight: 2,
    arbitrary: fc.uint8Array({ maxLength: 512 }).map((a) => Buffer.from(a)),
  },
  {
    weight: 1,
    arbitrary: fc
      .integer({ min: 1, max: Math.max(1, FUZZ.maxPayloadBytes) })
      .map((n) => Buffer.alloc(n, 0x41)),
  },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom(
        '%PDF-corrupt',
        '\x89PNG\r\n\x1a\n',
        'GIF89a',
        '<?php echo 1;',
      )
      .map((s) => Buffer.from(s, 'binary')),
  },
);
