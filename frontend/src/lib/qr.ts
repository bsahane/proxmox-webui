/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, versions 1–6) and crisp SVG path renderer.
 */

interface VersionSpec {
  version: number;
  /** Format info 2-bit ECC level: M = 0 (0b00), L = 1 (0b01). */
  eccBits: number;
  totalData: number;
  ecPerBlock: number;
  blocks: number;
}

// ISO/IEC 18004 Table 9: ECC Level M (15% recovery) up to 106 bytes, then V6 Level L up to 134 bytes.
// ponytail: versions 1–6 cover up to 134 UTF-8 bytes; add V7+ rows and 18-bit version info blocks if longer payloads are needed.
const SPECS: readonly VersionSpec[] = [
  { version: 1, eccBits: 0, totalData: 16, ecPerBlock: 10, blocks: 1 },
  { version: 2, eccBits: 0, totalData: 28, ecPerBlock: 16, blocks: 1 },
  { version: 3, eccBits: 0, totalData: 44, ecPerBlock: 26, blocks: 1 },
  { version: 4, eccBits: 0, totalData: 64, ecPerBlock: 18, blocks: 2 },
  { version: 5, eccBits: 0, totalData: 86, ecPerBlock: 24, blocks: 2 },
  { version: 6, eccBits: 0, totalData: 108, ecPerBlock: 16, blocks: 4 },
  { version: 6, eccBits: 1, totalData: 136, ecPerBlock: 18, blocks: 2 },
];

export const MAX_QR_BYTES = 134;

// GF(256) log/antilog tables under primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  EXP[i + 255] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}

const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsGenerator(degree: number): Uint8Array {
  let g = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(g.length + 1);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], EXP[i]);
    }
    g = next;
  }
  return g;
}

function rsRemainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = rsGenerator(degree);
  const rem = new Uint8Array(degree);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < degree; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

/** BCH(15, 5) format information bits masked with 0x5412 (ISO/IEC 18004 Annex C). */
function formatInfoBits(eccBits: number, mask: number): number {
  const data = ((eccBits & 0x3) << 3) | (mask & 0x7);
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >> bit) & 1) rem ^= 0x537 << (bit - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalBits = spec.totalData * 8;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Byte mode indicator (0100) + 8-bit character count (versions 1–9).
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const terminator = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  for (let padIdx = 0; bits.length < totalBits; padIdx++) {
    pushBits(padIdx % 2 === 0 ? 0xec : 0x11, 8);
  }

  const data = new Uint8Array(spec.totalData);
  for (let i = 0; i < spec.totalData; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    data[i] = byte;
  }

  const dataPerBlock = spec.totalData / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * dataPerBlock, (b + 1) * dataPerBlock);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const out = new Uint8Array(spec.totalData + spec.blocks * spec.ecPerBlock);
  let pos = 0;
  for (let i = 0; i < dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) out[pos++] = dataBlocks[b][i];
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) out[pos++] = ecBlocks[b][i];
  }
  return out;
}

function writeFormatBits(matrix: boolean[][], size: number, formatBits: number, reserved?: boolean[][]): void {
  const set = (r: number, c: number, dark: boolean) => {
    matrix[r][c] = dark;
    if (reserved) reserved[r][c] = true;
  };
  const bit = (i: number) => ((formatBits >> i) & 1) === 1;

  // Copy 1: around top-left finder pattern.
  for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
  set(7, 8, bit(6));
  set(8, 8, bit(7));
  set(8, 7, bit(8));
  for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));

  // Copy 2: top-right horizontal + bottom-left vertical + mandatory dark module.
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i));
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i));
  set(size - 8, 8, true);
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
    default:
      return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
  }
}

