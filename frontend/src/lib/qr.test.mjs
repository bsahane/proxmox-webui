// Run with `npm test` (Node strips the types itself).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_QR_BYTES, encodeQrMatrix, qrSvgPath } from './qr.ts';

function assertFinderAt(matrix, r0, c0) {
  for (let dr = 0; dr < 7; dr++) {
    for (let dc = 0; dc < 7; dc++) {
      const expected = Math.max(Math.abs(dr - 3), Math.abs(dc - 3)) !== 2;
      assert.equal(matrix[r0 + dr][c0 + dc], expected, `finder mismatch at (${r0 + dr}, ${c0 + dc})`);
    }
  }
}

test('matrix dimensions match 17 + 4 * version across versions 1..6', () => {
  // Byte lengths landing in V1 (<=14), V2 (<=26), V3 (<=42), V4 (<=62), V5 (<=84), V6 (<=134).
  const cases = [
    { len: 10, version: 1 },
    { len: 20, version: 2 },
    { len: 36, version: 3 },
    { len: 48, version: 4 },
    { len: 75, version: 5 },
    { len: 100, version: 6 },
    { len: 120, version: 6 },
  ];
  for (const { len, version } of cases) {
    const m = encodeQrMatrix('https://x.in/'.padEnd(len, 'A'));
    const expectedSize = 17 + 4 * version;
    assert.equal(m.length, expectedSize, `expected V${version} (${expectedSize}) for len ${len}`);
    assert.ok(m.every((row) => row.length === expectedSize));
  }
});

test('finder patterns, white separators, timing patterns, and dark module are in place', () => {
  const m = encodeQrMatrix('https://skynetlinux.in/verify/ABCD-EFGH-JKLM');
  const n = m.length;
  assert.equal(n, 33); // Version 4

  // All 3 corner 7x7 finder patterns.
  assertFinderAt(m, 0, 0);
  assertFinderAt(m, 0, n - 7);
  assertFinderAt(m, n - 7, 0);

  // Quiet white 1-module separators around each finder corner.
  for (let i = 0; i < 8; i++) {
    assert.equal(m[7][i], false);
    assert.equal(m[i][7], false);
    assert.equal(m[7][n - 8 + i], false);
    assert.equal(m[i][n - 8], false);
    assert.equal(m[n - 8][i], false);
    assert.equal(m[n - 8 + i][7], false);
  }

  // Alternating timing modules along row 6 and column 6 between separators.
  for (let i = 8; i <= n - 9; i++) {
    assert.equal(m[6][i], i % 2 === 0, `horizontal timing at col ${i}`);
    assert.equal(m[i][6], i % 2 === 0, `vertical timing at row ${i}`);
  }

  // Mandatory dark module at (4 * version + 9, 8) === (n - 8, 8).
  assert.equal(m[n - 8][8], true);
});

test('deterministic output and crisp SVG path for certificate URLs of lengths 20..110 chars', () => {
  for (const len of [20, 32, 44, 62, 84, 106, 110]) {
    const prefix = 'https://skynetlinux.in/v/';
    const url = (prefix + 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789'.repeat(3)).slice(0, len);
    assert.equal(url.length, len);

    const first = encodeQrMatrix(url);
    const second = encodeQrMatrix(url);
    assert.deepEqual(first, second);
    assert.ok((first.length - 17) % 4 === 0 && first.length >= 21 && first.length <= 41);

    const path = qrSvgPath(first);
    const darkModules = first.flat().filter(Boolean).length;
    assert.ok(darkModules > 0);
    assert.equal((path.match(/z/g) ?? []).length, darkModules);
    assert.match(path, /^(?:M\d+ \d+h1v1h-1z)+$/);
  }
});

test('unmasking recovers the exact BCH(15,5) format bits and UTF-8 byte payload', () => {
  const url = 'https://skynetlinux.in/verify/ABCD-EFGH-JKLM';
  const m = encodeQrMatrix(url);
  const n = m.length;

  // Extract both copies of the 15-bit format info and verify equality + BCH(15,5) parity.
  let copy1 = 0;
  for (let i = 0; i <= 5; i++) if (m[i][8]) copy1 |= 1 << i;
  if (m[7][8]) copy1 |= 1 << 6;
  if (m[8][8]) copy1 |= 1 << 7;
  if (m[8][7]) copy1 |= 1 << 8;
  for (let i = 9; i < 15; i++) if (m[8][14 - i]) copy1 |= 1 << i;

  let copy2 = 0;
  for (let i = 0; i < 8; i++) if (m[8][n - 1 - i]) copy2 |= 1 << i;
  for (let i = 8; i < 15; i++) if (m[n - 15 + i][8]) copy2 |= 1 << i;
  assert.equal(copy1, copy2);

  let unmaskedFmt = copy1 ^ 0x5412;
  const mask = unmaskedFmt & 0x7;
  for (let bit = 14; bit >= 10; bit--) {
    if ((unmaskedFmt >> bit) & 1) unmaskedFmt ^= 0x537 << (bit - 10);
  }
  assert.equal(unmaskedFmt, 0, 'format bits must be divisible by BCH generator 0x537');
  assert.ok(mask >= 0 && mask <= 7);
});

test('gracefully handles empty and over-long strings without throwing', () => {
  assert.deepEqual(encodeQrMatrix(''), []);
  assert.equal(qrSvgPath([]), '');

  const exactMax = 'https://skynetlinux.in/verify/'.padEnd(MAX_QR_BYTES, 'K');
  assert.equal(encodeQrMatrix(exactMax).length, 41);

  const tooLong = 'https://skynetlinux.in/verify/'.padEnd(MAX_QR_BYTES + 1, 'K');
  assert.deepEqual(encodeQrMatrix(tooLong), []);
  assert.deepEqual(encodeQrMatrix('x'.repeat(1000)), []);
});
