import 'server-only';
import { z } from 'zod';

if (typeof window !== 'undefined') {
  throw new Error('src/lib/server/env.ts is server-only and must not be imported in client-side code.');
}

const BooleanStringSchema = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const PortsStringSchema = z
  .string()
  .trim()
  .min(1)
  .default('80,443')
  .transform((raw, ctx) => {
    const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'At least one allowed port is required.' });
      return z.NEVER;
    }
    const ports: number[] = [];
    for (const part of parts) {
      if (!/^\d+$/.test(part)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Invalid port number: "${part}"` });
        return z.NEVER;
      }
      const num = Number(part);
      if (!Number.isInteger(num) || num < 1 || num > 65535) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Port out of range (1-65535): ${part}` });
        return z.NEVER;
      }
      ports.push(num);
    }
    return Array.from(new Set(ports));
  });

const OptionalNonEmptyString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().min(1).optional()
);

const OptionalServiceUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z
    .string()
    .trim()
    .url()
    .refine((u) => u.startsWith('https://') || u.startsWith('http://'), {
      message: 'URL must start with http:// or https://',
    })
    .optional()
);

export const ServerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // Approved Phase 2 provisional limits
  UNISAVE_MAX_INPUT_SIZE_MB: z.coerce
    .number()
    .finite()
    .int()
    .min(1, 'UNISAVE_MAX_INPUT_SIZE_MB must be at least 1 MB')
    .max(2048, 'UNISAVE_MAX_INPUT_SIZE_MB cannot exceed 2048 MB')
    .default(100),

  UNISAVE_MAX_MEDIA_DURATION_SECONDS: z.coerce
    .number()
    .finite()
    .int()
    .min(1, 'UNISAVE_MAX_MEDIA_DURATION_SECONDS must be at least 1s')
    .max(14400, 'UNISAVE_MAX_MEDIA_DURATION_SECONDS cannot exceed 4 hours')
    .default(1800),

  UNISAVE_TEMP_OUTPUT_TTL_SECONDS: z.coerce
    .number()
    .finite()
    .int()
    .min(60, 'UNISAVE_TEMP_OUTPUT_TTL_SECONDS must be at least 60s')
    .max(86400, 'UNISAVE_TEMP_OUTPUT_TTL_SECONDS cannot exceed 24 hours')
    .default(900),

  UNISAVE_JOB_METADATA_TTL_SECONDS: z.coerce
    .number()
    .finite()
    .int()
    .min(60, 'UNISAVE_JOB_METADATA_TTL_SECONDS must be at least 60s')
    .max(86400, 'UNISAVE_JOB_METADATA_TTL_SECONDS cannot exceed 24 hours')
    .default(1800),

  UNISAVE_MAX_WORKER_CONCURRENCY: z.coerce
    .number()
    .finite()
    .int()
    .min(1, 'UNISAVE_MAX_WORKER_CONCURRENCY must be at least 1')
    .max(32, 'UNISAVE_MAX_WORKER_CONCURRENCY cannot exceed 32')
    .default(2),

  // Stream concurrency limits (conservative defaults: 12 per-instance, 3 per-client, 330s lease TTL)
  UNISAVE_MAX_CONCURRENT_STREAMS_PER_INSTANCE: z.coerce
    .number()
    .finite()
    .int()
    .min(1, 'UNISAVE_MAX_CONCURRENT_STREAMS_PER_INSTANCE must be at least 1')
    .max(200, 'UNISAVE_MAX_CONCURRENT_STREAMS_PER_INSTANCE cannot exceed 200')
    .default(12),

  UNISAVE_MAX_CONCURRENT_STREAMS_PER_CLIENT: z.coerce
    .number()
    .finite()
    .int()
    .min(1, 'UNISAVE_MAX_CONCURRENT_STREAMS_PER_CLIENT must be at least 1')
    .max(20, 'UNISAVE_MAX_CONCURRENT_STREAMS_PER_CLIENT cannot exceed 20')
    .default(3),

  UNISAVE_STREAM_LEASE_TTL_SECONDS: z.coerce
    .number()
    .finite()
    .int()
    .min(30, 'UNISAVE_STREAM_LEASE_TTL_SECONDS must be at least 30s')
    .max(1800, 'UNISAVE_STREAM_LEASE_TTL_SECONDS cannot exceed 1800s')
    .default(330),

  UNISAVE_DOWNLOAD_TICKET_TTL_SECONDS: z.coerce
    .number()
    .finite()
    .int()
    .min(30, 'UNISAVE_DOWNLOAD_TICKET_TTL_SECONDS must be at least 30s')
    .max(300, 'UNISAVE_DOWNLOAD_TICKET_TTL_SECONDS cannot exceed 300s')
    .default(120),

  // Network / SSRF guard configuration (15s header timeout, 20s idle chunk timeout, 3s Redis timeout)
  UNISAVE_FETCH_TIMEOUT_MS: z.coerce
    .number()
    .finite()
    .int()
    .min(1000, 'UNISAVE_FETCH_TIMEOUT_MS must be at least 1000ms')
    .max(60000, 'UNISAVE_FETCH_TIMEOUT_MS cannot exceed 60000ms')
    .default(15000),

  UNISAVE_STREAM_IDLE_TIMEOUT_MS: z.coerce
    .number()
    .finite()
    .int()
    .min(1000, 'UNISAVE_STREAM_IDLE_TIMEOUT_MS must be at least 1000ms')
    .max(120000, 'UNISAVE_STREAM_IDLE_TIMEOUT_MS cannot exceed 120000ms')
    .default(20000),

  UNISAVE_STREAM_MAX_DURATION_MS: z.coerce
    .number()
    .finite()
    .int()
    .min(1000, 'UNISAVE_STREAM_MAX_DURATION_MS must be at least 1000ms')
    .max(1800000, 'UNISAVE_STREAM_MAX_DURATION_MS cannot exceed 1800000ms')
    .default(270000),

  UNISAVE_EXECUTION_BUDGET_MS: z.coerce
    .number()
    .finite()
    .int()
    .min(5000, 'UNISAVE_EXECUTION_BUDGET_MS must be at least 5000ms')
    .max(1800000, 'UNISAVE_EXECUTION_BUDGET_MS cannot exceed 1800000ms')
    .default(300000),

  UNISAVE_REDIS_TIMEOUT_MS: z.coerce
    .number()
    .finite()
    .int()
    .min(500, 'UNISAVE_REDIS_TIMEOUT_MS must be at least 500ms')
    .max(10000, 'UNISAVE_REDIS_TIMEOUT_MS cannot exceed 10000ms')
    .default(3000),

  UNISAVE_MAX_REDIRECTS: z.coerce
    .number()
    .finite()
    .int()
    .min(0)
    .max(5, 'UNISAVE_MAX_REDIRECTS cannot exceed 5')
    .default(3),

  UNISAVE_ALLOWED_PORTS: PortsStringSchema,

  // Feature flags (Vercel-only direct inspection first; separate worker disabled initially)
  UNISAVE_ENABLE_WORKER: BooleanStringSchema,

  // Trusted proxy mode for rate-limit client IP extraction
  UNISAVE_TRUSTED_PROXY: z.enum(['none', 'vercel']).optional(),
  VERCEL: z.string().optional(),

  // Future-milestone external service bindings (optional in Milestone 1 unless partially set or enabled)
  UPSTASH_REDIS_REST_URL: OptionalServiceUrl,
  UPSTASH_REDIS_REST_TOKEN: OptionalNonEmptyString,
  CLOUD_RUN_WORKER_URL: OptionalServiceUrl,
  CLOUD_RUN_WORKER_SECRET: OptionalNonEmptyString,
  R2_ACCOUNT_ID: OptionalNonEmptyString,
  R2_BUCKET_NAME: OptionalNonEmptyString,
  R2_ACCESS_KEY_ID: OptionalNonEmptyString,
  R2_SECRET_ACCESS_KEY: OptionalNonEmptyString,
});

