import 'server-only';
import crypto from 'node:crypto';
import {
  DownloadTicketRequestSchema,
  DownloadTicketResponseSchema,
  type SupportedMediaExtension,
} from './contracts';
import {
  getDownloadTicketStore,
  isValidOpaqueDownloadToken,
  type DownloadTicketStore,
} from './download-ticket';
import { EnvConfigurationError, getServerEnv, type ServerConfig } from './env';
import {
  buildErrorResponse,
  extractClientKey,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
  type SanitizedLogEntry,
} from './inspect-service';
import { verifyAndWrapMediaStream } from './media-sniff';
import { extractFilenameFromContentDisposition } from './providers/direct-media';
import { getDefaultProviderRegistry, type ProviderRegistry } from './providers/registry';
import type { ProviderInspectContext } from './providers/types';
import {
  bindStreamLeaseToReadableStream,
  getRateLimiter,
  getStreamLeaseLimiter,
  RateLimitBackendError,
  type RateLimiter,
  type StreamLeaseLimiter,
} from './rate-limit';
import {
  parseValidatedContentLength,
  safeFetchWithRedirectValidation,
  SecurityValidationError,
  validateUrlSyntax,
} from './url-security';

const FIXED_DOWNLOAD_HEADERS: Record<string, string> = {
  'user-agent': 'UniSave-Downloader/1.0',
  accept: 'video/*, audio/*;q=0.9, */*;q=0.1',
  'accept-encoding': 'identity',
};

