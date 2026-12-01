import 'server-only';
import crypto from 'node:crypto';
import type { ServerConfig } from './env';

export type RateLimitNamespace = 'inspect' | 'download';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
}

export interface RateLimiter {
  check(key: string): Promise<RateLimitResult>;
}

export interface StreamLease {
  readonly leaseId: string;
  readonly expiresAtMs: number;
  release(): Promise<void>;
}

export interface StreamLeaseResult {
  allowed: boolean;
  lease?: StreamLease;
  activeCount: number;
  maxConcurrent: number;
  retryAfterMs?: number;
}

export interface StreamLeaseLimiter {
  acquire(clientKey: string): Promise<StreamLeaseResult>;
}

export class RateLimitBackendError extends Error {
  constructor(message = 'Distributed rate-limit backend is unavailable.') {
    super(message);
    this.name = 'RateLimitBackendError';
  }
}

export type UpstashFetchFn = (input: string, init: RequestInit) => Promise<Response>;

const UPSTASH_SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window

redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)

if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = tonumber(oldest[2]) or now
  return { 0, limit, 0, oldestScore + window }
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldestScore = tonumber(oldest[2]) or now
local remaining = limit - (count + 1)
if remaining < 0 then remaining = 0 end
return { 1, limit, remaining, oldestScore + window }
`;

const UPSTASH_LEASE_ACQUIRE_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local maxConcurrent = tonumber(ARGV[3])
local leaseId = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
local active = redis.call('ZCARD', key)

if active >= maxConcurrent then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestExpiry = tonumber(oldest[2]) or (now + ttlMs)
  return { 0, active, maxConcurrent, oldestExpiry }
end

local expiresAt = now + ttlMs
redis.call('ZADD', key, expiresAt, leaseId)
redis.call('PEXPIRE', key, ttlMs + 5000)
return { 1, active + 1, maxConcurrent, expiresAt }
`;

const UPSTASH_LEASE_RELEASE_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local leaseId = ARGV[2]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
local removed = redis.call('ZREM', key, leaseId)
local remaining = redis.call('ZCARD', key)
if remaining == 0 then
  redis.call('DEL', key)
