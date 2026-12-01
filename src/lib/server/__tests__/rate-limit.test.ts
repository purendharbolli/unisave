import test from 'node:test';
import assert from 'node:assert/strict';
import { parseServerEnv } from '../env';
import {
  UpstashRedisRateLimiter,
  UpstashRedisStreamLeaseLimiter,
  InMemoryStreamLeaseLimiter,
  CompositeStreamLeaseLimiter,
  RateLimitBackendError,
  bindStreamLeaseToReadableStream,
  getRateLimiter,
  getStreamLeaseLimiter,
  resetRateLimiterCaches,
  type UpstashFetchFn,
} from '../rate-limit';

function createMockRedisServer() {
  const zsets = new Map<string, Map<string, number>>();
  const calls: Array<{ url: string; auth: string | null; command: unknown[] }> = [];

  const fetchFn: UpstashFetchFn = async (input, init) => {
    const auth = new Headers(init.headers).get('authorization');
    const command = JSON.parse(String(init.body)) as unknown[];
    calls.push({ url: input, auth, command });

    const op = command[0];
    assert.equal(op, 'EVAL');
    const script = String(command[1]);
    const key = String(command[3]);

    let zset = zsets.get(key);
    if (!zset) {
      zset = new Map<string, number>();
      zsets.set(key, zset);
    }

    // Sliding window Lua simulation
    if (script.includes('ZCARD') && script.includes('ZADD') && !script.includes('leaseId')) {
      const now = Number(command[4]);
      const window = Number(command[5]);
      const limit = Number(command[6]);
      const member = String(command[7]);
      const cutoff = now - window;

      zset.forEach((score, m) => {
        if (score <= cutoff) zset.delete(m);
      });

      if (zset.size >= limit) {
        const scores = Array.from(zset.values()).sort((a, b) => a - b);
        const oldestScore = scores[0] ?? now;
        return new Response(
          JSON.stringify({ result: [0, limit, 0, oldestScore + window] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      zset.set(member, now);
      const scores = Array.from(zset.values()).sort((a, b) => a - b);
      const oldestScore = scores[0] ?? now;
      const remaining = Math.max(0, limit - zset.size);
      return new Response(
        JSON.stringify({ result: [1, limit, remaining, oldestScore + window] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // Lease acquire Lua simulation
    if (script.includes('maxConcurrent')) {
      const now = Number(command[4]);
      const ttlMs = Number(command[5]);
      const maxConcurrent = Number(command[6]);
      const leaseId = String(command[7]);

      zset.forEach((exp, m) => {
        if (exp <= now) zset.delete(m);
      });

      if (zset.size >= maxConcurrent) {
        const expiries = Array.from(zset.values()).sort((a, b) => a - b);
        return new Response(
          JSON.stringify({ result: [0, zset.size, maxConcurrent, expiries[0] ?? now + ttlMs] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      const expiresAt = now + ttlMs;
      zset.set(leaseId, expiresAt);
      return new Response(
        JSON.stringify({ result: [1, zset.size, maxConcurrent, expiresAt] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // Lease release Lua simulation
    const now = Number(command[4]);
    const leaseId = String(command[5]);
    zset.forEach((exp, m) => {
      if (exp <= now) zset.delete(m);
    });
    const removed = zset.delete(leaseId) ? 1 : 0;
    if (zset.size === 0) zsets.delete(key);
    return new Response(JSON.stringify({ result: removed }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  return { zsets, calls, fetchFn };
}

test('UpstashRedisRateLimiter enforces atomic sliding window, namespace separation, and reset counts', async () => {
  const mock = createMockRedisServer();
  let fakeNow = 1_700_000_000_000;
  let seq = 0;

  const inspectLimiter = new UpstashRedisRateLimiter({
    restUrl: 'https://test-redis.upstash.io/',
    restToken: 'super-secret-upstash-token',
    namespace: 'inspect',
    maxRequests: 2,
    windowMs: 60_000,
    fetchFn: mock.fetchFn,
    nowFn: () => fakeNow,
    uuidFn: () => `u-${++seq}`,
  });

  const downloadLimiter = new UpstashRedisRateLimiter({
    restUrl: 'https://test-redis.upstash.io/',
    restToken: 'super-secret-upstash-token',
    namespace: 'download',
    maxRequests: 2,
    windowMs: 60_000,
    fetchFn: mock.fetchFn,
    nowFn: () => fakeNow,
    uuidFn: () => `u-${++seq}`,
  });

  const r1 = await inspectLimiter.check('ip:203.0.113.10');
  assert.deepEqual(r1, {
    allowed: true,
    limit: 2,
    remaining: 1,
    resetAtMs: fakeNow + 60_000,
  });

  fakeNow += 1_000;
  const r2 = await inspectLimiter.check('ip:203.0.113.10');
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r2.resetAtMs, 1_700_000_060_000);

  // Blocked on 3rd hit within window; blocked attempt does not push resetAt forward
  fakeNow += 500;
  const r3 = await inspectLimiter.check('ip:203.0.113.10');
  assert.equal(r3.allowed, false);
  assert.equal(r3.remaining, 0);
  assert.equal(r3.resetAtMs, 1_700_000_060_000);

  // Separate namespace ('download') still has independent full quota
  const d1 = await downloadLimiter.check('ip:203.0.113.10');
  assert.equal(d1.allowed, true);
  assert.equal(d1.remaining, 1);

  // Advance past window -> inspect recovers automatically
  fakeNow += 60_000;
  const r4 = await inspectLimiter.check('ip:203.0.113.10');
  assert.equal(r4.allowed, true);
  assert.equal(r4.remaining, 1);

  // Verify auth header & zero raw client IP in Redis keys
  assert.equal(mock.calls[0].auth, 'Bearer super-secret-upstash-token');
  assert.ok(String(mock.calls[0].command[3]).startsWith('unisave:rl:inspect:'));
  assert.ok(String(mock.calls[3].command[3]).startsWith('unisave:rl:download:'));
  assert.equal(String(mock.calls[0].command[3]).includes('203.0.113.10'), false);
});

test('UpstashRedisRateLimiter fails closed on HTTP errors, command errors, and timeouts without leaking credentials', async () => {
  const secretToken = 'upstash_secret_credential_12345';
  const secretUrl = 'https://private-redis-instance.upstash.io';

  // 1. HTTP 500
  const errLimiter = new UpstashRedisRateLimiter({
    restUrl: secretUrl,
    restToken: secretToken,
    namespace: 'inspect',
    maxRequests: 5,
    windowMs: 60_000,
    fetchFn: async () => new Response('Internal Server Error', { status: 500 }),
  });

  await assert.rejects(
    () => errLimiter.check('ip:203.0.113.99'),
    (err: unknown) => {
      assert.ok(err instanceof RateLimitBackendError);
      assert.equal(err.message.includes(secretToken), false);
      assert.equal(err.message.includes(secretUrl), false);
      assert.equal(err.message.includes('203.0.113.99'), false);
      return true;
    }
  );

  // 2. Redis command error JSON payload
  const cmdErrLimiter = new UpstashRedisRateLimiter({
    restUrl: secretUrl,
    restToken: secretToken,
    namespace: 'inspect',
    maxRequests: 5,
    windowMs: 60_000,
    fetchFn: async () =>
      new Response(JSON.stringify({ error: 'ERR script error' }), { status: 200 }),
  });
  await assert.rejects(() => cmdErrLimiter.check('ip:203.0.113.99'), RateLimitBackendError);

  // 3. Strict request timeout
  const timeoutLimiter = new UpstashRedisRateLimiter({
    restUrl: secretUrl,
    restToken: secretToken,
    namespace: 'inspect',
    maxRequests: 5,
    windowMs: 60_000,
    timeoutMs: 100,
    fetchFn: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }),
  });
  await assert.rejects(() => timeoutLimiter.check('ip:203.0.113.99'), RateLimitBackendError);
});

test('production rate limiter and lease factories never silently fall back to memory', () => {
  resetRateLimiterCaches();
  const baseDevConfig = parseServerEnv({ NODE_ENV: 'development' });
  const syntheticProdWithoutRedis = {
    ...baseDevConfig,
    nodeEnv: 'production' as const,
    services: {},
  };

  assert.throws(
    () => getRateLimiter('inspect', syntheticProdWithoutRedis),
    RateLimitBackendError
  );
  assert.throws(
    () => getRateLimiter('download', syntheticProdWithoutRedis),
    RateLimitBackendError
  );
  assert.throws(
    () => getStreamLeaseLimiter(syntheticProdWithoutRedis),
    RateLimitBackendError
  );
});

test('stream concurrency leases enforce atomic caps, expiry recovery, and double-release prevention', async () => {
  // 1. InMemoryStreamLeaseLimiter expiry & concurrency
  let fakeNow = 1_000_000;
  let idSeq = 0;
  const memLeases = new InMemoryStreamLeaseLimiter({
    maxConcurrent: 2,
    leaseTtlMs: 5_000,
    nowFn: () => fakeNow,
    uuidFn: () => `mem-${++idSeq}`,
  });

  const a1 = await memLeases.acquire('client-1');
  const a2 = await memLeases.acquire('client-1');
  const a3 = await memLeases.acquire('client-1');
  assert.equal(a1.allowed, true);
  assert.equal(a2.allowed, true);
  assert.equal(a3.allowed, false);
  assert.equal(a3.activeCount, 2);

  // Double-releasing a1 must be idempotent and only drop count from 2 -> 1 (not 0)
  await a1.lease!.release();
  await a1.lease!.release();
  assert.equal(memLeases.getActiveCount('client-1'), 1);

  // Advance past TTL so crashed a2 expires automatically
  fakeNow += 5_001;
  assert.equal(memLeases.getActiveCount('client-1'), 0);

  // 2. UpstashRedisStreamLeaseLimiter atomic Lua & single Redis call on double release
  const mock = createMockRedisServer();
  let redisNow = 2_000_000;
  let redisSeq = 0;
  const redisLeases = new UpstashRedisStreamLeaseLimiter({
    restUrl: 'https://test-redis.upstash.io',
    restToken: 'tok',
    maxConcurrent: 2,
    leaseTtlMs: 10_000,
    fetchFn: mock.fetchFn,
    nowFn: () => redisNow,
    uuidFn: () => `rlease-${++redisSeq}`,
  });

  const l1 = await redisLeases.acquire('ip:198.51.100.1');
  const l2 = await redisLeases.acquire('ip:198.51.100.1');
  const l3 = await redisLeases.acquire('ip:198.51.100.1');
  assert.equal(l1.allowed, true);
  assert.equal(l2.allowed, true);
  assert.equal(l3.allowed, false);
  assert.ok((l3.retryAfterMs ?? 0) > 0);

  const callsBeforeRelease = mock.calls.length;
  await Promise.all([l1.lease!.release(), l1.lease!.release()]);
  await l1.lease!.release();
  // Idempotent guard sends exactly 1 EVAL release command to Redis
  assert.equal(mock.calls.length, callsBeforeRelease + 1);

  // Next acquire succeeds because slot 1 was freed while slot 2 remains occupied
  const l4 = await redisLeases.acquire('ip:198.51.100.1');
  assert.equal(l4.allowed, true);
  assert.equal(l4.activeCount, 2);

  // Simulate crashed l2 & l4 expiring after TTL
  redisNow += 10_001;
  const l5 = await redisLeases.acquire('ip:198.51.100.1');
  assert.equal(l5.allowed, true);
  assert.equal(l5.activeCount, 1);
});

test('CompositeStreamLeaseLimiter rolls back instance slot if client acquisition fails or is denied', async () => {
  const instanceLimiter = new InMemoryStreamLeaseLimiter({ maxConcurrent: 2, leaseTtlMs: 5_000 });
  const clientDenyLimiter = new InMemoryStreamLeaseLimiter({ maxConcurrent: 1, leaseTtlMs: 5_000 });
  const composite = new CompositeStreamLeaseLimiter(instanceLimiter, clientDenyLimiter);

  const first = await composite.acquire('c1');
  assert.equal(first.allowed, true);
  assert.equal(instanceLimiter.getActiveCount('__instance__'), 1);

  // Second request for c1 is denied by client limit -> instance slot must NOT leak
  const denied = await composite.acquire('c1');
  assert.equal(denied.allowed, false);
  assert.equal(instanceLimiter.getActiveCount('__instance__'), 1);

  // Failing backend rolls back instance slot as well
  const failingComposite = new CompositeStreamLeaseLimiter(instanceLimiter, {
    acquire: async () => {
      throw new RateLimitBackendError('Redis unreachable');
    },
  });
  await assert.rejects(() => failingComposite.acquire('c2'), RateLimitBackendError);
  assert.equal(instanceLimiter.getActiveCount('__instance__'), 1);

  await first.lease!.release();
  assert.equal(instanceLimiter.getActiveCount('__instance__'), 0);
});

test('bindStreamLeaseToReadableStream releases lease on normal completion, error, cancel, and AbortSignal', async () => {
  const limiter = new InMemoryStreamLeaseLimiter({ maxConcurrent: 4, leaseTtlMs: 10_000 });

  // 1. Normal completion
  const l1 = await limiter.acquire('k');
  const s1 = bindStreamLeaseToReadableStream(
    new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3]));
        c.close();
      },
    }),
    l1.lease!
  );
  await new Response(s1).arrayBuffer();
  assert.equal(limiter.getActiveCount('k'), 0);

  // 2. Stream error
  const l2 = await limiter.acquire('k');
  const s2 = bindStreamLeaseToReadableStream(
    new ReadableStream({
      start(c) {
        c.error(new Error('upstream broke'));
      },
    }),
    l2.lease!
  );
  await assert.rejects(() => new Response(s2).arrayBuffer());
  assert.equal(limiter.getActiveCount('k'), 0);

  // 3. Downstream cancel()
  const l3 = await limiter.acquire('k');
  const s3 = bindStreamLeaseToReadableStream(
    new ReadableStream({
      pull() {
        // hangs waiting
      },
    }),
    l3.lease!
  );
  await s3.getReader().cancel('client closed tab');
  assert.equal(limiter.getActiveCount('k'), 0);

  // 4. External AbortSignal
  const l4 = await limiter.acquire('k');
  const ac = new AbortController();
  const s4 = bindStreamLeaseToReadableStream(
    new ReadableStream({
      pull() {
        // hangs waiting
      },
    }),
    l4.lease!,
    ac.signal
  );
  ac.abort();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(limiter.getActiveCount('k'), 0);
  await s4.cancel().catch(() => {});
});

test('L-2: pre-aborted AbortSignal errors wrapped stream with AbortError (not normal EOF) and releases lease once', async () => {
  let releaseCalls = 0;
  const manualLease = {
    leaseId: 'pre-abort-lease',
    expiresAtMs: Date.now() + 10_000,
    async release() {
      releaseCalls += 1;
    },
  };

  const ac = new AbortController();
  ac.abort();

  const wrapped = bindStreamLeaseToReadableStream(
    new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3]));
        c.close();
      },
    }),
    manualLease,
    ac.signal
  );

  await assert.rejects(
    () => wrapped.getReader().read(),
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(releaseCalls, 1);
});

test('L-3: InMemoryStreamLeaseLimiter bounds expired per-client entries while preserving active accounting', async () => {
  let fakeNow = 10_000;
  const boundedLimiter = new InMemoryStreamLeaseLimiter({
    maxConcurrent: 2,
    leaseTtlMs: 1_000,
    maxKeys: 3,
    nowFn: () => fakeNow,
  });

  await boundedLimiter.acquire('k1');
  await boundedLimiter.acquire('k2');
  await boundedLimiter.acquire('k3');
  assert.equal(boundedLimiter.keyCount, 3);

  // Expire k1..k3, then acquire k4 -> expired buckets pruned cleanly, active k4 preserved
  fakeNow += 1_500;
  const k4 = await boundedLimiter.acquire('k4');
  assert.equal(k4.allowed, true);
  assert.equal(boundedLimiter.keyCount, 1);
  assert.equal(boundedLimiter.getActiveCount('k4'), 1);

  // Active capacity >= maxKeys remains bounded
  await boundedLimiter.acquire('k5');
  await boundedLimiter.acquire('k6');
  await boundedLimiter.acquire('k7');
  assert.ok(boundedLimiter.keyCount <= 3);
  assert.equal(boundedLimiter.getActiveCount('k7'), 1);
});

test('L-4: token rotation rebuilds cached Redis rate limiters and stream lease limiters cleanly', async () => {
  resetRateLimiterCaches();

  const cfg1 = parseServerEnv({
    NODE_ENV: 'production',
    UPSTASH_REDIS_REST_URL: 'https://redis.example.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'token-v1',
  });
  const cfg2 = parseServerEnv({
    NODE_ENV: 'production',
    UPSTASH_REDIS_REST_URL: 'https://redis.example.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'token-v2',
  });

  const rl1 = getRateLimiter('inspect', cfg1);
  const rl1Again = getRateLimiter('inspect', cfg1);
  const rl2 = getRateLimiter('inspect', cfg2);
  assert.equal(rl1, rl1Again);
  assert.notEqual(rl1, rl2);

  const lease1 = getStreamLeaseLimiter(cfg1);
  const lease1Again = getStreamLeaseLimiter(cfg1);
  const lease2 = getStreamLeaseLimiter(cfg2);
  assert.equal(lease1, lease1Again);
  assert.notEqual(lease1, lease2);
});