const DOWNLOAD_SECURITY_HEADERS: Record<string, string> = {
  'referrer-policy': 'no-referrer',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shouldRenderHtmlDownloadError(req: Request): boolean {
  const accept = req.headers.get('accept')?.toLowerCase() ?? '';
  if (!accept.includes('text/html')) {
    return false;
  }
  const jsonIndex = accept.indexOf('application/json');
  const htmlIndex = accept.indexOf('text/html');
  return jsonIndex === -1 || htmlIndex < jsonIndex;
}

function buildDownloadErrorResponse(
  requestId: string,
  code: Parameters<typeof buildErrorResponse>[1],
  message: string,
  status: number,
  extraHeaders: Record<string, string> = {},
  req?: Request
): Response {
  if (req && shouldRenderHtmlDownloadError(req)) {
    const safeCode = escapeHtml(code);
    const safeMessage = escapeHtml(message);
    const safeRequestId = escapeHtml(requestId);
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>Download Unavailable — UniSave</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0B0C10; color: #F5F5F7; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 480px; width: 100%; background: #14161D; border: 1px solid #1C1F29; border-radius: 16px; padding: 28px; box-sizing: border-box; }
    .badge { display: inline-block; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: #FCA5A5; background: rgba(239,68,68,.12); border: 1px solid rgba(239,68,68,.3); padding: 4px 10px; border-radius: 999px; margin-bottom: 14px; }
    h1 { font-size: 20px; margin: 0 0 10px; }
    p { font-size: 14px; line-height: 1.55; color: #9295A5; margin: 0 0 18px; }
    .meta { font-family: ui-monospace, monospace; font-size: 11px; color: #9295A5; background: #0B0C10; border: 1px solid #1C1F29; border-radius: 10px; padding: 10px 12px; margin-bottom: 20px; word-break: break-all; }
    a { display: inline-block; background: #7775FF; color: #FFFFFF; text-decoration: none; font-weight: 600; font-size: 14px; padding: 10px 16px; border-radius: 10px; }
  </style>
</head>
<body>
  <main class="card" role="main">
    <span class="badge">${safeCode}</span>
    <h1>Unable to deliver media file</h1>
    <p>${safeMessage}</p>
    <div class="meta">Request ID: ${safeRequestId}</div>
    <a href="/">Return to UniSave</a>
  </main>
</body>
</html>`;

    return new Response(html, {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        'x-request-id': requestId,
        ...DOWNLOAD_SECURITY_HEADERS,
        ...extraHeaders,
      },
    });
  }

  return buildErrorResponse(requestId, code, message, status, {
    ...DOWNLOAD_SECURITY_HEADERS,
    ...extraHeaders,
  });
}

export interface DownloadHandlerDependencies {
  config?: ServerConfig;
  registry?: ProviderRegistry;
  rateLimiter?: RateLimiter;
  leaseLimiter?: StreamLeaseLimiter;
  ticketStore?: DownloadTicketStore;
  fetchOptions?: ProviderInspectContext['fetchOptions'] & {
    idleTimeoutMs?: number;
    executionBudgetMs?: number;
  };
  logger?: (entry: SanitizedLogEntry) => void;
}

function buildSafeAttachmentFilename(
  rawName: string | undefined,
  verifiedExtension: SupportedMediaExtension
): string {
  const leaf = (rawName ?? 'unisave-media').split(/[\\/]/).pop() ?? 'unisave-media';
  const cleaned = leaf.replace(/[\x00-\x1f\x7f"';<>:|?*]/g, '_').trim();
  const withoutEdgeDots = cleaned.replace(/^\.+|\.+$/g, '') || 'unisave-media';
  const expectedSuffix = `.${verifiedExtension}`;

  const stem = withoutEdgeDots.toLowerCase().endsWith(expectedSuffix)
    ? withoutEdgeDots.slice(0, -expectedSuffix.length)
    : withoutEdgeDots.replace(/\.[a-z0-9]{1,8}$/i, '');

  const safeStem = (stem.replace(/^\.+|\.+$/g, '') || 'unisave-media').slice(0, 160);
  return `${safeStem}${expectedSuffix}`;
}

function formatAttachmentDispositionHeader(filename: string): string {
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\;\r\n]/g, '_')
      .trim() || 'unisave-media';
  const encodedUtf8 = encodeURIComponent(filename).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function handleDownloadUpstreamStatus(status: number): never {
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
 * `POST /api/download/ticket`
 * Issues an opaque, short-lived (120s), client-bound one-time Redis ticket after validating
 * provider support and probing real remote metadata.
 */
export async function handleCreateDownloadTicketRequest(
  req: Request,
  deps: DownloadHandlerDependencies = {}
): Promise<Response> {
  const requestId = `req_${crypto.randomUUID()}`;
  const log =
    deps.logger ??
    ((entry: SanitizedLogEntry) => {
      console.error(JSON.stringify(entry));
    });
  let rateHeaders: Record<string, string> = {};

  try {
    const config = deps.config ?? getServerEnv();
    const registry = deps.registry ?? getDefaultProviderRegistry();
    const rateLimiter = deps.rateLimiter ?? getRateLimiter('download', config);
    const ticketStore = deps.ticketStore ?? getDownloadTicketStore(config);

    const clientKey = extractClientKey(req, config.network.trustedProxy);
    const rateCheck = await rateLimiter.check(clientKey);
    rateHeaders = {
      'x-ratelimit-limit': String(rateCheck.limit),
      'x-ratelimit-remaining': String(rateCheck.remaining),
      'x-ratelimit-reset': String(Math.ceil(rateCheck.resetAtMs / 1000)),
    };

    if (!rateCheck.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((rateCheck.resetAtMs - Date.now()) / 1000));
      return buildDownloadErrorResponse(
        requestId,
        'RATE_LIMITED',
        'Too many download ticket requests. Please wait a moment and try again.',
        429,
        {
          ...rateHeaders,
          'retry-after': String(retryAfterSec),
        }
      );
    }

    const rawBody = await readBoundedJsonBody(req, MAX_JSON_BODY_BYTES);
    const parsedInput = DownloadTicketRequestSchema.safeParse(rawBody);
    if (!parsedInput.success) {
      const firstMsg = parsedInput.error.issues[0]?.message ?? 'Invalid download ticket request.';
      return buildDownloadErrorResponse(requestId, 'VALIDATION_ERROR', firstMsg, 400, rateHeaders);
    }

    const syntax = validateUrlSyntax(parsedInput.data.url, {
      allowedPorts: config.network.allowedPorts,
    });

    const adapter = registry.resolve(syntax.url);
    if (!adapter) {
      return buildDownloadErrorResponse(
        requestId,
        'UNSUPPORTED_MEDIA_TYPE',
        'This URL does not appear to point to a supported direct media resource.',
        415,
        rateHeaders
      );
    }

    if (adapter.status !== 'SUPPORTED' || adapter.mode !== 'direct_url') {
      return buildDownloadErrorResponse(
        requestId,
        'PLATFORM_RESTRICTED',
        'Direct downloads from this platform are not available.',
        403,
        rateHeaders
      );
    }

    const inspectResult = await adapter.inspect({
      requestId,
      url: syntax.url,
      canonicalUrl: syntax.canonicalUrl,
      config,
      fetchOptions: deps.fetchOptions,
    });

    if (inspectResult.integrationStatus !== 'SUPPORTED' || !inspectResult.media) {
      return buildDownloadErrorResponse(
        requestId,
        'UNSUPPORTED_MEDIA_TYPE',
        'Remote resource is not available as a supported direct download.',
        415,
        rateHeaders
      );
    }

    const selectedFormat = inspectResult.media.formats.find(
      (f) => f.id === parsedInput.data.formatId && !f.requiresProcessing
    );
    if (!selectedFormat) {
      return buildDownloadErrorResponse(
        requestId,
        'VALIDATION_ERROR',
        'Requested format identifier is not supported for direct download.',
        400,
        rateHeaders
      );
    }

    const issued = await ticketStore.create(
      {
        canonicalUrl: inspectResult.canonicalUrl,
        platformId: inspectResult.platformId,
        formatId: selectedFormat.id,
        expectedMimeType: inspectResult.media.contentType,
        expectedExtension: selectedFormat.extension,
        ...(inspectResult.media.filename ? { filename: inspectResult.media.filename } : {}),
        ...(inspectResult.media.contentLengthBytes !== undefined
          ? { contentLengthBytes: inspectResult.media.contentLengthBytes }
          : {}),
      },
      clientKey
    );

    const payload = DownloadTicketResponseSchema.parse({
      requestId,
      token: issued.token,
      downloadUrl: `/api/download?token=${encodeURIComponent(issued.token)}`,
      expiresAt: new Date(issued.expiresAtMs).toISOString(),
      expiresInSeconds: issued.expiresInSeconds,
    });

    return new Response(JSON.stringify(payload), {
      status: 201,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-request-id': requestId,
        ...DOWNLOAD_SECURITY_HEADERS,
        ...rateHeaders,
      },
    });
  } catch (err) {
    if (err instanceof SecurityValidationError) {
      return buildDownloadErrorResponse(requestId, err.code, err.message, err.statusCode, rateHeaders);
    }

    if (err instanceof RateLimitBackendError || err instanceof EnvConfigurationError) {
      log({
        event: err instanceof RateLimitBackendError ? 'rate_limit_backend_error' : 'config_error',
        requestId,
        errorType: err.name,
      });
      return buildDownloadErrorResponse(
        requestId,
        'SERVICE_UNAVAILABLE',
        'Download service is temporarily unavailable. Please try again shortly.',
        503,
        rateHeaders
      );
    }

    log({
      event: 'download_ticket_unexpected_error',
      requestId,
      errorType: err instanceof Error ? err.name : 'NonError',
    });
    return buildDownloadErrorResponse(
      requestId,
      'INTERNAL_ERROR',
      'An unexpected error occurred while creating the download ticket.',
      500,
      rateHeaders
    );
  }
}

/**
 * `GET /api/download?token=...`
 * Atomically consumes a client-bound opaque ticket, re-runs SSRF + DNS-pinned validation,
 * validates Content-Encoding, verifies <= 8 KB media magic bytes, acquires a concurrency lease,
 * and streams actual media with strict 100 MB, total-duration, and idle-timeout enforcement.
 *
 * Security ordering rationale (L-2):
 * Atomic one-time ticket consumption occurs BEFORE concurrency lease acquisition so bogus,
 * expired, or replayed tokens cannot transiently exhaust per-client or shared stream leases.
 * If the caller already reached `maxConcurrentStreamsPerClient`, `429` is returned cleanly and
 * the user requests a fresh ticket after an active download completes.
 */
export async function handleDownloadRequest(
  req: Request,
  deps: DownloadHandlerDependencies = {}
): Promise<Response> {
  const requestId = `req_${crypto.randomUUID()}`;
  const log =
    deps.logger ??
    ((entry: SanitizedLogEntry) => {
      console.error(JSON.stringify(entry));
    });
  let rateHeaders: Record<string, string> = {};

  try {
    const config = deps.config ?? getServerEnv();
    const registry = deps.registry ?? getDefaultProviderRegistry();
    const rateLimiter = deps.rateLimiter ?? getRateLimiter('download', config);
    const leaseLimiter = deps.leaseLimiter ?? getStreamLeaseLimiter(config);
    const ticketStore = deps.ticketStore ?? getDownloadTicketStore(config);

    const clientKey = extractClientKey(req, config.network.trustedProxy);
    const rateCheck = await rateLimiter.check(clientKey);
    rateHeaders = {
      'x-ratelimit-limit': String(rateCheck.limit),
      'x-ratelimit-remaining': String(rateCheck.remaining),
      'x-ratelimit-reset': String(Math.ceil(rateCheck.resetAtMs / 1000)),
    };

    if (!rateCheck.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((rateCheck.resetAtMs - Date.now()) / 1000));
      return buildDownloadErrorResponse(
        requestId,
        'RATE_LIMITED',
        'Too many download requests. Please wait a moment and try again.',
        429,
        {
          ...rateHeaders,
          'retry-after': String(retryAfterSec),
        },
        req
      );
    }

    const reqUrl = new URL(req.url);
    const token = reqUrl.searchParams.get('token')?.trim() ?? '';
    if (!isValidOpaqueDownloadToken(token)) {
      return buildDownloadErrorResponse(
        requestId,
        'VALIDATION_ERROR',
        'A valid download ticket token is required.',
        400,
        rateHeaders,
        req
      );
    }

    if (req.signal?.aborted) {
      return buildDownloadErrorResponse(
        requestId,
        'UPSTREAM_TIMEOUT',
        'Download request was cancelled.',
        408,
        rateHeaders,
        req
      );
    }

    const consumed = await ticketStore.consume(token, clientKey);
    if (consumed.status === 'not_found') {
      return buildDownloadErrorResponse(
        requestId,
        'NOT_FOUND',
        'Download ticket is invalid, expired, or has already been used.',
        404,
        rateHeaders,
        req
      );
    }
    if (consumed.status === 'client_mismatch') {
      return buildDownloadErrorResponse(
        requestId,
        'BLOCKED_TARGET',
        'Download ticket does not match client identity.',
        403,
        rateHeaders,
        req
      );
    }

    const ticket = consumed.ticket;
    const syntax = validateUrlSyntax(ticket.canonicalUrl, {
      allowedPorts: config.network.allowedPorts,
    });
    const adapter = registry.resolve(syntax.url);
    if (!adapter || adapter.status !== 'SUPPORTED' || adapter.mode !== 'direct_url') {
      return buildDownloadErrorResponse(
        requestId,
        'PLATFORM_RESTRICTED',
        'Download source is not permitted.',
        403,
        rateHeaders,
        req
      );
    }

    const leaseResult = await leaseLimiter.acquire(clientKey);
    if (!leaseResult.allowed || !leaseResult.lease) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((leaseResult.retryAfterMs ?? 5_000) / 1000)
      );
      return buildDownloadErrorResponse(
        requestId,
        'RATE_LIMITED',
        'Too many concurrent downloads in progress. Please wait for an active download to finish and request a new download ticket.',
        429,
        {
          ...rateHeaders,
          'retry-after': String(retryAfterSec),
        },
        req
      );
    }

    const lease = leaseResult.lease;
    let leaseOwnedByStream = false;

    try {
      const timeoutMs = deps.fetchOptions?.timeoutMs ?? config.network.fetchTimeoutMs;
      const idleTimeoutMs =
        deps.fetchOptions?.idleTimeoutMs ?? config.network.streamIdleTimeoutMs;
      const bodyTimeoutMs =
        deps.fetchOptions?.bodyTimeoutMs ?? config.network.streamMaxDurationMs;
      const executionBudgetMs =
        deps.fetchOptions?.executionBudgetMs ?? config.network.executionBudgetMs;
      const effectiveBodyTimeoutMs = Math.min(bodyTimeoutMs, executionBudgetMs);

      const { response } = await safeFetchWithRedirectValidation(syntax.canonicalUrl, {
        method: 'GET',
        headers: FIXED_DOWNLOAD_HEADERS,
        timeoutMs,
        idleTimeoutMs,
        bodyTimeoutMs: effectiveBodyTimeoutMs,
        executionBudgetMs,
        maxRedirects: deps.fetchOptions?.maxRedirects ?? config.network.maxRedirects,
        maxContentLengthBytes: config.limits.maxInputSizeBytes,
        allowedPorts: config.network.allowedPorts,
        dnsResolver: deps.fetchOptions?.dnsResolver,
        fetchFn: deps.fetchOptions?.fetchFn,
        signal: req.signal,
      });

      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        handleDownloadUpstreamStatus(response.status);
      }

      const rawContentEncoding = response.headers.get('content-encoding');
      if (rawContentEncoding !== null) {
        const normalizedEncoding = rawContentEncoding.trim().toLowerCase();
        if (normalizedEncoding !== '' && normalizedEncoding !== 'identity') {
          await response.body?.cancel().catch(() => {});
          throw new SecurityValidationError(
            'UNSUPPORTED_MEDIA_TYPE',
            'Compressed upstream responses are not permitted for direct media downloads.',
            415
          );
        }
      }

      if (!response.body) {
        throw new SecurityValidationError(
          'UPSTREAM_ERROR',
          'Remote server returned an empty response body.',
          502
        );
      }

      const rawUpstreamMime = response.headers.get('content-type') ?? '';
      const verifiedResult = await verifyAndWrapMediaStream(
        response.body,
        rawUpstreamMime,
        ticket.expectedMimeType
      );

      const upstreamLength = parseValidatedContentLength(response.headers);
      const upstreamFilename =
        extractFilenameFromContentDisposition(response.headers.get('content-disposition')) ??
        ticket.filename;
      const safeFilename = buildSafeAttachmentFilename(
        upstreamFilename,
        verifiedResult.verified.extension
      );

      const leasedStream = bindStreamLeaseToReadableStream(
        verifiedResult.stream,
        lease,
        req.signal
      );
      leaseOwnedByStream = true;

      const responseHeaders = new Headers({
        'content-type': verifiedResult.verified.mimeType,
        'content-disposition': formatAttachmentDispositionHeader(safeFilename),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': 'no-store',
        'accept-ranges': 'none',
        'x-request-id': requestId,
        ...DOWNLOAD_SECURITY_HEADERS,
        ...rateHeaders,
      });

      if (upstreamLength !== null) {
        responseHeaders.set('content-length', String(upstreamLength));
      }

      return new Response(leasedStream, {
        status: 200,
        headers: responseHeaders,
      });
    } catch (innerErr) {
      if (!leaseOwnedByStream) {
        await lease.release().catch(() => {});
      }
      throw innerErr;
    }
  } catch (err) {
    if (err instanceof SecurityValidationError) {
      return buildDownloadErrorResponse(
        requestId,
        err.code,
        err.message,
        err.statusCode,
        rateHeaders,
        req
      );
    }

    if (err instanceof RateLimitBackendError || err instanceof EnvConfigurationError) {
      log({
        event: err instanceof RateLimitBackendError ? 'rate_limit_backend_error' : 'config_error',
        requestId,
        errorType: err.name,
      });
      return buildDownloadErrorResponse(
        requestId,
        'SERVICE_UNAVAILABLE',
        'Download service is temporarily unavailable. Please try again shortly.',
        503,
        rateHeaders,
        req
      );
    }

    if (err instanceof Error && err.name === 'AbortError') {
      log({
        event: 'download_aborted',
        requestId,
        errorType: 'AbortError',
      });
      return buildDownloadErrorResponse(
        requestId,
        'UPSTREAM_TIMEOUT',
        'Download stream was cancelled.',
        408,
        rateHeaders,
        req
      );
    }

    log({
      event: 'download_unexpected_error',
      requestId,
      errorType: err instanceof Error ? err.name : 'NonError',
    });
    return buildDownloadErrorResponse(
      requestId,
      'INTERNAL_ERROR',
      'An unexpected error occurred while streaming media.',
      500,
      rateHeaders,
      req
    );
  }
}