export interface ServerConfig {
  nodeEnv: 'development' | 'test' | 'production';
  limits: {
    maxInputSizeMb: number;
    maxInputSizeBytes: number;
    maxMediaDurationSeconds: number;
    tempOutputTtlSeconds: number;
    jobMetadataTtlSeconds: number;
    maxWorkerConcurrency: number;
    maxConcurrentStreamsPerInstance: number;
    maxConcurrentStreamsPerClient: number;
    streamLeaseTtlSeconds: number;
    downloadTicketTtlSeconds: number;
  };
  network: {
    fetchTimeoutMs: number;
    streamIdleTimeoutMs: number;
    streamMaxDurationMs: number;
    executionBudgetMs: number;
    redisTimeoutMs: number;
    maxRedirects: number;
    allowedPorts: readonly number[];
    trustedProxy: 'none' | 'vercel';
  };
  features: {
    workerEnabled: boolean;
  };
  services: {
    upstashRedisRestUrl?: string;
    upstashRedisRestToken?: string;
    cloudRunWorkerUrl?: string;
    cloudRunWorkerSecret?: string;
    r2AccountId?: string;
    r2BucketName?: string;
    r2AccessKeyId?: string;
    r2SecretAccessKey?: string;
  };
}

export class EnvConfigurationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid server environment configuration: ${issues.join('; ')}`);
    this.name = 'EnvConfigurationError';
    this.issues = issues;
  }
}

export function parseServerEnv(rawEnv: Record<string, string | undefined>): ServerConfig {
  if (typeof window !== 'undefined') {
    throw new EnvConfigurationError(['Server environment configuration cannot be accessed on the client.']);
  }

  const parsed = ServerEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const key = issue.path.join('.') || 'env';
      return `${key}: ${issue.message}`;
    });
    throw new EnvConfigurationError(issues);
  }

  const data = parsed.data;
  const crossIssues: string[] = [];

  // Enforce retention consistency: job metadata retention should outlive or equal temp output retention
  if (data.UNISAVE_JOB_METADATA_TTL_SECONDS < data.UNISAVE_TEMP_OUTPUT_TTL_SECONDS) {
    crossIssues.push(
      'UNISAVE_JOB_METADATA_TTL_SECONDS must be greater than or equal to UNISAVE_TEMP_OUTPUT_TTL_SECONDS'
    );
  }

  // Enforce total stream deadline does not exceed configured function execution budget
  if (data.UNISAVE_STREAM_MAX_DURATION_MS > data.UNISAVE_EXECUTION_BUDGET_MS) {
    crossIssues.push(
      'UNISAVE_STREAM_MAX_DURATION_MS must be less than or equal to UNISAVE_EXECUTION_BUDGET_MS'
    );
  }

  // Enforce stream lease TTL >= max stream duration so active transfers cannot outlive their concurrency lease
  if (data.UNISAVE_STREAM_LEASE_TTL_SECONDS * 1000 < data.UNISAVE_STREAM_MAX_DURATION_MS) {
    crossIssues.push(
      'UNISAVE_STREAM_LEASE_TTL_SECONDS * 1000 must be greater than or equal to UNISAVE_STREAM_MAX_DURATION_MS'
    );
  }

  // Enforce HTTPS for external service URLs and fail closed on missing Redis in production
  const hasRedisUrl = Boolean(data.UPSTASH_REDIS_REST_URL);
  const hasRedisToken = Boolean(data.UPSTASH_REDIS_REST_TOKEN);
  if (hasRedisUrl !== hasRedisToken) {
    crossIssues.push(
      'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must both be provided together'
    );
  }

  if (data.NODE_ENV === 'production') {
    if (!hasRedisUrl || !hasRedisToken) {
      crossIssues.push(
        'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required in production (no in-memory fallback)'
      );
    }
    if (data.UPSTASH_REDIS_REST_URL && !data.UPSTASH_REDIS_REST_URL.startsWith('https://')) {
      crossIssues.push('UPSTASH_REDIS_REST_URL must use https:// in production');
    }
    if (data.CLOUD_RUN_WORKER_URL && !data.CLOUD_RUN_WORKER_URL.startsWith('https://')) {
      crossIssues.push('CLOUD_RUN_WORKER_URL must use https:// in production');
    }
  }

  // Enforce complete worker credentials when enabled or partially configured
  const hasWorkerUrl = Boolean(data.CLOUD_RUN_WORKER_URL);
  const hasWorkerSecret = Boolean(data.CLOUD_RUN_WORKER_SECRET);
  if (data.UNISAVE_ENABLE_WORKER && (!hasWorkerUrl || !hasWorkerSecret)) {
    crossIssues.push(
      'CLOUD_RUN_WORKER_URL and CLOUD_RUN_WORKER_SECRET are required when UNISAVE_ENABLE_WORKER=true'
    );
  } else if (hasWorkerUrl !== hasWorkerSecret) {
    crossIssues.push(
      'CLOUD_RUN_WORKER_URL and CLOUD_RUN_WORKER_SECRET must both be provided together'
    );
  }

  // Enforce complete R2 credentials (all 4 or none)
  const r2Fields = [
    data.R2_ACCOUNT_ID,
    data.R2_BUCKET_NAME,
    data.R2_ACCESS_KEY_ID,
    data.R2_SECRET_ACCESS_KEY,
  ];
  const r2SetCount = r2Fields.filter(Boolean).length;
  if (r2SetCount > 0 && r2SetCount < 4) {
    crossIssues.push(
      'R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY must all be provided together'
    );
  }

  if (crossIssues.length > 0) {
    throw new EnvConfigurationError(crossIssues);
  }

  return {
    nodeEnv: data.NODE_ENV,
    limits: {
      maxInputSizeMb: data.UNISAVE_MAX_INPUT_SIZE_MB,
      maxInputSizeBytes: data.UNISAVE_MAX_INPUT_SIZE_MB * 1024 * 1024,
      maxMediaDurationSeconds: data.UNISAVE_MAX_MEDIA_DURATION_SECONDS,
      tempOutputTtlSeconds: data.UNISAVE_TEMP_OUTPUT_TTL_SECONDS,
      jobMetadataTtlSeconds: data.UNISAVE_JOB_METADATA_TTL_SECONDS,
      maxWorkerConcurrency: data.UNISAVE_MAX_WORKER_CONCURRENCY,
      maxConcurrentStreamsPerInstance: data.UNISAVE_MAX_CONCURRENT_STREAMS_PER_INSTANCE,
      maxConcurrentStreamsPerClient: data.UNISAVE_MAX_CONCURRENT_STREAMS_PER_CLIENT,
      streamLeaseTtlSeconds: data.UNISAVE_STREAM_LEASE_TTL_SECONDS,
      downloadTicketTtlSeconds: data.UNISAVE_DOWNLOAD_TICKET_TTL_SECONDS,
    },
    network: {
      fetchTimeoutMs: data.UNISAVE_FETCH_TIMEOUT_MS,
      streamIdleTimeoutMs: data.UNISAVE_STREAM_IDLE_TIMEOUT_MS,
      streamMaxDurationMs: data.UNISAVE_STREAM_MAX_DURATION_MS,
      executionBudgetMs: data.UNISAVE_EXECUTION_BUDGET_MS,
      redisTimeoutMs: data.UNISAVE_REDIS_TIMEOUT_MS,
      maxRedirects: data.UNISAVE_MAX_REDIRECTS,
      allowedPorts: data.UNISAVE_ALLOWED_PORTS,
      trustedProxy: data.UNISAVE_TRUSTED_PROXY ?? (data.VERCEL === '1' ? 'vercel' : 'none'),
    },
    features: {
      workerEnabled: data.UNISAVE_ENABLE_WORKER,
    },
    services: {
      upstashRedisRestUrl: data.UPSTASH_REDIS_REST_URL,
      upstashRedisRestToken: data.UPSTASH_REDIS_REST_TOKEN,
      cloudRunWorkerUrl: data.CLOUD_RUN_WORKER_URL,
      cloudRunWorkerSecret: data.CLOUD_RUN_WORKER_SECRET,
      r2AccountId: data.R2_ACCOUNT_ID,
      r2BucketName: data.R2_BUCKET_NAME,
      r2AccessKeyId: data.R2_ACCESS_KEY_ID,
      r2SecretAccessKey: data.R2_SECRET_ACCESS_KEY,
    },
  };
}

let cachedConfig: ServerConfig | null = null;

export function getServerEnv(): ServerConfig {
  if (typeof window !== 'undefined') {
    throw new EnvConfigurationError(['Server environment configuration cannot be accessed on the client.']);
  }
  if (!cachedConfig) {
    cachedConfig = parseServerEnv(process.env);
  }
  return cachedConfig;
}

export function resetServerEnvCache(): void {
  cachedConfig = null;
}
