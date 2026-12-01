import 'server-only';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupAddress } from 'node:dns';
import { Readable } from 'node:stream';
import type { ApiErrorCode } from './contracts';
import { classifyIpAddress } from './ip-security';

export interface DnsResolutionRecord {
  address: string;
  family: 4 | 6;
}

export type DnsResolver = (
  hostname: string,
  signal?: AbortSignal
) => Promise<readonly DnsResolutionRecord[]>;

export interface UrlSecurityOptions {
  allowedPorts?: readonly number[];
  maxUrlLength?: number;
}

export interface SafeUrlValidationOptions extends UrlSecurityOptions {
  dnsResolver?: DnsResolver;
  signal?: AbortSignal;
}

export interface ValidatedUrlSyntax {
  url: URL;
  canonicalUrl: string;
  hostname: string;
  port: number;
  isIpLiteral: boolean;
}

export interface ValidatedRemoteTarget extends ValidatedUrlSyntax {
  addresses: readonly DnsResolutionRecord[];
  pinnedAddress: DnsResolutionRecord;
}

export interface SafeFetchOptions extends SafeUrlValidationOptions {
  method?: 'HEAD' | 'GET';
  headers?: Record<string, string>;
  timeoutMs?: number;
  bodyTimeoutMs?: number;
  idleTimeoutMs?: number;
  executionBudgetMs?: number;
  maxRedirects?: number;
  maxContentLengthBytes?: number;
  signal?: AbortSignal;
  fetchFn?: (
    input: string,
    init: RequestInit,
    validatedTarget: ValidatedRemoteTarget
  ) => Promise<Response>;
}

const DEFAULT_MAX_BODY_TIMEOUT_MS = 270_000;

export interface SafeFetchResult {
  response: Response;
  finalTarget: ValidatedRemoteTarget;
  redirectChain: readonly string[];
}

export interface BoundedStreamOptions {
  maxBytes?: number;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  onAbort?: () => void;
}

const DEFAULT_ALLOWED_PORTS: readonly number[] = [80, 443];
const DEFAULT_MAX_URL_LENGTH = 2048;

const BLOCKED_EXACT_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.arpa',
] as const;

export class SecurityValidationError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'SecurityValidationError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export async function defaultDnsResolver(hostname: string): Promise<readonly DnsResolutionRecord[]> {
  const results: LookupAddress[] = await dns.lookup(hostname, { all: true, verbatim: true });
  return results
    .filter((entry) => entry.family === 4 || entry.family === 6)
    .map((entry) => ({
      address: entry.address,
      family: entry.family as 4 | 6,
    }));
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

/**
 * Validates raw URL syntax, scheme, credentials, hostname rules, IP literals, and ports.
 * Canonicalizes trailing-dot hostnames so canonicalUrl matches the validated host.
 */
