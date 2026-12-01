import test from 'node:test';
import assert from 'node:assert/strict';
import { parseServerEnv, getServerEnv, resetServerEnvCache, EnvConfigurationError } from '../env';

test('parseServerEnv applies approved Phase 2 provisional defaults', () => {
  const cfg = parseServerEnv({});

  assert.equal(cfg.limits.maxInputSizeMb, 100);
  assert.equal(cfg.limits.maxInputSizeBytes, 100 * 1024 * 1024);
  assert.equal(cfg.limits.maxMediaDurationSeconds, 1800);
  assert.equal(cfg.limits.tempOutputTtlSeconds, 900);
  assert.equal(cfg.limits.jobMetadataTtlSeconds, 1800);
  assert.equal(cfg.limits.maxWorkerConcurrency, 2);
  assert.deepEqual(cfg.network.allowedPorts, [80, 443]);
  assert.equal(cfg.network.maxRedirects, 3);
  assert.equal(cfg.features.workerEnabled, false);
});

test('parseServerEnv accepts valid complete production configuration', () => {
  const cfg = parseServerEnv({
    NODE_ENV: 'production',
    UNISAVE_MAX_INPUT_SIZE_MB: '50',
    UNISAVE_MAX_MEDIA_DURATION_SECONDS: '900',
    UNISAVE_TEMP_OUTPUT_TTL_SECONDS: '600',
    UNISAVE_JOB_METADATA_TTL_SECONDS: '1200',
    UNISAVE_MAX_WORKER_CONCURRENCY: '4',
    UNISAVE_ALLOWED_PORTS: '443',
    UNISAVE_ENABLE_WORKER: 'true',
    UPSTASH_REDIS_REST_URL: 'https://redis.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'secret-token',
    CLOUD_RUN_WORKER_URL: 'https://worker.example.run.app',
    CLOUD_RUN_WORKER_SECRET: 'worker-hmac-secret',
    R2_ACCOUNT_ID: 'acc123',
    R2_BUCKET_NAME: 'unisave-tmp',
    R2_ACCESS_KEY_ID: 'key123',
    R2_SECRET_ACCESS_KEY: 'secret123',
  });

  assert.equal(cfg.nodeEnv, 'production');
  assert.equal(cfg.limits.maxInputSizeMb, 50);
  assert.equal(cfg.limits.maxInputSizeBytes, 50 * 1024 * 1024);
  assert.equal(cfg.limits.maxWorkerConcurrency, 4);
  assert.deepEqual(cfg.network.allowedPorts, [443]);
  assert.equal(cfg.features.workerEnabled, true);
  assert.equal(cfg.services.cloudRunWorkerUrl, 'https://worker.example.run.app');
});

test('parseServerEnv enforces HTTPS in production and complete credential sets', () => {
  // HTTP service URLs rejected in production
  assert.throws(
    () =>
      parseServerEnv({
        NODE_ENV: 'production',
        UPSTASH_REDIS_REST_URL: 'http://redis.internal',
        UPSTASH_REDIS_REST_TOKEN: 'tok',
      }),
    EnvConfigurationError
  );
  assert.throws(
    () =>
      parseServerEnv({
        NODE_ENV: 'production',
        CLOUD_RUN_WORKER_URL: 'http://worker.internal',
        CLOUD_RUN_WORKER_SECRET: 'sec',
      }),
    EnvConfigurationError
  );

  // Incomplete Redis credentials
  assert.throws(
    () => parseServerEnv({ UPSTASH_REDIS_REST_URL: 'https://redis.upstash.io' }),
    EnvConfigurationError
  );
  assert.throws(
    () => parseServerEnv({ UPSTASH_REDIS_REST_TOKEN: 'tok' }),
    EnvConfigurationError
  );

  // Worker enabled without URL + secret
  assert.throws(
    () => parseServerEnv({ UNISAVE_ENABLE_WORKER: 'true' }),
    EnvConfigurationError
  );
  assert.throws(
    () =>
      parseServerEnv({
        UNISAVE_ENABLE_WORKER: 'true',
        CLOUD_RUN_WORKER_URL: 'https://worker.example.run.app',
      }),
    EnvConfigurationError
  );

  // Partial worker config even when disabled
  assert.throws(
    () => parseServerEnv({ CLOUD_RUN_WORKER_SECRET: 'sec' }),
    EnvConfigurationError
  );

  // Incomplete R2 config
  assert.throws(
    () =>
      parseServerEnv({
        R2_ACCOUNT_ID: 'acc123',
        R2_BUCKET_NAME: 'unisave-tmp',
      }),
    EnvConfigurationError
  );
});

