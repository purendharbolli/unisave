import 'server-only';
import {
  ALLOWED_DIRECT_MIME_TYPES,
  type InspectResponse,
  type MediaKind,
  type ServerMediaFormatOption,
  type SupportedMediaExtension,
} from '../contracts';
import {
  SecurityValidationError,
  parseValidatedContentLength,
  safeFetchWithRedirectValidation,
} from '../url-security';
import type { MediaProviderAdapter, ProviderInspectContext } from './types';

interface MimeMetadata {
  type: MediaKind;
  extension: SupportedMediaExtension;
  label: string;
}

const DIRECT_MIME_MAP: Record<(typeof ALLOWED_DIRECT_MIME_TYPES)[number], MimeMetadata> = {
  'video/mp4': { type: 'video', extension: 'mp4', label: 'Original Video (MP4)' },
  'video/webm': { type: 'video', extension: 'webm', label: 'Original Video (WebM)' },
  'video/quicktime': { type: 'video', extension: 'mov', label: 'Original Video (MOV)' },
  'video/x-matroska': { type: 'video', extension: 'mkv', label: 'Original Video (MKV)' },
  'audio/mpeg': { type: 'audio', extension: 'mp3', label: 'Original Audio (MP3)' },
  'audio/mp3': { type: 'audio', extension: 'mp3', label: 'Original Audio (MP3)' },
  'audio/mp4': { type: 'audio', extension: 'm4a', label: 'Original Audio (M4A)' },
  'audio/aac': { type: 'audio', extension: 'm4a', label: 'Original Audio (AAC/M4A)' },
  'audio/ogg': { type: 'audio', extension: 'ogg', label: 'Original Audio (OGG)' },
  'audio/wav': { type: 'audio', extension: 'wav', label: 'Original Audio (WAV)' },
  'audio/x-wav': { type: 'audio', extension: 'wav', label: 'Original Audio (WAV)' },
  'audio/webm': { type: 'audio', extension: 'webm', label: 'Original Audio (WebM)' },
};

const BLOCKED_NON_MEDIA_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.php',
  '.asp',
  '.aspx',
  '.jsp',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.json',
  '.xml',
  '.txt',
  '.csv',
  '.md',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.exe',
  '.msi',
  '.dmg',
  '.iso',
  '.apk',
  '.sh',
  '.bat',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
]);

const FIXED_INSPECT_HEADERS: Record<string, string> = {
  'user-agent': 'UniSave-Inspector/1.0',
  accept: 'video/*, audio/*;q=0.9, */*;q=0.1',
};

function getLowercaseExtension(pathname: string): string | null {
  const lastSegment = pathname.split('/').pop() ?? '';
  const dotIdx = lastSegment.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  return lastSegment.slice(dotIdx).toLowerCase();
}

function normalizeMimeType(rawContentType: string | null): string | null {
  if (!rawContentType) return null;
  const base = rawContentType.split(';')[0]?.trim().toLowerCase();
  if (!base || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base)) {
    return null;
  }
  return base;
}

function sanitizeFilename(raw: string): string | undefined {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return undefined;
  }
  return cleaned.slice(0, 255);
}

/**
 * Extracts and sanitizes a filename from Content-Disposition.
 * Supports RFC 5987 `filename*=` and properly delimited `filename=`,
 * ignoring malformed/unbalanced quotes or path traversal sequences.
 */
