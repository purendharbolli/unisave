import {
  ApiErrorResponseSchema,
  DownloadTicketRequestSchema,
  DownloadTicketResponseSchema,
  InspectResponseSchema,
  type ApiErrorCode,
  type DownloadTicketResponse,
  type InspectResponse,
} from './server/contracts';
import { validateClientUrlInput } from './platformDetector';
import type {
  DirectMediaPreview,
  MediaFormatExtension,
  UrlValidationResult,
} from './types';

export const DEFAULT_INSPECT_TIMEOUT_MS = 35_000;
export const DEFAULT_TICKET_TIMEOUT_MS = 15_000;
export const TICKET_EXPIRY_SAFETY_MARGIN_MS = 5_000;
export const DOWNLOAD_COOLDOWN_MS = 2_000;

export type FetchLike = typeof fetch;

export interface InspectClientOptions {
  fetchFn?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface TicketClientOptions {
  fetchFn?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
  monotonicNowFn?: () => number;
}

export type TicketRequestResult =
  | {
      ok: true;
      ticket: DownloadTicketResponse;
      issuedMonotonicMs: number;
    }
  | {
      ok: false;
      code: ApiErrorCode;
      message: string;
      retryAfterSeconds?: number;
    };

export type TicketLaunchResult =
  | {
      ok: true;
      downloadUrl: string;
    }
  | {
      ok: false;
      reason: 'EXPIRED' | 'CONSUMED' | 'INVALID_TARGET' | 'TRIGGER_FAILED';
      message: string;
    };

export interface TicketValidityClock {
  issuedMonotonicMs: number;
  expiresInSeconds: number;
}

export type DownloadTriggerFn = (downloadUrl: string, filename?: string) => boolean;

export function getMonotonicNowMs(nowFn?: () => number): number {
  if (nowFn) {
    return nowFn();
  }
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Sanitizes an untrusted server or URL filename before assigning `anchor.download`.
 * Enforces the verified media format extension when provided.
 */
export function sanitizeDownloadFilename(
  rawName: string | undefined,
  expectedExtension?: MediaFormatExtension
): string {
  const safeExt = expectedExtension?.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const leaf = (rawName ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = leaf
    .replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069"';<>:|?*]/g, '_')
    .trim()
    .replace(/^\.+|\.+$/g, '');

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return safeExt ? `unisave-media.${safeExt}` : 'unisave-media';
  }

  if (safeExt) {
    const expectedSuffix = `.${safeExt}`;
    const stemRaw = cleaned.toLowerCase().endsWith(expectedSuffix)
      ? cleaned.slice(0, -expectedSuffix.length)
      : cleaned.replace(/\.[a-z0-9]{1,8}$/i, '');
    const safeStem =
      stemRaw
        .replace(/^\.+|\.+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120) || 'unisave-media';
    return `${safeStem}${expectedSuffix}`;
  }

  return cleaned.slice(0, 128);
}

export function formatMediaBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Size not reported';
  }
  if (bytes === 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatMediaDuration(seconds?: number): string | null {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const rounded = Math.floor(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

export function formatLastModified(raw?: string): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) {
    return trimmed;
  }
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function parseRetryAfterSeconds(headers?: Headers | null): number | undefined {
  if (!headers) {
    return undefined;
  }
  const raw = headers.get('Retry-After');
  if (!raw) {
    return undefined;
  }
  const numeric = Number(raw.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.ceil(numeric);
  }
  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate)) {
    const deltaSeconds = Math.ceil((parsedDate - Date.now()) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : undefined;
  }
  return undefined;
}

function inferErrorCodeFromStatus(status: number): ApiErrorCode {
  if (status === 400) return 'VALIDATION_ERROR';
  if (status === 403) return 'BLOCKED_TARGET';
  if (status === 404) return 'NOT_FOUND';
  if (status === 413) return 'MEDIA_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 502) return 'UPSTREAM_ERROR';
  if (status === 503) return 'SERVICE_UNAVAILABLE';
  if (status === 504) return 'UPSTREAM_TIMEOUT';
  return 'INTERNAL_ERROR';
}

export function mapApiErrorToMessage(
  status: number,
  code?: ApiErrorCode,
  serverMessage?: string,
  retryAfterSeconds?: number
): string {
  const effectiveCode = code ?? inferErrorCodeFromStatus(status);
  const cleanServerMessage = serverMessage?.trim();

  switch (effectiveCode) {
    case 'RATE_LIMITED':
      return retryAfterSeconds
        ? `Too many requests right now. Please wait about ${retryAfterSeconds} seconds and try again.`
        : 'Too many requests right now. Please wait a moment and try again.';
    case 'SERVICE_UNAVAILABLE':
      return 'The media service is temporarily unavailable. Please try again in a moment.';
    case 'UPSTREAM_TIMEOUT':
      return 'The remote media server took too long to respond. Please try again.';
    case 'MEDIA_TOO_LARGE':
      return cleanServerMessage || 'This media file exceeds the provisional 100 MB download limit.';
    case 'DURATION_EXCEEDED':
      return cleanServerMessage || 'This media exceeds the provisional 30-minute limit.';
    case 'UNSUPPORTED_MEDIA_TYPE':
      return (
        cleanServerMessage ||
        'This file is not a supported direct audio or video format.'
      );
    case 'PLATFORM_RESTRICTED':
      return (
        cleanServerMessage ||
        'Public downloads from this platform are restricted and not supported.'
      );
    case 'BLOCKED_TARGET':
    case 'UNSUPPORTED_PROTOCOL':
    case 'INVALID_URL':
    case 'VALIDATION_ERROR':
      return cleanServerMessage || 'Please enter a valid public http:// or https:// media URL.';
    case 'NOT_FOUND':
      return cleanServerMessage || 'The requested media resource or ticket could not be found.';
    case 'UPSTREAM_ERROR':
      return cleanServerMessage || 'Could not retrieve metadata from the upstream media host.';
    case 'INTERNAL_ERROR':
    default:
      return 'An unexpected error occurred while processing your request. Please try again.';
  }
}

interface CombinedAbortHandle {
  signal: AbortSignal;
  didTimeout: () => boolean;
  wasExternallyAborted: () => boolean;
  cleanup: () => void;
}

function createCombinedAbortSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): CombinedAbortHandle {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    const timeoutErr = new Error('Request timed out');
    timeoutErr.name = 'TimeoutError';
    controller.abort(timeoutErr);
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut && !externalSignal?.aborted,
    wasExternallyAborted: () => Boolean(externalSignal?.aborted),
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function createAbortError(message = 'Request aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

async function safeReadJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function mapInspectSuccessToResult(data: InspectResponse): UrlValidationResult {
  if (data.integrationStatus === 'RESTRICTED') {
    return {
      status: 'restricted',
      platformId: data.platformId,
      platformName: data.platformName,
      message:
        data.notice ??
        `${data.platformName} links are recognized, but public media downloads are not supported.`,
    };
  }

  if (
    data.integrationStatus === 'UNSUPPORTED' ||
    data.integrationStatus === 'TEMPORARILY_UNAVAILABLE'
  ) {
    return {
      status: 'unsupported',
      platformName: data.platformName,
      message:
        data.notice ??
        `${data.platformName} cannot be processed at this time.`,
    };
  }

  const media = data.media;
  const directFormats = media
    ? media.formats.filter((format) => !format.requiresProcessing)
    : [];

  if (!media || directFormats.length === 0) {
    return {
      status: 'unsupported',
      platformName: data.platformName,
      message:
        data.notice ??
        'No directly downloadable audio or video stream was found at this URL.',
    };
  }

  const preview: DirectMediaPreview = {
    requestId: data.requestId,
    canonicalUrl: data.canonicalUrl,
    platformId: data.platformId,
    platformName: data.platformName,
    title: media.title,
    filename: media.filename,
    author: media.author,
    durationSeconds: media.durationSeconds,
    contentType: media.contentType,
    contentLengthBytes: media.contentLengthBytes,
    isDirectStream: media.isDirectStream,
    acceptsRanges: media.acceptsRanges,
    lastModified: media.lastModified,
    formats: directFormats.map((format) => ({
      id: format.id,
      label: format.label,
      quality: format.quality,
      extension: format.extension,
      type: format.type,
      mimeType: format.mimeType,
      sizeBytes: format.sizeBytes,
      bitrateOrResolution: format.bitrateOrResolution,
      requiresProcessing: format.requiresProcessing,
    })),
  };

  return { status: 'valid', preview };
}

/**
 * Inspects a media URL via `POST /api/inspect` after running basic client-side syntax validation.
 * Throws `AbortError` only if cancelled via caller `options.signal`.
 */
export async function inspectMediaUrl(
  rawInput: string,
  options: InspectClientOptions = {}
): Promise<UrlValidationResult> {
  const clientCheck = validateClientUrlInput(rawInput);
  if (!clientCheck.ok) {
    return {
      status: 'error',
      code: 'INVALID_URL',
      message: clientCheck.message,
    };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_INSPECT_TIMEOUT_MS;
  const abortHandle = createCombinedAbortSignal(timeoutMs, options.signal);

  try {
    const response = await fetchImpl('/api/inspect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url: clientCheck.url }),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: abortHandle.signal,
    });

    const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
    const json = await safeReadJson(response);

    if (!response.ok) {
      const parsedError = ApiErrorResponseSchema.safeParse(json);
      if (parsedError.success) {
        const { code, message } = parsedError.data.error;
        return {
          status: 'error',
          code,
          message: mapApiErrorToMessage(
            response.status,
            code,
            message,
            retryAfterSeconds
          ),
        };
      }

      const fallbackCode = inferErrorCodeFromStatus(response.status);
      return {
        status: 'error',
        code: fallbackCode,
        message: mapApiErrorToMessage(
          response.status,
          fallbackCode,
          undefined,
          retryAfterSeconds
        ),
      };
    }

    const parsedInspect = InspectResponseSchema.safeParse(json);
    if (!parsedInspect.success) {
      return {
        status: 'error',
        code: 'INTERNAL_ERROR',
        message: 'Received an unexpected response from the media inspection service.',
      };
    }

    return mapInspectSuccessToResult(parsedInspect.data);
  } catch (error) {
    if (abortHandle.wasExternallyAborted()) {
      throw createAbortError('Inspection cancelled');
    }
    if (abortHandle.didTimeout() || isAbortLikeError(error)) {
      return {
        status: 'error',
        code: 'UPSTREAM_TIMEOUT',
        message:
          'Media inspection timed out while contacting the server. Please try again.',
      };
    }
    return {
      status: 'error',
      code: 'UPSTREAM_ERROR',
      message:
        'Unable to reach the media inspection service. Check your connection and try again.',
    };
  } finally {
    abortHandle.cleanup();
  }
}

/**
 * Requests a short-lived (120s), one-time download ticket from `POST /api/download/ticket`.
 * Records monotonic client time at receipt so device wall-clock skew cannot reject valid tickets.
 */
export async function requestDownloadTicket(
  url: string,
  formatId: string,
  options: TicketClientOptions = {}
): Promise<TicketRequestResult> {
  const payloadCheck = DownloadTicketRequestSchema.safeParse({ url, formatId });
  if (!payloadCheck.success) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message:
        payloadCheck.error.issues[0]?.message ?? 'Invalid download ticket parameters.',
    };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TICKET_TIMEOUT_MS;
  const abortHandle = createCombinedAbortSignal(timeoutMs, options.signal);
  // Record monotonic timestamp before dispatching so network RTT counts against TTL
  const issuedMonotonicMs = getMonotonicNowMs(options.monotonicNowFn);

  try {
    const response = await fetchImpl('/api/download/ticket', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payloadCheck.data),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: abortHandle.signal,
    });

    const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
    const json = await safeReadJson(response);

    if (!response.ok) {
      const parsedError = ApiErrorResponseSchema.safeParse(json);
      if (parsedError.success) {
        const { code, message } = parsedError.data.error;
        return {
          ok: false,
          code,
          message: mapApiErrorToMessage(
            response.status,
            code,
            message,
            retryAfterSeconds
          ),
          retryAfterSeconds,
        };
      }

      const fallbackCode = inferErrorCodeFromStatus(response.status);
      return {
        ok: false,
        code: fallbackCode,
        message: mapApiErrorToMessage(
          response.status,
          fallbackCode,
          undefined,
          retryAfterSeconds
        ),
        retryAfterSeconds,
      };
    }

    const parsedTicket = DownloadTicketResponseSchema.safeParse(json);
    if (!parsedTicket.success) {
      return {
        ok: false,
        code: 'INTERNAL_ERROR',
        message: 'Received an invalid download ticket response from the server.',
      };
    }

    if (!isSafeDownloadEndpointUrl(parsedTicket.data.downloadUrl)) {
      return {
        ok: false,
        code: 'INTERNAL_ERROR',
        message: 'Download ticket contained an invalid download destination.',
      };
    }

    return {
      ok: true,
      ticket: parsedTicket.data,
      issuedMonotonicMs,
    };
  } catch (error) {
    if (abortHandle.wasExternallyAborted()) {
      throw createAbortError('Download ticket request cancelled');
    }
    if (abortHandle.didTimeout() || isAbortLikeError(error)) {
      return {
        ok: false,
        code: 'UPSTREAM_TIMEOUT',
        message: 'Timed out while preparing your download ticket. Please try again.',
      };
    }
    return {
      ok: false,
      code: 'UPSTREAM_ERROR',
      message: 'Unable to reach the download ticket service. Please try again.',
    };
  } finally {
    abortHandle.cleanup();
  }
}

