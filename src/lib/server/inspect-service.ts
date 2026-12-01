import 'server-only';
import crypto from 'node:crypto';
import {
  ApiErrorResponseSchema,
  InspectRequestSchema,
  InspectResponseSchema,
  type ApiErrorCode,
  type ApiErrorResponse,
} from './contracts';
import { EnvConfigurationError, getServerEnv, type ServerConfig } from './env';
import { classifyIpAddress } from './ip-security';
import { getDefaultProviderRegistry, type ProviderRegistry } from './providers/registry';
import type { ProviderInspectContext } from './providers/types';
import {
  getDefaultInspectRateLimiter,
  RateLimitBackendError,
  type RateLimiter,
} from './rate-limit';
import { SecurityValidationError, validateUrlSyntax } from './url-security';

export const MAX_JSON_BODY_BYTES = 8192;
const SHARED_UNTRUSTED_BUCKET = 'ip:untrusted-proxy-shared';

export interface SanitizedLogEntry {
  event: string;
  requestId: string;
  errorType: string;
}

export interface InspectHandlerDependencies {
  config?: ServerConfig;
  registry?: ProviderRegistry;
  rateLimiter?: RateLimiter;
  fetchOptions?: ProviderInspectContext['fetchOptions'];
  logger?: (entry: SanitizedLogEntry) => void;
}

export function buildErrorResponse(
  requestId: string,
  code: ApiErrorCode,
  message: string,
  status: number,
  extraHeaders: Record<string, string> = {}
): Response {
  const payload: ApiErrorResponse = ApiErrorResponseSchema.parse({
    requestId,
    error: {
      code,
      message,
    },
  });

  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-request-id': requestId,
      ...extraHeaders,
    },
  });
}

/**
 * Extracts a rate-limit bucket key safely.
 *
 * Trusted-proxy assumption:
 * - Only trusts `x-vercel-forwarded-for` / `x-real-ip` when `trustedProxy === 'vercel'`,
 *   where Vercel Edge infrastructure guarantees overwriting those headers on ingress.
 * - Never trusts client-spoofable `X-Forwarded-For` leftmost entries.
 * - When `trustedProxy === 'none'` (or if the trusted header is missing/invalid), falls back
 *   to a single conservative shared bucket so attackers cannot rotate headers to bypass limits
 *   or flood memory with unlimited buckets.
 */
export function extractClientKey(
  req: Request,
  trustedProxy: 'none' | 'vercel'
): string {
  if (trustedProxy !== 'vercel') {
    return SHARED_UNTRUSTED_BUCKET;
  }

  const candidates = [
    req.headers.get('x-vercel-forwarded-for'),
    req.headers.get('x-real-ip'),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const first = raw.split(',')[0]?.trim();
    if (!first) continue;
    const classified = classifyIpAddress(first);
    if (classified.family !== null) {
      return `ip:${classified.ip}`;
    }
  }

  return SHARED_UNTRUSTED_BUCKET;
}

export async function readBoundedJsonBody(req: Request, maxBytes: number): Promise<unknown> {
  const contentType = req.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('application/json')) {
    throw new SecurityValidationError(
      'VALIDATION_ERROR',
      'Content-Type must be application/json.',
      415
    );
  }

  const declaredLength = req.headers.get('content-length');
  if (declaredLength !== null && /^\d+$/.test(declaredLength.trim())) {
    if (Number(declaredLength.trim()) > maxBytes) {
      throw new SecurityValidationError(
        'VALIDATION_ERROR',
        'Request body exceeds maximum allowed size.',
        413
      );
    }
  }

  if (!req.body) {
    throw new SecurityValidationError('VALIDATION_ERROR', 'Request body is required.', 400);
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new SecurityValidationError(
          'VALIDATION_ERROR',
          'Request body exceeds maximum allowed size.',
          413
        );
      }
      chunks.push(value);
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder().decode(combined);
  if (!text.trim()) {
    throw new SecurityValidationError('VALIDATION_ERROR', 'Request body cannot be empty.', 400);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new SecurityValidationError('VALIDATION_ERROR', 'Invalid JSON request body.', 400);
  }
}

export async function handleInspectRequest(
  req: Request,
  deps: InspectHandlerDependencies = {}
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
    const rateLimiter = deps.rateLimiter ?? getDefaultInspectRateLimiter(config);

    const clientKey = extractClientKey(req, config.network.trustedProxy);
    const rateCheck = await rateLimiter.check(clientKey);
    rateHeaders = {
      'x-ratelimit-limit': String(rateCheck.limit),
      'x-ratelimit-remaining': String(rateCheck.remaining),
      'x-ratelimit-reset': String(Math.ceil(rateCheck.resetAtMs / 1000)),
    };

    if (!rateCheck.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((rateCheck.resetAtMs - Date.now()) / 1000));
      return buildErrorResponse(
        requestId,
        'RATE_LIMITED',
        'Too many inspection requests. Please wait a moment and try again.',
        429,
        {
          ...rateHeaders,
          'retry-after': String(retryAfterSec),
        }
      );
    }

    const rawBody = await readBoundedJsonBody(req, MAX_JSON_BODY_BYTES);
    const parsedInput = InspectRequestSchema.safeParse(rawBody);
    if (!parsedInput.success) {
      const firstMsg = parsedInput.error.issues[0]?.message ?? 'Invalid inspection request.';
      return buildErrorResponse(requestId, 'VALIDATION_ERROR', firstMsg, 400, rateHeaders);
    }

    const syntax = validateUrlSyntax(parsedInput.data.url, {
      allowedPorts: config.network.allowedPorts,
    });

    const adapter = registry.resolve(syntax.url);
    if (!adapter) {
      const unsupportedPayload = InspectResponseSchema.parse({
        requestId,
        canonicalUrl: syntax.canonicalUrl,
        platformId: 'unknown',
        platformName: 'Unsupported Source',
        integrationStatus: 'UNSUPPORTED',
        integrationMode: 'restricted',
        notice:
          'This URL does not appear to point to a supported direct media resource or platform integration.',
      });
      return new Response(JSON.stringify(unsupportedPayload), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-request-id': requestId,
          ...rateHeaders,
        },
      });
    }

    const inspectResult = await adapter.inspect({
      requestId,
      url: syntax.url,
      canonicalUrl: syntax.canonicalUrl,
      config,
      fetchOptions: deps.fetchOptions,
    });

    const validatedResponse = InspectResponseSchema.parse(inspectResult);

    return new Response(JSON.stringify(validatedResponse), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-request-id': requestId,
        ...rateHeaders,
      },
    });
  } catch (err) {
    if (err instanceof SecurityValidationError) {
      return buildErrorResponse(requestId, err.code, err.message, err.statusCode, rateHeaders);
    }

    if (err instanceof RateLimitBackendError || err instanceof EnvConfigurationError) {
      log({
        event: err instanceof RateLimitBackendError ? 'rate_limit_backend_error' : 'config_error',
        requestId,
        errorType: err.name,
      });
      return buildErrorResponse(
        requestId,
        'SERVICE_UNAVAILABLE',
        'Inspection service is temporarily unavailable. Please try again shortly.',
        503,
        rateHeaders
      );
    }

    // Structured sanitized logging: never log raw err.message, URLs, query params, or headers
    log({
      event: 'inspect_unexpected_error',
      requestId,
      errorType: err instanceof Error ? err.name : 'NonError',
    });

    return buildErrorResponse(
      requestId,
      'INTERNAL_ERROR',
      'An unexpected error occurred while inspecting the media URL.',
      500,
      rateHeaders
    );
  }
}
