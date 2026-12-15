import { boundedGunzip } from './bounded-archive';

const MAX_TEX_BYTES_TOTAL = 8 * 1024 * 1024; // 8 MB of extracted .tex text max
const MAX_SINGLE_TEX_BYTES = 2 * 1024 * 1024; // 2 MB per .tex file

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function isPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function decodeNullTerminatedAscii(bytes: Uint8Array, start: number, length: number): string {
  let end = start;
  const max = Math.min(bytes.length, start + length);
  while (end < max && bytes[end] !== 0) end++;
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start, end));
}

function looksLikeTarHeader(block: Uint8Array, offset: number): boolean {
  if (offset + 512 > block.length) return false;
  // Standard USTAR magic at byte 257 ("ustar")
  const magic = decodeNullTerminatedAscii(block, offset + 257, 6);
  if (magic.startsWith('ustar')) return true;
  // Older v7 tar: verify octal size field and header checksum
  const sizeStr = decodeNullTerminatedAscii(block, offset + 124, 12).trim();
  const chksumStr = decodeNullTerminatedAscii(block, offset + 148, 8).trim();
  if (!/^[0-7]+$/.test(sizeStr) || !/^[0-7]+$/.test(chksumStr)) return false;
  const expected = Number.parseInt(chksumStr, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 32 : block[offset + i]!;
  }
  return sum === expected;
}

/**
 * Extracts ONLY `.tex` files from a POSIX/USTAR tar buffer, discarding PDFs, PNGs,
 * EPS figures, and auxiliary files to keep memory and payload sizes tiny.
 */
export function extractTexFromTar(tarBytes: Uint8Array): Record<string, string> {
  const texFiles: Record<string, string> = {};
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let offset = 0;
  let totalTexBytes = 0;

  while (offset + 512 <= tarBytes.length) {
    // Two consecutive zero blocks mark end of archive
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (tarBytes[offset + i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const rawName = decodeNullTerminatedAscii(tarBytes, offset, 100);
    const prefix = decodeNullTerminatedAscii(tarBytes, offset + 345, 155);
    const fullName = (prefix ? `${prefix}/${rawName}` : rawName).replace(/^\.\/+/, '');
    const sizeStr = decodeNullTerminatedAscii(tarBytes, offset + 124, 12).trim();
    const typeFlag = tarBytes[offset + 156];
    const size = sizeStr ? Number.parseInt(sizeStr, 8) : 0;
    const dataStart = offset + 512;

    if (!Number.isFinite(size) || size < 0 || dataStart + size > tarBytes.length) {
      throw new Error('Incomplete tar entry: ' + fullName);
    }

    const isRegularFile = typeFlag === 0 || typeFlag === 48; // '\0' or '0'
    if (
      isRegularFile &&
      fullName.toLowerCase().endsWith('.tex') &&
      !fullName.includes('__MACOSX/')
    ) {
      if (size > MAX_SINGLE_TEX_BYTES || totalTexBytes + size > MAX_TEX_BYTES_TOTAL) {
        throw new Error('Manuscript extraction limit exceeded at ' + fullName);
      }
      texFiles[fullName] = decoder.decode(tarBytes.subarray(dataStart, dataStart + size));
      totalTexBytes += size;
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }

  return texFiles;
}

export interface ArxivSourceExtraction {
  kind: 'tex' | 'pdf-only';
  texFiles: Record<string, string>;
}

/**
 * Unpacks an arXiv `e-print` payload (which may be a `.tar.gz`, plain `.tar`,
 * single gzipped `.tex`, plain `.tex`, or a PDF-only submission) and returns only `.tex` files.
 */
export function extractTexFromArxivPayload(
  rawBytes: Uint8Array,
  fallbackName = 'main.tex',
): ArxivSourceExtraction {
  if (isPdfBytes(rawBytes)) {
    return { kind: 'pdf-only', texFiles: {} };
  }

  const unpacked = isGzipBytes(rawBytes) ? boundedGunzip(rawBytes) : rawBytes;
  if (isPdfBytes(unpacked)) {
    return { kind: 'pdf-only', texFiles: {} };
  }

  if (looksLikeTarHeader(unpacked, 0)) {
    return { kind: 'tex', texFiles: extractTexFromTar(unpacked) };
  }

  // Single-file LaTeX submission
  if (unpacked.length <= MAX_SINGLE_TEX_BYTES) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(unpacked);
    if (text.includes('\\documentclass') || text.includes('\\begin{') || text.includes('\\section')) {
      return { kind: 'tex', texFiles: { [fallbackName]: text } };
    }
  }

  return { kind: 'tex', texFiles: {} };
}