export function isSafeDownloadEndpointUrl(downloadUrl: string): boolean {
  if (!downloadUrl.startsWith('/api/download?')) {
    return false;
  }
  try {
    const parsed = new URL(downloadUrl, 'https://unisave.local');
    return (
      parsed.origin === 'https://unisave.local' &&
      parsed.pathname === '/api/download' &&
      parsed.searchParams.has('token')
    );
  } catch {
    return false;
  }
}

/**
 * Evaluates client-side ticket validity from monotonic elapsed time since receipt
 * and server-provided `expiresInSeconds`, applying a conservative safety margin.
 */
export function isTicketExpired(
  clock: TicketValidityClock,
  options: {
    nowMonotonicMs?: number;
    safetyMarginMs?: number;
  } = {}
): boolean {
  if (
    !Number.isFinite(clock.issuedMonotonicMs) ||
    !Number.isFinite(clock.expiresInSeconds) ||
    clock.expiresInSeconds <= 0
  ) {
    return true;
  }

  const ttlMs = clock.expiresInSeconds * 1000;
  const defaultMarginMs = Math.min(TICKET_EXPIRY_SAFETY_MARGIN_MS, Math.floor(ttlMs * 0.25));
  const marginMs = Math.max(0, options.safetyMarginMs ?? defaultMarginMs);
  const usableDurationMs = Math.max(0, ttlMs - marginMs);

  const currentMonotonicMs = options.nowMonotonicMs ?? getMonotonicNowMs();
  const elapsedMs = Math.max(0, currentMonotonicMs - clock.issuedMonotonicMs);

  return elapsedMs >= usableDurationMs;
}

