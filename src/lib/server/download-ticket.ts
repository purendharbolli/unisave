import 'server-only';
import crypto from 'node:crypto';
import type { PlatformId } from '../types';
import type { SupportedMediaExtension } from './contracts';
import type { ServerConfig } from './env';
import {
  executeUpstashCommand,
  hashRateLimitKey,
  RateLimitBackendError,
  type UpstashFetchFn,
} from './rate-limit';

export const OPAQUE_TICKET_PATTERN = /^tok_[A-Za-z0-9_-]{32,128}$/;

export interface DownloadTicketMetadata {
  canonicalUrl: string;
  platformId: PlatformId;
  formatId: string;
  expectedMimeType: string;
  expectedExtension: SupportedMediaExtension;
  filename?: string;
  contentLengthBytes?: number;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface IssuedDownloadTicket {
  token: string;
  expiresAtMs: number;
  expiresInSeconds: number;
}

export type ConsumeTicketResult =
  | { status: 'ok'; ticket: DownloadTicketMetadata }
  | { status: 'not_found' }
  | { status: 'client_mismatch' };

export interface DownloadTicketStore {
  create(
    metadata: Omit<DownloadTicketMetadata, 'createdAtMs' | 'expiresAtMs'>,
    clientKey: string
  ): Promise<IssuedDownloadTicket>;
  consume(token: string, clientKey: string): Promise<ConsumeTicketResult>;
}

const UPSTASH_TICKET_CREATE_LUA = `
local key = KEYS[1]
local ttlMs = tonumber(ARGV[1])
local clientHash = ARGV[2]
local payload = ARGV[3]

redis.call('HSET', key, 'clientHash', clientHash, 'payload', payload)
redis.call('PEXPIRE', key, ttlMs)
return 1
`;

const UPSTASH_TICKET_CONSUME_LUA = `
local key = KEYS[1]
local expectedClientHash = ARGV[1]
local storedClientHash = redis.call('HGET', key, 'clientHash')
if not storedClientHash then
  return { 0, 'NOT_FOUND' }
end
if storedClientHash ~= expectedClientHash then
  return { 0, 'CLIENT_MISMATCH' }
end
local payload = redis.call('HGET', key, 'payload')
redis.call('DEL', key)
if not payload then
  return { 0, 'NOT_FOUND' }
end
return { 1, payload }
`;

export function generateOpaqueDownloadToken(): string {
  return `tok_${crypto.randomBytes(32).toString('base64url')}`;
}

export function isValidOpaqueDownloadToken(token: string): boolean {
  return OPAQUE_TICKET_PATTERN.test(token);
}

function buildTicketRedisKey(token: string): string {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return `unisave:ticket:${tokenHash}`;
}

function serializeTicketPayload(metadata: DownloadTicketMetadata): string {
  return JSON.stringify(metadata);
}

function parseStoredTicketPayload(raw: string, nowMs: number): DownloadTicketMetadata | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;

  if (
    typeof obj.canonicalUrl !== 'string' ||
    typeof obj.platformId !== 'string' ||
    typeof obj.formatId !== 'string' ||
    typeof obj.expectedMimeType !== 'string' ||
    typeof obj.expectedExtension !== 'string' ||
    typeof obj.createdAtMs !== 'number' ||
    typeof obj.expiresAtMs !== 'number'
  ) {
    return null;
  }

  if (!Number.isFinite(obj.expiresAtMs) || obj.expiresAtMs <= nowMs) {
    return null;
  }

  return {
    canonicalUrl: obj.canonicalUrl,
    platformId: obj.platformId as PlatformId,
    formatId: obj.formatId,
    expectedMimeType: obj.expectedMimeType,
    expectedExtension: obj.expectedExtension as SupportedMediaExtension,
    ...(typeof obj.filename === 'string' ? { filename: obj.filename } : {}),
    ...(typeof obj.contentLengthBytes === 'number'
      ? { contentLengthBytes: obj.contentLengthBytes }
      : {}),
    createdAtMs: obj.createdAtMs,
    expiresAtMs: obj.expiresAtMs,
  };
}

interface StoredMemoryTicket {
  clientHash: string;
  metadata: DownloadTicketMetadata;
}