export function validateUrlSyntax(
  rawUrl: string,
  options: UrlSecurityOptions = {}
): ValidatedUrlSyntax {
  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const maxUrlLength = options.maxUrlLength ?? DEFAULT_MAX_URL_LENGTH;

  if (typeof rawUrl !== 'string') {
    throw new SecurityValidationError('INVALID_URL', 'URL must be a string.', 400);
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new SecurityValidationError('INVALID_URL', 'URL cannot be empty.', 400);
  }

  if (trimmed.length > maxUrlLength) {
    throw new SecurityValidationError(
      'INVALID_URL',
      `URL exceeds maximum length of ${maxUrlLength} characters.`,
      400
    );
  }

  // Reject ASCII control characters, embedded whitespace, or backslashes that confuse URL parsers
  if (/[\x00-\x1f\x7f\s\\]/.test(trimmed)) {
    throw new SecurityValidationError(
      'INVALID_URL',
      'URL contains invalid whitespace, control characters, or backslashes.',
      400
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SecurityValidationError(
      'INVALID_URL',
      'Invalid URL syntax. Provide an explicit http:// or https:// URL.',
      400
    );
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new SecurityValidationError(
      'UNSUPPORTED_PROTOCOL',
      `Unsupported URL protocol "${protocol}". Only http:// and https:// are permitted.`,
      400,
      { protocol }
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SecurityValidationError(
      'INVALID_URL',
      'URLs containing embedded credentials are not permitted.',
      400
    );
  }

  // Normalize trailing FQDN dot and lowercase, and persist on parsed.hostname
  const normalizedHostname = parsed.hostname.replace(/\.+$/, '').toLowerCase();
  if (!normalizedHostname) {
    throw new SecurityValidationError('INVALID_URL', 'URL must contain a valid hostname.', 400);
  }
  if (parsed.hostname !== normalizedHostname) {
    parsed.hostname = normalizedHostname;
  }

  if (BLOCKED_EXACT_HOSTNAMES.has(normalizedHostname)) {
    throw new SecurityValidationError(
      'BLOCKED_TARGET',
      'Target URL points to a restricted or non-public network address.',
      403
    );
  }

  for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
    if (normalizedHostname.endsWith(suffix)) {
      throw new SecurityValidationError(
        'BLOCKED_TARGET',
        'Target URL points to a restricted or non-public network address.',
        403
      );
    }
  }

  const unbracketedHost = stripIpv6Brackets(normalizedHostname);
  const ipClassification = classifyIpAddress(unbracketedHost);
  const isIpLiteral = ipClassification.family !== null;

  if (isIpLiteral) {
    if (!ipClassification.isPublic) {
      throw new SecurityValidationError(
        'BLOCKED_TARGET',
        'Target URL points to a restricted or non-public network address.',
        403
      );
    }
  } else {
    // Domain name must contain at least one dot (blocks single-label intranet hostnames)
    if (!normalizedHostname.includes('.')) {
      throw new SecurityValidationError(
        'BLOCKED_TARGET',
        'Target URL points to a restricted or non-public network address.',
        403
      );
    }
  }

  const effectivePort = parsed.port
    ? Number(parsed.port)
    : protocol === 'https:'
    ? 443
    : 80;

  if (!Number.isInteger(effectivePort) || !allowedPorts.includes(effectivePort)) {
    throw new SecurityValidationError(
      'BLOCKED_TARGET',
      'Target URL port is not permitted.',
      403
    );
  }

  return {
    url: parsed,
    canonicalUrl: parsed.href,
    hostname: normalizedHostname,
    port: effectivePort,
    isIpLiteral,
  };
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

async function awaitWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    void promise.catch(() => {});
    throw createAbortError();
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => {});
      reject(createAbortError());
    };

    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(createAbortError());
        } else {
          resolve(value);
        }
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(createAbortError());
        } else {
          reject(err);
        }
      }
    );
  });
}

/**
 * Resolves a hostname via DNS and verifies that ALL returned IP addresses are publicly routable.
 * Any single non-public address in a multi-record response causes rejection.
 * Cancellation-aware via optional `signal` without leaking listeners or unhandled rejections.
 */
export async function resolveAndValidateHost(
  syntax: ValidatedUrlSyntax,
  dnsResolver: DnsResolver = defaultDnsResolver,
  signal?: AbortSignal
): Promise<ValidatedRemoteTarget> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  if (syntax.isIpLiteral) {
    const unbracketed = stripIpv6Brackets(syntax.hostname);
    const classified = classifyIpAddress(unbracketed);
    if (!classified.isPublic || classified.family === null) {
      throw new SecurityValidationError(
        'BLOCKED_TARGET',
        'Target URL points to a restricted or non-public network address.',
        403
      );
    }
    const record: DnsResolutionRecord = { address: unbracketed, family: classified.family };
    return {
      ...syntax,
      addresses: [record],
      pinnedAddress: record,
    };
  }

  let resolved: readonly DnsResolutionRecord[];
  try {
    resolved = await awaitWithAbortSignal(dnsResolver(syntax.hostname, signal), signal);
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw createAbortError();
    }
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Unable to resolve target media hostname.',
      502
    );
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  if (!resolved || resolved.length === 0) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Target media hostname did not resolve to any address.',
      502
    );
  }

  for (const record of resolved) {
    const classified = classifyIpAddress(record.address);
    if (!classified.isPublic) {
      throw new SecurityValidationError(
        'BLOCKED_TARGET',
        'Target URL points to a restricted or non-public network address.',
        403
      );
    }
  }

  return {
    ...syntax,
    addresses: resolved,
    pinnedAddress: resolved[0],
  };
}