function penaltyScore(m: boolean[][]): number {
  const n = m.length;
  let score = 0;

  // Rule 1 & Rule 3 across rows and columns.
  for (let major = 0; major < n; major++) {
    let rowRun = 1;
    let colRun = 1;
    let rowWindow = 0;
    let colWindow = 0;
    for (let minor = 0; minor < n; minor++) {
      if (minor > 0) {
        if (m[major][minor] === m[major][minor - 1]) {
          rowRun++;
          if (rowRun === 5) score += 3;
          else if (rowRun > 5) score += 1;
        } else {
          rowRun = 1;
        }
        if (m[minor][major] === m[minor - 1][major]) {
          colRun++;
          if (colRun === 5) score += 3;
          else if (colRun > 5) score += 1;
        } else {
          colRun = 1;
        }
      }
      rowWindow = ((rowWindow << 1) & 0x7ff) | (m[major][minor] ? 1 : 0);
      colWindow = ((colWindow << 1) & 0x7ff) | (m[minor][major] ? 1 : 0);
      if (minor >= 10) {
        if (rowWindow === 0x5d0 || rowWindow === 0x05d) score += 40;
        if (colWindow === 0x5d0 || colWindow === 0x05d) score += 40;
      }
    }
  }

  // Rule 2: 2x2 blocks of identical modules.
  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v = m[r][c];
      if (v) darkCount++;
      if (r < n - 1 && c < n - 1 && v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 4: dark/light balance deviation from 50% in 5% steps.
  const total = n * n;
  score += Math.floor((Math.abs(darkCount * 2 - total) * 10) / total) * 10;
  return score;
}

/**
 * Encode `text` into an ISO/IEC 18004 QR Code matrix (`true` = dark module).
 * Returns `[]` if `text` is empty or exceeds the 134-byte V6 capacity so callers never render a broken QR code.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  if (!text) return [];
  const bytes = new TextEncoder().encode(text);
  const spec = SPECS.find((s) => bytes.length + 2 <= s.totalData);
  if (!spec) return [];

  const size = 17 + 4 * spec.version;
  const base: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  // Three 7x7 finder patterns with 1-module white separators.
  for (const [r0, c0] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ]) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        reserved[r][c] = true;
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        base[r][c] = inFinder && Math.max(Math.abs(dr - 3), Math.abs(dc - 3)) !== 2;
      }
    }
  }

  // Single 5x5 alignment pattern at (size - 7, size - 7) for versions 2–6.
  if (spec.version >= 2) {
    const center = size - 7;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        reserved[center + dr][center + dc] = true;
        base[center + dr][center + dc] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      }
    }
  }

  // Alternating horizontal and vertical timing patterns on row 6 and column 6.
  for (let i = 8; i <= size - 9; i++) {
    const dark = i % 2 === 0;
    if (!reserved[6][i]) {
      reserved[6][i] = true;
      base[6][i] = dark;
    }
    if (!reserved[i][6]) {
      reserved[i][6] = true;
      base[i][6] = dark;
    }
  }

  // Reserve format info strips and set the mandatory dark module before zig-zag placement.
  writeFormatBits(base, size, 0, reserved);

  // Place interleaved data + Reed-Solomon codewords in 2-column upward/downward zig-zag strips.
  const codewords = buildCodewords(bytes, spec);
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!reserved[r][c]) {
          const dark = bitIdx < totalBits ? ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1 : false;
          bitIdx++;
          base[r][c] = dark;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 standard masks and pick the lowest-penalty symbol.
  let bestMatrix = base;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((cell, c) => (!reserved[r][c] && maskBit(mask, r, c) ? !cell : cell)),
    );
    writeFormatBits(candidate, size, formatInfoBits(spec.eccBits, mask));
    const score = penaltyScore(candidate);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestMatrix = candidate;
    }
  }

  return bestMatrix;
}

/** Compact SVG `<path d="...">` string of 1x1 dark modules for `<svg viewBox="0 0 N N">`. */
export function qrSvgPath(matrix: boolean[][]): string {
  const parts: string[] = [];
  for (let y = 0; y < matrix.length; y++) {
    const row = matrix[y];
    for (let x = 0; x < row.length; x++) {
      if (row[x]) parts.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  return parts.join('');
}