/**
 * Bounded in-memory download ticket store for local development and tests only.
 */
export class InMemoryDownloadTicketStore implements DownloadTicketStore {
  private readonly tickets = new Map<string, StoredMemoryTicket>();
  private readonly ttlSeconds: number;
  private readonly maxTickets: number;
  private readonly nowFn: () => number;
  private readonly tokenGenerator: () => string;

  constructor(options: {
    ttlSeconds?: number;
    maxTickets?: number;
    nowFn?: () => number;
    tokenGenerator?: () => string;
  } = {}) {
    this.ttlSeconds = Math.max(1, options.ttlSeconds ?? 120);
    this.maxTickets = Math.max(1, options.maxTickets ?? 5_000);
    this.nowFn = options.nowFn ?? Date.now;
    this.tokenGenerator = options.tokenGenerator ?? generateOpaqueDownloadToken;
  }

  get size(): number {
    return this.tickets.size;
  }

  private pruneExpired(now: number): void {
    this.tickets.forEach((entry, key) => {
      if (entry.metadata.expiresAtMs <= now) {
        this.tickets.delete(key);
      }
    });
    while (this.tickets.size >= this.maxTickets) {
      const oldestKey = this.tickets.keys().next().value;
      if (oldestKey === undefined) break;
      this.tickets.delete(oldestKey);
    }
  }

  async create(
    metadata: Omit<DownloadTicketMetadata, 'createdAtMs' | 'expiresAtMs'>,
    clientKey: string
  ): Promise<IssuedDownloadTicket> {
    const now = this.nowFn();
    if (this.tickets.size >= this.maxTickets) {
      this.pruneExpired(now);
    }

    const token = this.tokenGenerator();
    const tokenKey = buildTicketRedisKey(token);
    const expiresAtMs = now + this.ttlSeconds * 1000;
    const clientHash = hashRateLimitKey(clientKey);

    this.tickets.set(tokenKey, {
      clientHash,
      metadata: {
        ...metadata,
        createdAtMs: now,
        expiresAtMs,
      },
    });

    return {
      token,
      expiresAtMs,
      expiresInSeconds: this.ttlSeconds,
    };
  }

  async consume(token: string, clientKey: string): Promise<ConsumeTicketResult> {
    if (!isValidOpaqueDownloadToken(token)) {
      return { status: 'not_found' };
    }

    const now = this.nowFn();
    const tokenKey = buildTicketRedisKey(token);
    const entry = this.tickets.get(tokenKey);
    if (!entry) {
      return { status: 'not_found' };
    }

    if (entry.metadata.expiresAtMs <= now) {
      this.tickets.delete(tokenKey);
      return { status: 'not_found' };
    }

    const expectedClientHash = hashRateLimitKey(clientKey);
    if (entry.clientHash !== expectedClientHash) {
      return { status: 'client_mismatch' };
    }

    // Atomic one-time deletion on valid match
    this.tickets.delete(tokenKey);
    return {
      status: 'ok',
      ticket: entry.metadata,
    };
  }
}

export interface UpstashRedisDownloadTicketStoreOptions {
  restUrl: string;
  restToken: string;
  ttlSeconds?: number;
  timeoutMs?: number;
  fetchFn?: UpstashFetchFn;
  nowFn?: () => number;
  tokenGenerator?: () => string;
}

/**
 * Production Upstash Redis atomic download ticket store.
 * Stores opaque hashed tokens with client binding, server-only metadata, 120s TTL,
 * and atomic Lua `GET` + verify + `DEL` one-time consumption.
 */
export class UpstashRedisDownloadTicketStore implements DownloadTicketStore {
  private readonly restUrl: string;
  private readonly restToken: string;
  private readonly ttlSeconds: number;
  private readonly timeoutMs: number;
  private readonly fetchFn?: UpstashFetchFn;
  private readonly nowFn: () => number;
  private readonly tokenGenerator: () => string;