/**
 * Initiates a native browser file download via an anchor element pointing at `/api/download?token=...`.
 * Never uses `fetch().blob()` so large streams bypass browser JS memory buffering.
 */
export function triggerBrowserDownload(
  downloadUrl: string,
  filename?: string,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  expectedExtension?: MediaFormatExtension
): boolean {
  if (!isSafeDownloadEndpointUrl(downloadUrl) || !doc) {
    return false;
  }

  const anchor = doc.createElement('a');
  anchor.href = downloadUrl;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  if ((filename && filename.trim()) || expectedExtension) {
    anchor.download = sanitizeDownloadFilename(filename, expectedExtension);
  }

  const mountTarget = doc.body ?? doc.documentElement;
  if (!mountTarget) {
    return false;
  }

  mountTarget.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
  return true;
}

/**
 * Verifies a pre-issued one-time ticket using monotonic elapsed age before launching native download.
 */
export function initiateDownloadWithTicket(
  ticket: DownloadTicketResponse,
  options: {
    issuedMonotonicMs: number;
    nowMonotonicMs?: number;
    safetyMarginMs?: number;
    consumed?: boolean;
    filename?: string;
    expectedExtension?: MediaFormatExtension;
    triggerFn?: DownloadTriggerFn;
  }
): TicketLaunchResult {
  if (!isSafeDownloadEndpointUrl(ticket.downloadUrl)) {
    return {
      ok: false,
      reason: 'INVALID_TARGET',
      message: 'The download link format was rejected. Please request a fresh download ticket.',
    };
  }

  if (options.consumed) {
    return {
      ok: false,
      reason: 'CONSUMED',
      message:
        'This one-time download ticket has already been used. Click Retry Download to generate a fresh ticket.',
    };
  }

  if (
    isTicketExpired(
      {
        issuedMonotonicMs: options.issuedMonotonicMs,
        expiresInSeconds: ticket.expiresInSeconds,
      },
      {
        nowMonotonicMs: options.nowMonotonicMs,
        safetyMarginMs: options.safetyMarginMs,
      }
    )
  ) {
    return {
      ok: false,
      reason: 'EXPIRED',
      message: `Your one-time download ticket expired (${ticket.expiresInSeconds}s limit). Request a fresh ticket to try again.`,
    };
  }

  const safeFilename = sanitizeDownloadFilename(
    options.filename,
    options.expectedExtension
  );
  const trigger =
    options.triggerFn ??
    ((url, file) =>
      triggerBrowserDownload(url, file, undefined, options.expectedExtension));
  const triggered = trigger(ticket.downloadUrl, safeFilename);
  if (!triggered) {
    return {
      ok: false,
      reason: 'TRIGGER_FAILED',
      message:
        'Unable to hand off the download to your browser automatically. Please retry to issue a new ticket.',
    };
  }

  return {
    ok: true,
    downloadUrl: ticket.downloadUrl,
  };
}