export function extractFilenameFromContentDisposition(
  headerValue: string | null
): string | undefined {
  if (!headerValue) return undefined;

  const params = headerValue.split(';').slice(1);

  // Pass 1: Prefer RFC 5987 filename*=
  for (const param of params) {
    const match = /^\s*filename\*\s*=\s*(.+?)\s*$/i.exec(param);
    if (!match?.[1]) continue;

    let rawVal = match[1].trim();
    if (
      (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
    ) {
      rawVal = rawVal.slice(1, -1).trim();
    } else if (/["']/.test(rawVal) && !rawVal.includes("''")) {
      continue;
    }

    const parts = rawVal.split("''");
    if (parts.length < 2) continue;
    const encoded = parts.slice(1).join("''");
    if (!encoded || /["']/.test(encoded)) continue;

    try {
      const decoded = sanitizeFilename(decodeURIComponent(encoded));
      if (decoded) return decoded;
    } catch {
      // Ignore malformed percent-encoding
    }
  }

  // Pass 2: Standard filename="..." or unquoted token without stray quotes
  for (const param of params) {
    const match = /^\s*filename\s*=\s*(.+?)\s*$/i.exec(param);
    if (!match?.[1]) continue;

    const rawVal = match[1].trim();
    if (!rawVal) continue;

    if (rawVal.startsWith('"') || rawVal.endsWith('"')) {
      if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
        const inner = rawVal.slice(1, -1);
        if (!inner.includes('"')) {
          const sanitized = sanitizeFilename(inner);
          if (sanitized) return sanitized;
        }
      }
      // Unbalanced or malformed quotes: ignore parameter
      continue;
    }

    if (/["']/.test(rawVal)) {
      continue;
    }

    if (!/\s/.test(rawVal)) {
      const sanitized = sanitizeFilename(rawVal);
      if (sanitized) return sanitized;
    }
  }

  return undefined;
}

function extractFilenameFromUrl(url: URL): string | undefined {
  const rawSeg = url.pathname.split('/').filter(Boolean).pop();
  if (!rawSeg) return undefined;
  try {
    return sanitizeFilename(decodeURIComponent(rawSeg));
  } catch {
    return sanitizeFilename(rawSeg);
  }
}

/**
 * Strictly parses HTTP 206 Content-Range headers and rejects malformed,
 * inconsistent, or limit-overflowing totals (including > Number.MAX_SAFE_INTEGER).
 */
export function parseContentRangeTotalBytes(
  contentRangeHeader: string | null,
  maxBytes: number
): number | undefined {
  if (contentRangeHeader === null) return undefined;

  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRangeHeader.trim());
  if (!match) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Upstream returned a malformed Content-Range header.',
      502
    );
  }

  const start = BigInt(match[1]);
  const end = BigInt(match[2]);

  if (start > end) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Upstream returned an inconsistent Content-Range header.',
      502
    );
  }

  if (match[3] === '*') {
    return undefined;
  }

  const total = BigInt(match[3]);
  if (end >= total) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Upstream returned an inconsistent Content-Range header.',
      502
    );
  }

  if (total > BigInt(maxBytes)) {
    throw new SecurityValidationError(
      'MEDIA_TOO_LARGE',
      `Remote media size exceeds maximum limit of ${maxBytes} bytes.`,
      413
    );
  }

  return Number(total);
}

function handleUpstreamErrorStatus(status: number): never {
  if (status === 404 || status === 410) {
    throw new SecurityValidationError(
      'NOT_FOUND',
      `Remote media resource was not found (HTTP ${status}).`,
      404
    );
  }
  if (status === 401 || status === 403) {
    throw new SecurityValidationError(
      'PLATFORM_RESTRICTED',
      `Remote server denied access to this resource (HTTP ${status}).`,
      403
    );
  }
  throw new SecurityValidationError(
    'UPSTREAM_ERROR',
    `Remote server returned an unexpected response (HTTP ${status}).`,
    502
  );
}

/**
 * Direct HTTP/HTTPS media metadata inspection provider.
 *
 * Security & verification scope:
 * - Relies strictly on SSRF-hardened `safeFetchWithRedirectValidation` (`HEAD` + bounded `GET Range: bytes=0-0` fallback).
 * - Validates HTTP `Content-Type` headers against `ALLOWED_DIRECT_MIME_TYPES`.
 * - Note: Metadata inspection does NOT download full files or perform magic-byte content sniffing;
 *   full magic-byte file verification belongs to the future download/processing milestone.
 */
export class DirectMediaProvider implements MediaProviderAdapter {
  readonly id = 'direct' as const;
  readonly name = 'Direct URLs';
  readonly mode = 'direct_url' as const;
  readonly status = 'SUPPORTED' as const;

  matches(url: URL): boolean {
    // Avoid probing bare website homepages (`https://example.com/` with no path or query).
    // Extensionless media paths (e.g., `/stream?id=42` or `/file`) remain supported.
    if (url.pathname === '/' && url.search === '') {
      return false;
    }
    return true;
  }