  constructor(options: UpstashRedisDownloadTicketStoreOptions) {
    if (!options.restUrl || !options.restToken) {
      throw new RateLimitBackendError('Upstash Redis credentials are required for download tickets.');
    }
    this.restUrl = options.restUrl;
    this.restToken = options.restToken;
    this.ttlSeconds = Math.max(1, options.ttlSeconds ?? 120);
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 3_000);
    this.fetchFn = options.fetchFn;
    this.nowFn = options.nowFn ?? Date.now;
    this.tokenGenerator = options.tokenGenerator ?? generateOpaqueDownloadToken;
  }

  async create(
    metadata: Omit<DownloadTicketMetadata, 'createdAtMs' | 'expiresAtMs'>,
    clientKey: string
  ): Promise<IssuedDownloadTicket> {
    const now = this.nowFn();
    const ttlMs = this.ttlSeconds * 1000;
    const expiresAtMs = now + ttlMs;
    const token = this.tokenGenerator();
    const redisKey = buildTicketRedisKey(token);
    const clientHash = hashRateLimitKey(clientKey);
    const payload = serializeTicketPayload({
      ...metadata,
      createdAtMs: now,
      expiresAtMs,
    });

    const result = await executeUpstashCommand({
      restUrl: this.restUrl,
      restToken: this.restToken,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      command: [
        'EVAL',
        UPSTASH_TICKET_CREATE_LUA,
        '1',
        redisKey,
        String(ttlMs),
        clientHash,
        payload,
      ],
    });

    if (result !== 1 && result !== '1') {
      throw new RateLimitBackendError('Failed to persist download ticket.');
    }

    return {
      token,
      expiresAtMs,
      expiresInSeconds: this.ttlSeconds,
    };
  }

  async consume(token: string, clientKey: string): Promise<ConsumeTicketResult> {
    if (!isValidOpaqueDownloadToken(token)) {
      return { status: 'not_found' };
    }

    const redisKey = buildTicketRedisKey(token);
    const expectedClientHash = hashRateLimitKey(clientKey);

    const raw = await executeUpstashCommand({
      restUrl: this.restUrl,
      restToken: this.restToken,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      command: ['EVAL', UPSTASH_TICKET_CONSUME_LUA, '1', redisKey, expectedClientHash],
    });

    if (!Array.isArray(raw) || raw.length !== 2) {
      throw new RateLimitBackendError('Unexpected download ticket response from Redis.');
    }

    const statusFlag = Number(raw[0]);
    const detail = String(raw[1] ?? '');

    if (statusFlag !== 1) {
      if (detail === 'CLIENT_MISMATCH') {
        return { status: 'client_mismatch' };
      }
      return { status: 'not_found' };
    }

    const parsed = parseStoredTicketPayload(detail, this.nowFn());
    if (!parsed) {
      return { status: 'not_found' };
    }

    return {
      status: 'ok',
      ticket: parsed,
    };
  }
}

const cachedTicketStores = new Map<string, DownloadTicketStore>();

export function getDownloadTicketStore(config: ServerConfig): DownloadTicketStore {
  const hasRedis = Boolean(
    config.services.upstashRedisRestUrl && config.services.upstashRedisRestToken
  );

  if (config.nodeEnv === 'production' && !hasRedis) {
    throw new RateLimitBackendError(
      'Upstash Redis is required in production for download tickets; in-memory fallback is disabled.'
    );
  }

  const ttlSeconds = config.limits.downloadTicketTtlSeconds;
  const cacheKey = hasRedis
    ? `redis:${config.services.upstashRedisRestUrl}:${hashRateLimitKey(config.services.upstashRedisRestToken!)}:${ttlSeconds}:${config.network.redisTimeoutMs}`
    : `mem:${ttlSeconds}`;

  const existing = cachedTicketStores.get(cacheKey);
  if (existing) return existing;

  const store: DownloadTicketStore = hasRedis
    ? new UpstashRedisDownloadTicketStore({
        restUrl: config.services.upstashRedisRestUrl!,
        restToken: config.services.upstashRedisRestToken!,
        ttlSeconds,
        timeoutMs: config.network.redisTimeoutMs,
      })
    : new InMemoryDownloadTicketStore({
        ttlSeconds,
      });

  cachedTicketStores.set(cacheKey, store);
  return store;
}

export function resetDownloadTicketStoreCache(): void {
  cachedTicketStores.clear();
}
