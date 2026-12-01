import 'server-only';
import type { SupportedMediaExtension } from './contracts';
import { SecurityValidationError } from './url-security';

export const MAX_MEDIA_SNIFF_BYTES = 8192;

export interface VerifiedMediaSignature {
  mimeType: string;
  extension: SupportedMediaExtension;
  family: string;
}

const CANONICAL_FORMAT_MAP: Record<
  string,
  { mimeType: string; extension: SupportedMediaExtension; family: string }
> = {
  'video/mp4': { mimeType: 'video/mp4', extension: 'mp4', family: 'mp4_video' },
  'audio/mp4': { mimeType: 'audio/mp4', extension: 'm4a', family: 'mp4_audio' },
  'video/quicktime': { mimeType: 'video/quicktime', extension: 'mov', family: 'quicktime' },
  'video/webm': { mimeType: 'video/webm', extension: 'webm', family: 'webm' },
  'audio/webm': { mimeType: 'audio/webm', extension: 'webm', family: 'webm' },
  'video/x-matroska': { mimeType: 'video/x-matroska', extension: 'mkv', family: 'matroska' },
  'audio/mpeg': { mimeType: 'audio/mpeg', extension: 'mp3', family: 'mp3' },
  'audio/mp3': { mimeType: 'audio/mpeg', extension: 'mp3', family: 'mp3' },
  'audio/aac': { mimeType: 'audio/aac', extension: 'm4a', family: 'aac' },
  'audio/ogg': { mimeType: 'audio/ogg', extension: 'ogg', family: 'ogg' },
  'audio/wav': { mimeType: 'audio/wav', extension: 'wav', family: 'wav' },
  'audio/x-wav': { mimeType: 'audio/wav', extension: 'wav', family: 'wav' },
};

const MP4_VIDEO_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'hvc1',
  'hev1',
  'M4V ',
  'dash',
  'msnv',
  'mp71',
  'f4v ',
]);

const MP4_AUDIO_BRANDS = new Set([
  'M4A ',
  'M4B ',
  'M4P ',
  'mp41',
  'mp42',
  'isom',
  'iso2',
  'dash',
]);