/**
 * Guards UI submission flows against duplicate concurrent clicks and stale out-of-order responses.
 */
export class InspectSubmissionGuard {
  private inFlight = false;
  private activeAbortController: AbortController | null = null;
  private sequence = 0;

  isInFlight(): boolean {
    return this.inFlight;
  }

  async submit(
    rawInput: string,
    options: Omit<InspectClientOptions, 'signal'> = {}
  ): Promise<{ ignored: true } | { ignored: false; result: UrlValidationResult }> {
    if (this.inFlight) {
      return { ignored: true };
    }

    this.inFlight = true;
    const currentSeq = ++this.sequence;
    const controller = new AbortController();
    this.activeAbortController = controller;

    try {
      const result = await inspectMediaUrl(rawInput, {
        ...options,
        signal: controller.signal,
      });

      if (currentSeq !== this.sequence || controller.signal.aborted) {
        return { ignored: true };
      }

      return { ignored: false, result };
    } catch (error) {
      if (controller.signal.aborted || isAbortLikeError(error)) {
        return { ignored: true };
      }
      return {
        ignored: false,
        result: {
          status: 'error',
          code: 'UPSTREAM_ERROR',
          message: 'Unexpected error while inspecting the media link.',
        },
      };
    } finally {
      if (currentSeq === this.sequence) {
        this.inFlight = false;
        this.activeAbortController = null;
      }
    }
  }

  cancel(): void {
    this.sequence += 1;
    this.inFlight = false;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
  }
}