/**
 * Full SSRF-hardened URL validation: syntax + scheme + port + hostname + DNS/IP verification.
 */
export async function validateSafeRemoteUrl(
  rawUrl: string,
  options: SafeUrlValidationOptions = {}
): Promise<ValidatedRemoteTarget> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }
  const syntax = validateUrlSyntax(rawUrl, options);
  return resolveAndValidateHost(syntax, options.dnsResolver, options.signal);
}

export type PinnedLookupOptions =
  | number
  | { all?: boolean; family?: number }
  | ((
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void);

export type PinnedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/**
 * Creates a Node.js `dns.lookup`-compatible function pinned strictly to a pre-validated IP address.
 * Supports numeric family constraints (4, 6, 0), `{ all: true }`, `{ all: false }`, and rejects family mismatches.
 */
export function createPinnedLookup(pinned: DnsResolutionRecord) {
  return (
    hostname: string,
    options: PinnedLookupOptions,
    callback?: PinnedLookupCallback
  ): void => {
    const cb = typeof options === 'function' ? options : callback;
    if (!cb) return;

    let all = false;
    let requestedFamily = 0;

    if (typeof options === 'number') {
      requestedFamily = options;
    } else if (options && typeof options === 'object') {
      all = Boolean(options.all);
      if (typeof options.family === 'number') {
        requestedFamily = options.family;
      }
    }

    if (requestedFamily !== 0 && requestedFamily !== pinned.family) {
      const err: NodeJS.ErrnoException & { hostname?: string } = new Error(
        `getaddrinfo ENOTFOUND ${hostname} (pinned IP family ${pinned.family} does not match requested family ${requestedFamily})`
      );
      err.code = 'ENOTFOUND';
      err.syscall = 'getaddrinfo';
      err.hostname = hostname;
      cb(err, all ? [] : '', 0);
      return;
    }

    if (all) {
      cb(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }

    cb(null, pinned.address, pinned.family);
  };
}

/**
 * Builds Node.js HTTP/HTTPS request options with socket-level DNS pinning (`lookup`),
 * disabled connection pooling (`agent: false`), and strict TLS SNI / certificate verification.
 */
export function buildPinnedRequestOptions(
  target: ValidatedRemoteTarget,
  init: RequestInit = {}
): https.RequestOptions {
  const sanitizedHeaders: Record<string, string> = {};
  if (init.headers) {
    const hdrs = new Headers(init.headers);
    hdrs.forEach((value, key) => {
      if (key.toLowerCase() !== 'host') {
        sanitizedHeaders[key] = value;
      }
    });
  }
  sanitizedHeaders['host'] = target.url.host;

  const baseOptions: http.RequestOptions = {
    protocol: target.url.protocol,
    hostname: stripIpv6Brackets(target.hostname),
    port: target.port,
    path: `${target.url.pathname}${target.url.search}`,
    method: init.method ?? 'HEAD',
    headers: sanitizedHeaders,
    lookup: createPinnedLookup(target.pinnedAddress) as unknown as http.RequestOptions['lookup'],
    agent: false,
    signal: init.signal ?? undefined,
  };

  if (target.url.protocol === 'https:') {
    const tlsOptions: https.RequestOptions = {
      ...baseOptions,
      rejectUnauthorized: true,
    };
    if (!target.isIpLiteral) {
      tlsOptions.servername = target.hostname;
    }
    return tlsOptions;
  }

  return baseOptions;
}

/**
 * Validates raw HTTP headers for ambiguous or malformed Content-Length values.
 */
function rawHeadersToWebHeaders(rawHeaders: readonly string[]): Headers {
  const headers = new Headers();
  const contentLengthValues: string[] = [];

  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1] ?? '';
    if (name.toLowerCase() === 'content-length') {
      contentLengthValues.push(value.trim());
    }
    headers.append(name, value);
  }

  if (contentLengthValues.length > 1) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Upstream returned multiple Content-Length headers.',
      502
    );
  }

  return headers;
}