end
return removed
`;

export function hashRateLimitKey(rawKey: string): string {
  const safeKey = rawKey.trim();
  if (!safeKey) {
    throw new RateLimitBackendError('Rate-limit key cannot be empty.');
  }
  return crypto.createHash('sha256').update(safeKey).digest('hex').slice(0, 32);
}

function buildNamespacedRedisKey(prefix: string, clientKey: string): string {
  return `${prefix}:${hashRateLimitKey(clientKey)}`;
}

export async function executeUpstashCommand(options: {
  restUrl: string;
  restToken: string;
  command: readonly (string | number)[];
  timeoutMs: number;
  fetchFn?: UpstashFetchFn;
}): Promise<unknown> {
  const fetchImpl = options.fetchFn ?? fetch;
  const endpoint = options.restUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    const err = new Error('Upstash request timed out');
    err.name = 'AbortError';
    controller.abort(err);
  }, options.timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.restToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(options.command),
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    // Never propagate raw fetch errors that could include endpoint URL or credential context
    throw new RateLimitBackendError('Distributed rate-limit backend request failed or timed out.');
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new RateLimitBackendError('Distributed rate-limit backend returned an error response.');
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new RateLimitBackendError('Distributed rate-limit backend returned invalid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || 'error' in parsed) {
    throw new RateLimitBackendError('Distributed rate-limit backend command execution failed.');
  }

  if (!('result' in parsed)) {
    throw new RateLimitBackendError('Distributed rate-limit backend response missing result.');
  }

  return (parsed as { result: unknown }).result;
}

function parseNumericTuple(result: unknown, expectedLength: number): number[] {
  if (!Array.isArray(result) || result.length !== expectedLength) {
    throw new RateLimitBackendError('Unexpected response shape from distributed rate-limit backend.');
  }
  const nums: number[] = [];
  for (const item of result) {
    const num = typeof item === 'number' ? item : Number(item);
    if (!Number.isFinite(num)) {
      throw new RateLimitBackendError('Non-numeric value from distributed rate-limit backend.');
    }
    nums.push(num);
  }
  return nums;
}

interface BucketEntry {
  timestamps: number[];
  lastSeen: number;
}

/**
 * Bounded in-memory sliding-window rate limiter for local development and unit tests only.
 * Uses JavaScript Map insertion order as an O(1) LRU structure with lazy expiry pruning.
 */
export class InMemorySlidingWindowRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(options: { maxRequests?: number; windowMs?: number; maxKeys?: number } = {}) {
    this.maxRequests = Math.max(1, options.maxRequests ?? 20);
    this.windowMs = Math.max(100, options.windowMs ?? 60_000);
    this.maxKeys = Math.max(1, options.maxKeys ?? 5_000);
  }

  get size(): number {
    return this.buckets.size;
  }

  private pruneAndEvict(cutoff: number): void {
    const iter = this.buckets.entries();
    let step = iter.next();
    while (!step.done) {
      const [oldestKey, entry] = step.value;
      if (entry.lastSeen <= cutoff) {
        this.buckets.delete(oldestKey);
        step = iter.next();
      } else {
        break;
      }
    }

    if (this.buckets.size >= this.maxKeys) {
      const lruKey = this.buckets.keys().next().value;
      if (lruKey !== undefined) {
        this.buckets.delete(lruKey);
      }
    }
  }

  async check(key: string): Promise<RateLimitResult> {
    const now = Date.now();
    const cutoff = now - this.windowMs;

    const existing = this.buckets.get(key);
    const activeTimestamps = existing
      ? existing.timestamps.filter((ts) => ts > cutoff)
      : [];

    if (activeTimestamps.length >= this.maxRequests) {
      const oldest = activeTimestamps[0] ?? now;
      this.buckets.delete(key);
      this.buckets.set(key, { timestamps: activeTimestamps, lastSeen: now });
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs: oldest + this.windowMs,
      };
    }

    activeTimestamps.push(now);

    if (existing) {
      this.buckets.delete(key);
    } else if (this.buckets.size >= this.maxKeys) {
      this.pruneAndEvict(cutoff);
    }

    this.buckets.set(key, { timestamps: activeTimestamps, lastSeen: now });

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - activeTimestamps.length),
      resetAtMs: (activeTimestamps[0] ?? now) + this.windowMs,
    };
  }
}

export interface UpstashRedisRateLimiterOptions {
  restUrl: string;
  restToken: string;
  namespace: RateLimitNamespace;
  maxRequests: number;
  windowMs: number;
  timeoutMs?: number;
  fetchFn?: UpstashFetchFn;
  nowFn?: () => number;
  uuidFn?: () => string;
}

/**
 * Distributed atomic sliding-window rate limiter backed by Upstash Redis REST (`EVAL`).
 * Fails closed (`RateLimitBackendError`) on network, timeout, HTTP, or protocol errors.
 */
export class UpstashRedisRateLimiter implements RateLimiter {
  private readonly restUrl: string;
  private readonly restToken: string;
  private readonly keyPrefix: string;
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly timeoutMs: number;
  private readonly fetchFn?: UpstashFetchFn;
  private readonly nowFn: () => number;
  private readonly uuidFn: () => string;

  constructor(options: UpstashRedisRateLimiterOptions) {
    if (!options.restUrl || !options.restToken) {
      throw new RateLimitBackendError('Upstash Redis credentials are required.');
    }
    this.restUrl = options.restUrl;
    this.restToken = options.restToken;
    this.keyPrefix = `unisave:rl:${options.namespace}`;
    this.maxRequests = Math.max(1, options.maxRequests);
    this.windowMs = Math.max(100, options.windowMs);
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 3_000);
    this.fetchFn = options.fetchFn;
    this.nowFn = options.nowFn ?? Date.now;
    this.uuidFn = options.uuidFn ?? (() => crypto.randomUUID());
  }

  async check(key: string): Promise<RateLimitResult> {
    const redisKey = buildNamespacedRedisKey(this.keyPrefix, key);
    const now = this.nowFn();
    const member = `${now}:${this.uuidFn()}`;

    const rawResult = await executeUpstashCommand({
      restUrl: this.restUrl,
      restToken: this.restToken,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      command: [
        'EVAL',
        UPSTASH_SLIDING_WINDOW_LUA,
        '1',
        redisKey,
        String(now),
        String(this.windowMs),
        String(this.maxRequests),
        member,
      ],
    });

    const [allowedNum, limit, remaining, resetAtMs] = parseNumericTuple(rawResult, 4);
    return {
      allowed: allowedNum === 1,
      limit: Math.max(1, Math.trunc(limit)),
      remaining: Math.max(0, Math.trunc(remaining)),
      resetAtMs: Math.trunc(resetAtMs),
    };
  }
}

function createIdempotentLease(options: {
  leaseId: string;
  expiresAtMs: number;
  onRelease: () => Promise<void>;
}): StreamLease {
  let releasePromise: Promise<void> | null = null;
  return {
    leaseId: options.leaseId,
    expiresAtMs: options.expiresAtMs,
    release(): Promise<void> {
      if (!releasePromise) {
        releasePromise = options.onRelease();
      }
      return releasePromise;
    },
  };
}

/**
 * In-memory expiring stream concurrency lease tracker (used for per-instance caps and local dev/tests).
 */
export class InMemoryStreamLeaseLimiter implements StreamLeaseLimiter {
  private readonly leasesByKey = new Map<string, Map<string, number>>();
  private readonly maxConcurrent: number;
  private readonly leaseTtlMs: number;
  private readonly maxKeys: number;
  private readonly nowFn: () => number;
  private readonly uuidFn: () => string;

  constructor(options: {
    maxConcurrent: number;
    leaseTtlMs: number;
    maxKeys?: number;
    nowFn?: () => number;
    uuidFn?: () => string;
  }) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent);
    this.leaseTtlMs = Math.max(50, options.leaseTtlMs);
    this.maxKeys = Math.max(1, options.maxKeys ?? 5_000);
    this.nowFn = options.nowFn ?? Date.now;
    this.uuidFn = options.uuidFn ?? (() => crypto.randomUUID());
  }

  get keyCount(): number {
    return this.leasesByKey.size;
  }

  private pruneExpired(clientKey: string, now: number): Map<string, number> | undefined {
    const map = this.leasesByKey.get(clientKey);
    if (!map) return undefined;
    map.forEach((expiresAt, id) => {
      if (expiresAt <= now) {
        map.delete(id);
      }
    });
    if (map.size === 0) {
      this.leasesByKey.delete(clientKey);
      return undefined;
    }
    return map;
  }

  private pruneExpiredAndBoundKeys(now: number): void {
    this.leasesByKey.forEach((_, key) => {
      this.pruneExpired(key, now);
    });
    while (this.leasesByKey.size >= this.maxKeys) {
      const oldestKey = this.leasesByKey.keys().next().value;
      if (oldestKey === undefined) break;
      this.leasesByKey.delete(oldestKey);
    }
  }

  getActiveCount(clientKey: string): number {
    const pruned = this.pruneExpired(clientKey, this.nowFn());
    return pruned ? pruned.size : 0;
  }

  async acquire(clientKey: string): Promise<StreamLeaseResult> {
    const now = this.nowFn();
    let map = this.pruneExpired(clientKey, now);

    if (map && map.size >= this.maxConcurrent) {
      let earliestExpiry = now + this.leaseTtlMs;
      map.forEach((exp) => {
        if (exp < earliestExpiry) earliestExpiry = exp;
      });
      this.leasesByKey.delete(clientKey);
      this.leasesByKey.set(clientKey, map);
      return {
        allowed: false,
        activeCount: map.size,
        maxConcurrent: this.maxConcurrent,
        retryAfterMs: Math.max(1, earliestExpiry - now),
      };
    }

    if (!map) {
      if (this.leasesByKey.size >= this.maxKeys) {
        this.pruneExpiredAndBoundKeys(now);
      }
      map = new Map<string, number>();
      this.leasesByKey.set(clientKey, map);
    } else {
      this.leasesByKey.delete(clientKey);
      this.leasesByKey.set(clientKey, map);
    }

    const leaseId = this.uuidFn();
    const expiresAtMs = now + this.leaseTtlMs;
    map.set(leaseId, expiresAtMs);

    return {
      allowed: true,
      activeCount: map.size,
      maxConcurrent: this.maxConcurrent,
      lease: createIdempotentLease({
        leaseId,
        expiresAtMs,
        onRelease: async () => {
          const currentMap = this.leasesByKey.get(clientKey);
          if (!currentMap) return;
          currentMap.delete(leaseId);
          if (currentMap.size === 0) {
            this.leasesByKey.delete(clientKey);
          }
        },
      }),
    };
  }
}

export interface UpstashRedisStreamLeaseLimiterOptions {
  restUrl: string;
  restToken: string;
  maxConcurrent: number;
  leaseTtlMs: number;
  timeoutMs?: number;
  fetchFn?: UpstashFetchFn;
  nowFn?: () => number;
  uuidFn?: () => string;
}

/**
 * Distributed atomic expiring stream lease limiter backed by Redis ZSET + Lua scripts.
 * Each lease holds its own unique `leaseId` and expiry timestamp so crashed requests self-recover
 * and concurrent/duplicate `release()` calls never decrement another active request's slot.
 */
export class UpstashRedisStreamLeaseLimiter implements StreamLeaseLimiter {
  private readonly restUrl: string;
  private readonly restToken: string;
  private readonly maxConcurrent: number;
  private readonly leaseTtlMs: number;
  private readonly timeoutMs: number;
  private readonly fetchFn?: UpstashFetchFn;
  private readonly nowFn: () => number;
  private readonly uuidFn: () => string;

  constructor(options: UpstashRedisStreamLeaseLimiterOptions) {
    if (!options.restUrl || !options.restToken) {
      throw new RateLimitBackendError('Upstash Redis credentials are required for distributed stream leases.');
    }
    this.restUrl = options.restUrl;
    this.restToken = options.restToken;
    this.maxConcurrent = Math.max(1, options.maxConcurrent);
    this.leaseTtlMs = Math.max(50, options.leaseTtlMs);
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 3_000);
    this.fetchFn = options.fetchFn;
    this.nowFn = options.nowFn ?? Date.now;
    this.uuidFn = options.uuidFn ?? (() => crypto.randomUUID());
  }

  async acquire(clientKey: string): Promise<StreamLeaseResult> {
    const redisKey = buildNamespacedRedisKey('unisave:lease:stream', clientKey);
    const now = this.nowFn();
    const leaseId = this.uuidFn();

    const rawResult = await executeUpstashCommand({
      restUrl: this.restUrl,
      restToken: this.restToken,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      command: [
        'EVAL',
        UPSTASH_LEASE_ACQUIRE_LUA,
        '1',
        redisKey,
        String(now),
        String(this.leaseTtlMs),
        String(this.maxConcurrent),
        leaseId,
      ],
    });

    const [allowedNum, activeCount, maxConcurrent, timestampMs] = parseNumericTuple(rawResult, 4);
    if (allowedNum !== 1) {
      return {
        allowed: false,
        activeCount: Math.max(0, Math.trunc(activeCount)),
        maxConcurrent: Math.max(1, Math.trunc(maxConcurrent)),
        retryAfterMs: Math.max(1, Math.trunc(timestampMs - now)),
      };
    }

    const expiresAtMs = Math.trunc(timestampMs);
    return {
      allowed: true,
      activeCount: Math.max(1, Math.trunc(activeCount)),
      maxConcurrent: Math.max(1, Math.trunc(maxConcurrent)),
      lease: createIdempotentLease({
        leaseId,
        expiresAtMs,
        onRelease: async () => {
          await executeUpstashCommand({
            restUrl: this.restUrl,
            restToken: this.restToken,
            timeoutMs: this.timeoutMs,
            fetchFn: this.fetchFn,
            command: [
              'EVAL',
              UPSTASH_LEASE_RELEASE_LUA,
              '1',
              redisKey,
              String(this.nowFn()),
              leaseId,
            ],
          });
        },
      }),
    };
  }
}

/**
 * Enforces both per-instance concurrent stream capacity and per-client concurrency limits.
 * Guarantees per-instance rollback if per-client acquisition fails or is denied.
 */
export class CompositeStreamLeaseLimiter implements StreamLeaseLimiter {
  private readonly instanceLimiter: StreamLeaseLimiter;
  private readonly clientLimiter: StreamLeaseLimiter;

  constructor(instanceLimiter: StreamLeaseLimiter, clientLimiter: StreamLeaseLimiter) {
    this.instanceLimiter = instanceLimiter;
    this.clientLimiter = clientLimiter;
  }

  async acquire(clientKey: string): Promise<StreamLeaseResult> {
    const instanceResult = await this.instanceLimiter.acquire('__instance__');
    if (!instanceResult.allowed || !instanceResult.lease) {
      return instanceResult;
    }

    const instanceLease = instanceResult.lease;
    let clientResult: StreamLeaseResult;
    try {
      clientResult = await this.clientLimiter.acquire(clientKey);
    } catch (err) {
      await instanceLease.release().catch(() => {});
      throw err;
    }

    if (!clientResult.allowed || !clientResult.lease) {
      await instanceLease.release().catch(() => {});
      return clientResult;
    }

    const clientLease = clientResult.lease;
    return {
      allowed: true,
      activeCount: clientResult.activeCount,
      maxConcurrent: clientResult.maxConcurrent,
      lease: createIdempotentLease({
        leaseId: `${instanceLease.leaseId}:${clientLease.leaseId}`,
        expiresAtMs: Math.min(instanceLease.expiresAtMs, clientLease.expiresAtMs),
        onRelease: async () => {
          await Promise.allSettled([instanceLease.release(), clientLease.release()]);
        },
      }),
    };
  }
}

function createStreamAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Wraps a ReadableStream so the held StreamLease is released reliably once on stream
 * completion, error, downstream cancel(), or external AbortSignal cancellation.
 */
export function bindStreamLeaseToReadableStream(
  source: ReadableStream<Uint8Array>,
  lease: StreamLease,
  signal?: AbortSignal
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let cleanedUp = false;
  let streamSettled = false;
  let aborted = Boolean(signal?.aborted);
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

  const releaseOnce = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
    await lease.release().catch(() => {});
  };

  function onExternalAbort() {
    aborted = true;
    void reader.cancel().catch(() => {});
    void releaseOnce();
    if (streamController && !streamSettled) {
      streamSettled = true;
      streamController.error(createStreamAbortError());
    }
  }

  if (signal) {
    if (signal.aborted) {
      onExternalAbort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      if (aborted || signal?.aborted) {
        aborted = true;
        void reader.cancel().catch(() => {});
        void releaseOnce();
        if (!streamSettled) {
          streamSettled = true;
          controller.error(createStreamAbortError());
        }
      }
    },
    async pull(controller) {
      if (streamSettled) return;
      if (aborted || signal?.aborted) {
        aborted = true;
        await reader.cancel().catch(() => {});
        await releaseOnce();
        if (!streamSettled) {
          streamSettled = true;
          controller.error(createStreamAbortError());
        }
        return;
      }

      try {
        const { done, value } = await reader.read();
        if (streamSettled) return;

        if (aborted || signal?.aborted) {
          aborted = true;
          await reader.cancel().catch(() => {});
          await releaseOnce();
          if (!streamSettled) {
            streamSettled = true;
            controller.error(createStreamAbortError());
          }
          return;
        }

        if (done) {
          await releaseOnce();
          if (!streamSettled) {
            streamSettled = true;
            controller.close();
          }
          return;
        }

        if (value) {
          controller.enqueue(value);
        }
      } catch (err) {
        await releaseOnce();
        if (!streamSettled) {
          streamSettled = true;
          controller.error(aborted ? createStreamAbortError() : err);
        }
      }
    },
    async cancel(reason) {
      streamSettled = true;
      await reader.cancel(reason).catch(() => {});
      await releaseOnce();
    },
  });
}

const NAMESPACE_QUOTAS: Record<RateLimitNamespace, { maxRequests: number; windowMs: number }> = {
  inspect: { maxRequests: 20, windowMs: 60_000 },
  download: { maxRequests: 6, windowMs: 60_000 },
};

const cachedLimiters = new Map<string, RateLimiter>();
const cachedLeaseLimiters = new Map<string, StreamLeaseLimiter>();

function getTokenCacheFingerprint(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

export function getRateLimiter(
  namespace: RateLimitNamespace,
  config: ServerConfig
): RateLimiter {
  const quota = NAMESPACE_QUOTAS[namespace];
  const hasRedis = Boolean(
    config.services.upstashRedisRestUrl && config.services.upstashRedisRestToken
  );

  if (config.nodeEnv === 'production' && !hasRedis) {
    throw new RateLimitBackendError(
      'Upstash Redis is required in production; in-memory fallback is disabled.'
    );
  }

  const cacheKey = hasRedis
    ? `redis:${namespace}:${config.services.upstashRedisRestUrl}:${getTokenCacheFingerprint(config.services.upstashRedisRestToken!)}:${config.network.redisTimeoutMs}`
    : `mem:${namespace}`;

  let limiter = cachedLimiters.get(cacheKey);
  if (limiter) return limiter;

  if (hasRedis) {
    limiter = new UpstashRedisRateLimiter({
      restUrl: config.services.upstashRedisRestUrl!,
      restToken: config.services.upstashRedisRestToken!,
      namespace,
      maxRequests: quota.maxRequests,
      windowMs: quota.windowMs,
      timeoutMs: config.network.redisTimeoutMs,
    });
  } else {
    limiter = new InMemorySlidingWindowRateLimiter({
      maxRequests: quota.maxRequests,
      windowMs: quota.windowMs,
      maxKeys: 5_000,
    });
  }

  cachedLimiters.set(cacheKey, limiter);
  return limiter;
}

export function getDefaultInspectRateLimiter(config?: ServerConfig): RateLimiter {
  if (config) {
    return getRateLimiter('inspect', config);
  }
  if (process.env.NODE_ENV === 'production') {
    throw new RateLimitBackendError(
      'Server configuration with Upstash Redis is required in production.'
    );
  }
  const existing = cachedLimiters.get('mem:inspect');
  if (existing) return existing;
  const created = new InMemorySlidingWindowRateLimiter({
    maxRequests: NAMESPACE_QUOTAS.inspect.maxRequests,
    windowMs: NAMESPACE_QUOTAS.inspect.windowMs,
    maxKeys: 5_000,
  });
  cachedLimiters.set('mem:inspect', created);
  return created;
}

export function getStreamLeaseLimiter(config: ServerConfig): StreamLeaseLimiter {
  const hasRedis = Boolean(
    config.services.upstashRedisRestUrl && config.services.upstashRedisRestToken
  );

  if (config.nodeEnv === 'production' && !hasRedis) {
    throw new RateLimitBackendError(
      'Upstash Redis is required in production for distributed stream concurrency leases.'
    );
  }

  const leaseTtlMs = config.limits.streamLeaseTtlSeconds * 1000;
  const maxInstance = config.limits.maxConcurrentStreamsPerInstance;
  const maxClient = config.limits.maxConcurrentStreamsPerClient;
  const cacheKey = hasRedis
    ? `redis:${config.services.upstashRedisRestUrl}:${getTokenCacheFingerprint(config.services.upstashRedisRestToken!)}:${maxInstance}:${maxClient}:${leaseTtlMs}:${config.network.redisTimeoutMs}`
    : `mem:${maxInstance}:${maxClient}:${leaseTtlMs}`;

  const existing = cachedLeaseLimiters.get(cacheKey);
  if (existing) return existing;

  const instanceLimiter = new InMemoryStreamLeaseLimiter({
    maxConcurrent: maxInstance,
    leaseTtlMs,
  });

  const clientLimiter: StreamLeaseLimiter = hasRedis
    ? new UpstashRedisStreamLeaseLimiter({
        restUrl: config.services.upstashRedisRestUrl!,
        restToken: config.services.upstashRedisRestToken!,
        maxConcurrent: maxClient,
        leaseTtlMs,
        timeoutMs: config.network.redisTimeoutMs,
      })
    : new InMemoryStreamLeaseLimiter({
        maxConcurrent: maxClient,
        leaseTtlMs,
      });

  const composite = new CompositeStreamLeaseLimiter(instanceLimiter, clientLimiter);
  cachedLeaseLimiters.set(cacheKey, composite);
  return composite;
}

export function resetRateLimiterCaches(): void {
  cachedLimiters.clear();
  cachedLeaseLimiters.clear();
}