test('parseServerEnv rejects invalid limits, ports, and inconsistent TTLs', () => {
  assert.throws(() => parseServerEnv({ UNISAVE_MAX_INPUT_SIZE_MB: '-5' }), EnvConfigurationError);
  assert.throws(() => parseServerEnv({ UNISAVE_MAX_WORKER_CONCURRENCY: '0' }), EnvConfigurationError);
  assert.throws(() => parseServerEnv({ UNISAVE_ALLOWED_PORTS: '80,99999' }), EnvConfigurationError);
  assert.throws(() => parseServerEnv({ UNISAVE_ALLOWED_PORTS: 'abc' }), EnvConfigurationError);
  assert.throws(
    () =>
      parseServerEnv({
        UNISAVE_TEMP_OUTPUT_TTL_SECONDS: '1800',
        UNISAVE_JOB_METADATA_TTL_SECONDS: '900',
      }),
    EnvConfigurationError
  );
  assert.throws(() => parseServerEnv({ CLOUD_RUN_WORKER_URL: 'ftp://worker.internal' }), EnvConfigurationError);
});

test('getServerEnv blocks accidental execution in browser window environment', () => {
  resetServerEnvCache();
  const originalWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {};
  try {
    assert.throws(() => getServerEnv(), EnvConfigurationError);
    assert.throws(() => parseServerEnv({}), EnvConfigurationError);
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    resetServerEnvCache();
  }
});

test('parseServerEnv configures trustedProxy for Vercel vs untrusted environments', () => {
  assert.equal(parseServerEnv({}).network.trustedProxy, 'none');
  assert.equal(parseServerEnv({ VERCEL: '1' }).network.trustedProxy, 'vercel');
  assert.equal(
    parseServerEnv({ VERCEL: '1', UNISAVE_TRUSTED_PROXY: 'none' }).network.trustedProxy,
    'none'
  );
  assert.equal(
    parseServerEnv({ UNISAVE_TRUSTED_PROXY: 'vercel' }).network.trustedProxy,
    'vercel'
  );
  assert.throws(() => parseServerEnv({ UNISAVE_TRUSTED_PROXY: 'cloudflare' }), EnvConfigurationError);
});

test('parseServerEnv validates Milestone 3A stream/timeout defaults and requires Redis in production', () => {
  const defaults = parseServerEnv({});
  assert.equal(defaults.limits.maxConcurrentStreamsPerInstance, 12);
  assert.equal(defaults.limits.maxConcurrentStreamsPerClient, 3);
  assert.equal(defaults.limits.streamLeaseTtlSeconds, 330);
  assert.equal(defaults.limits.downloadTicketTtlSeconds, 120);
  assert.equal(defaults.network.streamIdleTimeoutMs, 20000);
  assert.equal(defaults.network.streamMaxDurationMs, 270000);
  assert.equal(defaults.network.executionBudgetMs, 300000);
  assert.equal(defaults.network.redisTimeoutMs, 3000);

  // Out-of-bounds stream/timeout configs rejected
  assert.throws(
    () => parseServerEnv({ UNISAVE_MAX_CONCURRENT_STREAMS_PER_INSTANCE: '0' }),
    EnvConfigurationError
  );
  assert.throws(
    () => parseServerEnv({ UNISAVE_MAX_CONCURRENT_STREAMS_PER_CLIENT: '25' }),
    EnvConfigurationError
  );
  assert.throws(
    () => parseServerEnv({ UNISAVE_STREAM_LEASE_TTL_SECONDS: '10' }),
    EnvConfigurationError
  );
  assert.throws(
    () => parseServerEnv({ UNISAVE_STREAM_IDLE_TIMEOUT_MS: '500' }),
    EnvConfigurationError
  );
  assert.throws(
    () =>
      parseServerEnv({
        UNISAVE_STREAM_MAX_DURATION_MS: '350000',
        UNISAVE_EXECUTION_BUDGET_MS: '300000',
      }),
    EnvConfigurationError
  );
  assert.throws(
    () => parseServerEnv({ UNISAVE_REDIS_TIMEOUT_MS: '100' }),
    EnvConfigurationError
  );

  // L-1: Lease TTL must cover max stream duration
  assert.throws(
    () =>
      parseServerEnv({
        UNISAVE_STREAM_LEASE_TTL_SECONDS: '60',
        UNISAVE_STREAM_MAX_DURATION_MS: '180000',
      }),
    EnvConfigurationError
  );
  assert.throws(
    () =>
      parseServerEnv({
        NODE_ENV: 'production',
        UPSTASH_REDIS_REST_URL: 'https://redis.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 'secret-token',
        UNISAVE_STREAM_LEASE_TTL_SECONDS: '60',
        UNISAVE_STREAM_MAX_DURATION_MS: '180000',
      }),
    EnvConfigurationError
  );

  // Missing Redis credentials in production must fail configuration parsing
  assert.throws(() => parseServerEnv({ NODE_ENV: 'production' }), EnvConfigurationError);
});