/**
 * Parses and validates Content-Length strictly, rejecting malformed or comma-separated values.
 */
export function parseValidatedContentLength(headers: Headers): number | null {
  const raw = headers.get('content-length');
  if (raw === null) {
    return null;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Upstream returned a malformed or ambiguous Content-Length header.',
      502
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new SecurityValidationError(
      'UPSTREAM_ERROR',
      'Upstream Content-Length exceeds safe integer range.',
      502
    );
  }

  return parsed;
}

/**
 * Wraps a ReadableStream to enforce maximum byte limits, total/idle timeouts,
 * and external AbortSignal cancellation without buffering.
 */
export function createBoundedReadableStream(
  source: ReadableStream<Uint8Array>,
  options: BoundedStreamOptions
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let bytesRead = 0;
  let settled = false;
  let totalTimerId: ReturnType<typeof setTimeout> | undefined;
  let idleTimerId: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;

  const cleanup = () => {
    if (totalTimerId !== undefined) {
      clearTimeout(totalTimerId);
      totalTimerId = undefined;
    }
    if (idleTimerId !== undefined) {
      clearTimeout(idleTimerId);
      idleTimerId = undefined;
    }
    if (options.signal && abortListener) {
      options.signal.removeEventListener('abort', abortListener);
      abortListener = undefined;
    }
  };

  const resetIdleTimer = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (settled || options.idleTimeoutMs === undefined) return;
    if (idleTimerId !== undefined) {
      clearTimeout(idleTimerId);
    }
    idleTimerId = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      options.onAbort?.();
      void reader.cancel().catch(() => {});
      controller.error(
        new SecurityValidationError(
          'UPSTREAM_TIMEOUT',
          `Response stream stalled with no data for ${options.idleTimeoutMs}ms.`,
          504
        )
      );
    }, options.idleTimeoutMs);
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (options.signal) {
        abortListener = () => {
          if (settled) return;
          settled = true;
          cleanup();
          options.onAbort?.();
          void reader.cancel().catch(() => {});
          controller.error(createAbortError());
        };
        if (options.signal.aborted) {
          abortListener();
          return;
        }
        options.signal.addEventListener('abort', abortListener, { once: true });
      }

      if (options.timeoutMs !== undefined) {
        totalTimerId = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          options.onAbort?.();
          void reader.cancel().catch(() => {});
          controller.error(
            new SecurityValidationError(
              'UPSTREAM_TIMEOUT',
              `Response body read timed out after ${options.timeoutMs}ms.`,
              504
            )
          );
        }, options.timeoutMs);
      }

      resetIdleTimer(controller);
    },
    async pull(controller) {
      if (settled) return;
      try {
        const { done, value } = await reader.read();
        if (settled) return;

        if (done) {
          settled = true;
          cleanup();
          controller.close();
          return;
        }

        if (value) {
          if (value.byteLength > 0) {
            resetIdleTimer(controller);
          }
          bytesRead += value.byteLength;
          if (options.maxBytes !== undefined && bytesRead > options.maxBytes) {
            settled = true;
            cleanup();
            options.onAbort?.();
            void reader.cancel().catch(() => {});
            controller.error(
              new SecurityValidationError(
                'MEDIA_TOO_LARGE',
                `Streamed response body (${bytesRead} bytes) exceeded maximum limit of ${options.maxBytes} bytes.`,
                413,
                { bytesRead, maxBytes: options.maxBytes }
              )
            );
            return;
          }
          controller.enqueue(value);
        }
      } catch (err) {
        if (settled) return;
        settled = true;
        cleanup();
        options.onAbort?.();
        if (err instanceof SecurityValidationError) {
          controller.error(err);
        } else if (options.signal?.aborted) {
          controller.error(createAbortError());
        } else {
          controller.error(
            new SecurityValidationError(
              'UPSTREAM_ERROR',
              'Error while streaming response body from remote host.',
              502,
              { cause: err instanceof Error ? err.message : 'stream_error' }
            )
          );
        }
      }
    },
    async cancel(reason) {
      if (!settled) {
        settled = true;
        cleanup();
        options.onAbort?.();
        await reader.cancel(reason).catch(() => {});
      } else {
        cleanup();
      }
    },
  });
}