  async inspect(ctx: ProviderInspectContext): Promise<InspectResponse> {
    const pathExt = getLowercaseExtension(ctx.url.pathname);
    if (pathExt && BLOCKED_NON_MEDIA_EXTENSIONS.has(pathExt)) {
      throw new SecurityValidationError(
        'UNSUPPORTED_MEDIA_TYPE',
        `File extension "${pathExt}" is not a supported audio or video media type.`,
        415
      );
    }

    const timeoutMs = ctx.fetchOptions?.timeoutMs ?? ctx.config.network.fetchTimeoutMs;
    const bodyTimeoutMs = ctx.fetchOptions?.bodyTimeoutMs ?? timeoutMs;
    const maxRedirects = ctx.fetchOptions?.maxRedirects ?? ctx.config.network.maxRedirects;
    const maxBytes = ctx.config.limits.maxInputSizeBytes;
    const allowedPorts = ctx.config.network.allowedPorts;

    let probeResult = await safeFetchWithRedirectValidation(ctx.canonicalUrl, {
      method: 'HEAD',
      headers: FIXED_INSPECT_HEADERS,
      timeoutMs,
      bodyTimeoutMs,
      maxRedirects,
      maxContentLengthBytes: maxBytes,
      allowedPorts,
      dnsResolver: ctx.fetchOptions?.dnsResolver,
      fetchFn: ctx.fetchOptions?.fetchFn,
    });

    const headStatus = probeResult.response.status;
    const headMime = normalizeMimeType(probeResult.response.headers.get('content-type'));

    const shouldFallbackToRangeGet =
      headStatus === 405 ||
      headStatus === 501 ||
      ((headStatus === 200 || headStatus === 206) && headMime === null);

    if (shouldFallbackToRangeGet) {
      await probeResult.response.body?.cancel().catch(() => {});
      probeResult = await safeFetchWithRedirectValidation(ctx.canonicalUrl, {
        method: 'GET',
        headers: {
          ...FIXED_INSPECT_HEADERS,
          range: 'bytes=0-0',
        },
        timeoutMs,
        bodyTimeoutMs,
        maxRedirects,
        maxContentLengthBytes: maxBytes,
        allowedPorts,
        dnsResolver: ctx.fetchOptions?.dnsResolver,
        fetchFn: ctx.fetchOptions?.fetchFn,
      });
    }

    const { response, finalTarget } = probeResult;
    try {
      if (response.status < 200 || response.status >= 300) {
        handleUpstreamErrorStatus(response.status);
      }

      const contentType = normalizeMimeType(response.headers.get('content-type'));
      if (!contentType) {
        throw new SecurityValidationError(
          'UNSUPPORTED_MEDIA_TYPE',
          'Remote server did not provide a valid media Content-Type header.',
          415
        );
      }

      const mimeMeta = (DIRECT_MIME_MAP as Record<string, MimeMetadata | undefined>)[contentType];
      if (!mimeMeta) {
        throw new SecurityValidationError(
          'UNSUPPORTED_MEDIA_TYPE',
          `Unsupported media MIME type "${contentType}". Only permitted audio and video formats are supported.`,
          415
        );
      }

      // Resolve actual file size honestly without inventing data
      let contentLengthBytes: number | undefined;
      if (response.status === 206) {
        contentLengthBytes = parseContentRangeTotalBytes(
          response.headers.get('content-range'),
          maxBytes
        );
      } else {
        const parsedLen = parseValidatedContentLength(response.headers);
        if (parsedLen !== null) {
          contentLengthBytes = parsedLen;
        }
      }

      const acceptsRanges =
        response.status === 206 ||
        (response.headers.get('accept-ranges')?.toLowerCase().includes('bytes') ?? false);

      const filename =
        extractFilenameFromContentDisposition(response.headers.get('content-disposition')) ??
        extractFilenameFromUrl(finalTarget.url);

      const rawLastModified = response.headers.get('last-modified')?.trim();
      const lastModified =
        rawLastModified && !Number.isNaN(Date.parse(rawLastModified))
          ? rawLastModified.slice(0, 100)
          : undefined;

      const formatOption: ServerMediaFormatOption = {
        id: 'direct-source',
        label: mimeMeta.label,
        quality: 'Source',
        extension: mimeMeta.extension,
        type: mimeMeta.type,
        mimeType: contentType,
        ...(contentLengthBytes !== undefined ? { sizeBytes: contentLengthBytes } : {}),
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      };

      return {
        requestId: ctx.requestId,
        canonicalUrl: finalTarget.canonicalUrl,
        platformId: this.id,
        platformName: this.name,
        integrationStatus: this.status,
        integrationMode: this.mode,
        media: {
          title: filename ?? 'Direct Media Resource',
          ...(filename ? { filename } : {}),
          contentType,
          ...(contentLengthBytes !== undefined ? { contentLengthBytes } : {}),
          isDirectStream: true,
          acceptsRanges,
          ...(lastModified ? { lastModified } : {}),
          finalUrl: finalTarget.canonicalUrl,
          formats: [formatOption],
        },
      };
    } finally {
      // Never buffer or leak unconsumed response streams during inspection
      await response.body?.cancel().catch(() => {});
    }
  }
}