const DISALLOWED_IMAGE_BMFF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'mif1',
  'msf1',
  'avif',
  'avis',
]);

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  const limit = Math.min(end, bytes.length);
  for (let i = start; i < limit; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function bytesMatchAt(bytes: Uint8Array, offset: number, sig: readonly number[]): boolean {
  if (offset + sig.length > bytes.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (bytes[offset + i] !== sig[i]) return false;
  }
  return true;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

/**
 * Explicitly rejects HTML, SVG, XML, PDF, ZIP, scripts, executables, and non-media images
 * even if wrapped or paired with misleading headers.
 */
function detectDisallowedNonMediaContent(prefix: Uint8Array): string | null {
  if (prefix.length < 4) {
    return 'Stream prefix is too short to verify media format.';
  }

  // Executables (PE/MZ, ELF, Mach-O)
  if (bytesMatchAt(prefix, 0, [0x4d, 0x5a])) return 'Disallowed executable header (MZ).';
  if (bytesMatchAt(prefix, 0, [0x7f, 0x45, 0x4c, 0x46])) return 'Disallowed executable header (ELF).';
  if (
    bytesMatchAt(prefix, 0, [0xfe, 0xed, 0xfa, 0xce]) ||
    bytesMatchAt(prefix, 0, [0xce, 0xfa, 0xed, 0xfe]) ||
    bytesMatchAt(prefix, 0, [0xfe, 0xed, 0xfa, 0xcf]) ||
    bytesMatchAt(prefix, 0, [0xcf, 0xfa, 0xed, 0xfe]) ||
    bytesMatchAt(prefix, 0, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    return 'Disallowed executable header (Mach-O).';
  }

  // Documents and archives (PDF, ZIP/DOCX/APK, RAR, GZIP, 7z)
  if (bytesMatchAt(prefix, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'Disallowed document header (PDF).';
  if (
    bytesMatchAt(prefix, 0, [0x50, 0x4b, 0x03, 0x04]) ||
    bytesMatchAt(prefix, 0, [0x50, 0x4b, 0x05, 0x06])
  ) {
    return 'Disallowed archive header (ZIP).';
  }
  if (bytesMatchAt(prefix, 0, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    return 'Disallowed archive header (RAR).';
  }
  if (bytesMatchAt(prefix, 0, [0x1f, 0x8b])) return 'Disallowed compressed archive header (GZIP).';
  if (bytesMatchAt(prefix, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return 'Disallowed archive header (7z).';
  }

  // Image formats (PNG, JPEG, GIF, RIFF-WEBP, RIFF-AVI)
  if (bytesMatchAt(prefix, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'Disallowed image header (PNG).';
  }
  if (bytesMatchAt(prefix, 0, [0xff, 0xd8, 0xff])) return 'Disallowed image header (JPEG).';
  if (readAscii(prefix, 0, 6) === 'GIF87a' || readAscii(prefix, 0, 6) === 'GIF89a') {
    return 'Disallowed image header (GIF).';
  }
  if (prefix.length >= 12 && readAscii(prefix, 0, 4) === 'RIFF') {
    const riffType = readAscii(prefix, 8, 12);
    if (riffType === 'WEBP') return 'Disallowed image header (WebP).';
    if (riffType === 'AVI ') return 'Unsupported RIFF container (AVI).';
  }

  // Strip optional UTF-8 BOM + whitespace for markup/script/JSON checks
  let textStart = 0;
  if (bytesMatchAt(prefix, 0, [0xef, 0xbb, 0xbf])) {
    textStart = 3;
  }
  while (
    textStart < prefix.length &&
    (prefix[textStart] === 0x20 ||
      prefix[textStart] === 0x09 ||
      prefix[textStart] === 0x0a ||
      prefix[textStart] === 0x0d)
  ) {
    textStart += 1;
  }

  const leadingText = readAscii(prefix, textStart, textStart + 256).toLowerCase();
  if (
    leadingText.startsWith('<!doctype') ||
    leadingText.startsWith('<html') ||
    leadingText.startsWith('<svg') ||
    leadingText.startsWith('<?xml') ||
    leadingText.startsWith('<script') ||
    leadingText.startsWith('<head') ||
    leadingText.startsWith('<body')
  ) {
    return 'Disallowed markup/script content (HTML/SVG/XML).';
  }
  if (/^<\/?[a-z][a-z0-9:-]*[\s>]/i.test(leadingText)) {
    return 'Disallowed markup tag content.';
  }
  if (leadingText.startsWith('#!')) {
    return 'Disallowed executable script content (#!).';
  }
  if (leadingText.startsWith('{') || leadingText.startsWith('[')) {
    return 'Disallowed JSON/text payload.';
  }

  return null;
}

function parseBmffFtyp(prefix: Uint8Array): { majorBrand: string; allBrands: string[] } | null {
  if (prefix.length < 12) return null;
  const boxSize = readUint32BE(prefix, 0);
  if (boxSize < 12 || boxSize > 4096) return null;
  if (readAscii(prefix, 4, 8) !== 'ftyp') return null;

  const majorBrand = readAscii(prefix, 8, 12);
  const allBrands = [majorBrand];
  const inspectedLimit = Math.min(boxSize, prefix.length);
  for (let offset = 16; offset + 4 <= inspectedLimit; offset += 4) {
    allBrands.push(readAscii(prefix, offset, offset + 4));
  }
  return { majorBrand, allBrands };
}

function parseEbmlDocType(prefix: Uint8Array): 'webm' | 'matroska' | null {
  if (!bytesMatchAt(prefix, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    return null;
  }
  // Scan EBML Header bytes anywhere within the bounded sniff prefix (up to 8192 bytes),
  // stopping if Matroska Segment element (0x18 0x53 0x80 0x67) begins.
  const limit = Math.min(prefix.length - 4, MAX_MEDIA_SNIFF_BYTES);
  for (let i = 4; i < limit; i++) {
    if (
      prefix[i] === 0x18 &&
      prefix[i + 1] === 0x53 &&
      prefix[i + 2] === 0x80 &&
      prefix[i + 3] === 0x67
    ) {
      break;
    }
    if (prefix[i] === 0x42 && prefix[i + 1] === 0x82) {
      const sizeByte = prefix[i + 2];
      // EBML VINT length for short strings: 0x80 | len (e.g. 0x84 for 'webm', 0x88 for 'matroska')
      const strLen = sizeByte >= 0x80 ? sizeByte & 0x7f : sizeByte;
      const strStart = i + 3;
      if (strLen >= 4 && strStart + strLen <= prefix.length) {
        const docType = readAscii(prefix, strStart, strStart + strLen).replace(/\0+$/, '');
        if (docType === 'webm' || docType === 'matroska') {
          return docType;
        }
      }
    }
  }
  return null;
}

function verifyMp3Signature(prefix: Uint8Array): boolean {
  // 1. ID3v2 container tag header
  if (prefix.length >= 10 && readAscii(prefix, 0, 3) === 'ID3') {
    const verMajor = prefix[3];
    const verRev = prefix[4];
    const flags = prefix[5];
    const validSyncSafe =
      prefix[6] < 0x80 && prefix[7] < 0x80 && prefix[8] < 0x80 && prefix[9] < 0x80;
    if (verMajor < 0xff && verRev < 0xff && (flags & 0x0f) === 0 && validSyncSafe) {
      return true;
    }
  }

  // 2. Raw MPEG audio frame sync header at offset 0
  if (prefix.length >= 4 && prefix[0] === 0xff && (prefix[1] & 0xe0) === 0xe0) {
    const versionBits = (prefix[1] >> 3) & 0x03; // 01 is reserved
    const layerBits = (prefix[1] >> 1) & 0x03; // 00 is reserved
    const bitrateIndex = (prefix[2] >> 4) & 0x0f; // 0000 free / 1111 bad
    const sampleRateIndex = (prefix[2] >> 2) & 0x03; // 11 is reserved
    if (
      versionBits !== 1 &&
      layerBits !== 0 &&
      bitrateIndex !== 0 &&
      bitrateIndex !== 0x0f &&
      sampleRateIndex !== 3
    ) {
      return true;
    }
  }

  return false;
}

function verifyAacSignature(prefix: Uint8Array): boolean {
  if (prefix.length >= 4 && readAscii(prefix, 0, 4) === 'ADIF') {
    return true;
  }
  // ADTS syncword 0xFFF (layer bits == 00)
  if (prefix.length >= 7 && prefix[0] === 0xff && (prefix[1] & 0xf6) === 0xf0) {
    const samplingFreqIndex = (prefix[2] >> 2) & 0x0f;
    const frameLength =
      ((prefix[3] & 0x03) << 11) | (prefix[4] << 3) | ((prefix[5] >> 5) & 0x07);
    if (samplingFreqIndex < 13 && frameLength >= 7) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies raw leading bytes strictly against the claimed permitted media MIME type.
 * Throws `415 UNSUPPORTED_MEDIA_TYPE` on spoofing, polyglots, HTML/SVG/PDF/ZIP/EXE, or mismatches.
 */
export function verifyMediaMagicBytes(
  rawPrefix: Uint8Array,
  claimedMimeType: string
): VerifiedMediaSignature {
  const prefix =
    rawPrefix.byteLength > MAX_MEDIA_SNIFF_BYTES
      ? rawPrefix.subarray(0, MAX_MEDIA_SNIFF_BYTES)
      : rawPrefix;

  const normalizedMime = claimedMimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const target = CANONICAL_FORMAT_MAP[normalizedMime];
  if (!target) {
    throw new SecurityValidationError(
      'UNSUPPORTED_MEDIA_TYPE',
      'Unsupported media Content-Type.',
      415
    );
  }

  const disallowedReason = detectDisallowedNonMediaContent(prefix);
  if (disallowedReason) {
    throw new SecurityValidationError(
      'UNSUPPORTED_MEDIA_TYPE',
      'Remote file content failed media signature verification.',
      415
    );
  }

  let matched = false;
  switch (target.family) {
    case 'mp4_video': {
      const ftyp = parseBmffFtyp(prefix);
      if (
        ftyp &&
        !DISALLOWED_IMAGE_BMFF_BRANDS.has(ftyp.majorBrand) &&
        ftyp.majorBrand !== 'qt  ' &&
        ftyp.majorBrand !== 'M4A ' &&
        ftyp.allBrands.some((b) => MP4_VIDEO_BRANDS.has(b))
      ) {
        matched = true;
      }
      break;
    }
    case 'mp4_audio': {
      const ftyp = parseBmffFtyp(prefix);
      if (
        ftyp &&
        !DISALLOWED_IMAGE_BMFF_BRANDS.has(ftyp.majorBrand) &&
        ftyp.allBrands.some((b) => MP4_AUDIO_BRANDS.has(b))
      ) {
        matched = true;
      }
      break;
    }
    case 'quicktime': {
      const ftyp = parseBmffFtyp(prefix);
      if (
        ftyp &&
        !DISALLOWED_IMAGE_BMFF_BRANDS.has(ftyp.majorBrand) &&
        ftyp.allBrands.includes('qt  ')
      ) {
        matched = true;
      }
      break;
    }
    case 'webm': {
      matched = parseEbmlDocType(prefix) === 'webm';
      break;
    }
    case 'matroska': {
      matched = parseEbmlDocType(prefix) === 'matroska';
      break;
    }
    case 'ogg': {
      matched =
        prefix.length >= 5 &&
        readAscii(prefix, 0, 4) === 'OggS' &&
        prefix[4] === 0x00;
      break;
    }
    case 'wav': {
      matched =
        prefix.length >= 12 &&
        readAscii(prefix, 0, 4) === 'RIFF' &&
        readAscii(prefix, 8, 12) === 'WAVE';
      break;
    }
    case 'mp3': {
      matched = verifyMp3Signature(prefix);
      break;
    }
    case 'aac': {
      matched = verifyAacSignature(prefix);
      break;
    }
    default:
      matched = false;
  }

  if (!matched) {
    throw new SecurityValidationError(
      'UNSUPPORTED_MEDIA_TYPE',
      'Remote file bytes do not match the expected media format signature.',
      415
    );
  }

  return {
    mimeType: target.mimeType,
    extension: target.extension,
    family: target.family,
  };
}

export function normalizeCanonicalMediaFormat(
  rawMimeType: string | null
): { mimeType: string; extension: SupportedMediaExtension; family: string } | null {
  if (!rawMimeType) return null;
  const base = rawMimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return CANONICAL_FORMAT_MAP[base] ?? null;
}

export interface VerifiedStreamResult {
  verified: VerifiedMediaSignature;
  stream: ReadableStream<Uint8Array>;
}

function buildPrefixSlice(bufferedChunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const sniffLen = Math.min(totalLength, MAX_MEDIA_SNIFF_BYTES);
  const out = new Uint8Array(sniffLen);
  let copyOffset = 0;
  for (const chunk of bufferedChunks) {
    if (copyOffset >= sniffLen) break;
    const take = Math.min(chunk.byteLength, sniffLen - copyOffset);
    out.set(chunk.subarray(0, take), copyOffset);
    copyOffset += take;
  }
  return out;
}

/**
 * Reads incrementally up to `MAX_MEDIA_SNIFF_BYTES` (8 KB) from `source` before committing HTTP
 * headers until:
 * 1. A supported format is positively verified;
 * 2. A disallowed format (HTML/SVG/PDF/ZIP/EXE/script/etc.) is detected; or
 * 3. EOF or the 8 KB prefix ceiling is reached.
 *
 * Cancels upstream immediately on failure and preserves every buffered byte exactly once.
 */
export async function verifyAndWrapMediaStream(
  source: ReadableStream<Uint8Array>,
  claimedUpstreamMime: string,
  expectedTicketMime?: string
): Promise<VerifiedStreamResult> {
  const upstreamFormat = normalizeCanonicalMediaFormat(claimedUpstreamMime);
  if (!upstreamFormat) {
    await source.cancel().catch(() => {});
    throw new SecurityValidationError(
      'UNSUPPORTED_MEDIA_TYPE',
      'Upstream returned an unsupported media Content-Type.',
      415
    );
  }

  if (expectedTicketMime) {
    const ticketFormat = normalizeCanonicalMediaFormat(expectedTicketMime);
    if (!ticketFormat || ticketFormat.family !== upstreamFormat.family) {
      await source.cancel().catch(() => {});
      throw new SecurityValidationError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Remote media type changed or does not match the inspected resource.',
        415
      );
    }
  }

  const reader = source.getReader();
  const bufferedChunks: Uint8Array[] = [];
  let totalBuffered = 0;
  let verified: VerifiedMediaSignature | null = null;

  try {
    while (totalBuffered < MAX_MEDIA_SNIFF_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      bufferedChunks.push(value);
      totalBuffered += value.byteLength;

      const partial = buildPrefixSlice(bufferedChunks, totalBuffered);

      if (partial.length >= 4 && detectDisallowedNonMediaContent(partial) !== null) {
        await reader.cancel().catch(() => {});
        throw new SecurityValidationError(
          'UNSUPPORTED_MEDIA_TYPE',
          'Remote file content failed media signature verification.',
          415
        );
      }

      try {
        verified = verifyMediaMagicBytes(partial, upstreamFormat.mimeType);
        break;
      } catch {
        // Signature may span additional chunks (e.g. late EBML DocType or extended ftyp brands);
        // keep reading incrementally up to MAX_MEDIA_SNIFF_BYTES or EOF.
      }
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }

  if (!verified) {
    const finalPrefix = buildPrefixSlice(bufferedChunks, totalBuffered);
    try {
      verified = verifyMediaMagicBytes(finalPrefix, upstreamFormat.mimeType);
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    }
  }

  let bufferedIndex = 0;
  const passthroughStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (bufferedIndex < bufferedChunks.length) {
        const chunk = bufferedChunks[bufferedIndex];
        // Drop reference immediately once handed downstream to avoid retaining prefix chunks
        bufferedChunks[bufferedIndex] = new Uint8Array(0);
        bufferedIndex += 1;
        controller.enqueue(chunk);
        return;
      }

      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value && value.byteLength > 0) {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      bufferedChunks.length = 0;
      await reader.cancel(reason).catch(() => {});
    },
  });

  return {
    verified,
    stream: passthroughStream,
  };
}