/**
 * Reads a Response body completely while enforcing byte and timeout limits.
 */
export async function readResponseBytesWithLimit(
  response: Response,
  options: BoundedStreamOptions
): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array(0);
  }

  const bounded = createBoundedReadableStream(response.body, options);
  const reader = bounded.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Default Node.js HTTP/HTTPS transport that pins the TCP socket strictly to `target.pinnedAddress`
 * and preserves TLS hostname verification for HTTPS targets.
 */
export function pinnedHttpFetch(
  _input: string,
  init: RequestInit,
  target: ValidatedRemoteTarget
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const reqOptions = buildPinnedRequestOptions(target, init);
    const transport = target.url.protocol === 'https:' ? https : http;

    let settled = false;
    let incomingRes: http.IncomingMessage | null = null;

    const detachAbortListener = () => {
      if (init.signal) {
        init.signal.removeEventListener('abort', onAbortSignal);
      }
    };

    const onAbortSignal = () => {
      const abortErr = createAbortError();
      incomingRes?.destroy(abortErr);
      req.destroy(abortErr);
    };

    const req = transport.request(reqOptions, (res) => {
      if (settled) {
        res.destroy();
        return;
      }

      incomingRes = res;

      let headers: Headers;
      try {
        headers = rawHeadersToWebHeaders(res.rawHeaders);
      } catch (err) {
        settled = true;
        detachAbortListener();
        res.destroy();
        req.destroy();
        reject(err);
        return;
      }

      const status = res.statusCode ?? 200;
      const statusText = res.statusMessage ?? '';
      const method = (init.method ?? 'HEAD').toUpperCase();
      const hasNoBodyStatus =
        method === 'HEAD' || status === 204 || status === 304 || (status >= 100 && status < 200);

      let bodyStream: ReadableStream<Uint8Array> | null = null;
      if (hasNoBodyStatus) {
        res.resume();
        detachAbortListener();
      } else {
        res.once('close', detachAbortListener);
        bodyStream = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
      }

      settled = true;
      resolve(new Response(bodyStream, { status, statusText, headers }));
    });

    req.on('error', (err) => {
      detachAbortListener();
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.on('close', () => {
      if (!incomingRes) {
        detachAbortListener();
      }
    });

    if (init.signal) {
      if (init.signal.aborted) {
        onAbortSignal();
        return;
      }
      init.signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    req.end();
  });
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Performs an SSRF-safe HTTP request with socket-level DNS pinning, manual redirect handling,
 * per-hop revalidation, Content-Length validation, and bounded response-body streaming.
 */
export async function safeFetchWithRedirectValidation(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 15000;
  const idleTimeoutMs = options.idleTimeoutMs;
  const executionBudgetMs = options.executionBudgetMs;
  const defaultBodyTimeout =
    idleTimeoutMs !== undefined
      ? executionBudgetMs !== undefined
        ? Math.min(DEFAULT_MAX_BODY_TIMEOUT_MS, executionBudgetMs)
        : DEFAULT_MAX_BODY_TIMEOUT_MS
      : timeoutMs;
  const bodyTimeoutMs = options.bodyTimeoutMs ?? defaultBodyTimeout;

  if (!Number.isFinite(bodyTimeoutMs) || bodyTimeoutMs <= 0) {
    throw new SecurityValidationError(
      'VALIDATION_ERROR',
      'Total body timeout must be a positive finite duration.',
      400
    );
  }

  if (executionBudgetMs !== undefined && bodyTimeoutMs > executionBudgetMs) {
    throw new SecurityValidationError(
      'VALIDATION_ERROR',
      'Total body duration deadline exceeds configured execution budget.',
      400
    );
  }

  const method = options.method ?? 'HEAD';
  const fetchImpl = options.fetchFn ?? pinnedHttpFetch;

  let currentUrl = rawUrl;
  const redirectChain: string[] = [];
  const visitedUrls = new Set<string>();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const target = await validateSafeRemoteUrl(currentUrl, options);

    if (visitedUrls.has(target.canonicalUrl)) {
      throw new SecurityValidationError(
        'UPSTREAM_ERROR',
        'Redirect loop detected while contacting remote media host.',
        502
      );
    }
    visitedUrls.add(target.canonicalUrl);
    redirectChain.push(target.canonicalUrl);

    const requestController = new AbortController();
    const onExternalAbort = () => {
      requestController.abort(createAbortError());
    };
    const detachExternalAbort = () => {
      options.signal?.removeEventListener('abort', onExternalAbort);
    };

    if (options.signal) {
      if (options.signal.aborted) {
        throw createAbortError();
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const headerTimeoutId = setTimeout(() => {
      const err = new Error('Header timeout');
      err.name = 'AbortError';
      requestController.abort(err);
    }, timeoutMs);

    let response: Response;
    try {
      response = await fetchImpl(
        target.canonicalUrl,
        {
          method,
          headers: options.headers,
          redirect: 'manual',
          signal: requestController.signal,
        },
        target
      );
    } catch (err) {
      detachExternalAbort();
      if (err instanceof SecurityValidationError) {
        throw err;
      }
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      if (
        requestController.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw new SecurityValidationError(
          'UPSTREAM_TIMEOUT',
          `Remote server timed out after ${timeoutMs}ms.`,
          504
        );
      }
      throw new SecurityValidationError(
        'UPSTREAM_ERROR',
        'Failed to connect to remote media host.',
        502,
        { cause: err instanceof Error ? err.message : 'fetch_error' }
      );
    } finally {
      clearTimeout(headerTimeoutId);
    }

    if (isRedirectStatus(response.status)) {
      detachExternalAbort();
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      requestController.abort();

      if (!location) {
        throw new SecurityValidationError(
          'UPSTREAM_ERROR',
          `Upstream returned redirect status ${response.status} without a Location header.`,
          502
        );
      }

      if (hop === maxRedirects) {
        throw new SecurityValidationError(
          'UPSTREAM_ERROR',
          `Maximum redirect limit (${maxRedirects}) exceeded.`,
          502
        );
      }

      try {
        currentUrl = new URL(location, target.url).href;
      } catch {
        throw new SecurityValidationError(
          'INVALID_URL',
          'Upstream returned an invalid redirect Location URL.',
          502
        );
      }
      continue;
    }

    // Strictly validate Content-Length whenever present (rejects malformed/comma-separated values)
    let declaredLength: number | null;
    try {
      declaredLength = parseValidatedContentLength(response.headers);
    } catch (err) {
      detachExternalAbort();
      await response.body?.cancel().catch(() => {});
      requestController.abort();
      throw err;
    }

    if (
      options.maxContentLengthBytes !== undefined &&
      declaredLength !== null &&
      declaredLength > options.maxContentLengthBytes
    ) {
      detachExternalAbort();
      await response.body?.cancel().catch(() => {});
      requestController.abort();
      throw new SecurityValidationError(
        'MEDIA_TOO_LARGE',
        `Remote media size (${declaredLength} bytes) exceeds maximum limit of ${options.maxContentLengthBytes} bytes.`,
        413,
        { contentLength: declaredLength, maxBytes: options.maxContentLengthBytes }
      );
    }

    detachExternalAbort();

    let finalResponse = response;
    if (
      method !== 'HEAD' &&
      response.body !== null &&
      (options.maxContentLengthBytes !== undefined ||
        bodyTimeoutMs !== undefined ||
        idleTimeoutMs !== undefined ||
        options.signal !== undefined)
    ) {
      const boundedStream = createBoundedReadableStream(response.body, {
        maxBytes: options.maxContentLengthBytes,
        timeoutMs: bodyTimeoutMs,
        idleTimeoutMs,
        signal: options.signal,
        onAbort: () => requestController.abort(),
      });
      finalResponse = new Response(boundedStream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    return {
      response: finalResponse,
      finalTarget: target,
      redirectChain,
    };
  }

  throw new SecurityValidationError('UPSTREAM_ERROR', 'Too many redirects.', 502);
}
