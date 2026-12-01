import test from 'node:test';
import assert from 'node:assert/strict';
import { parseServerEnv } from '../env';
import {
  UpstashRedisDownloadTicketStore,
  InMemoryDownloadTicketStore,
  generateOpaqueDownloadToken,
  isValidOpaqueDownloadToken,
  getDownloadTicketStore,
  resetDownloadTicketStoreCache,
} from '../download-ticket';
import { RateLimitBackendError, type UpstashFetchFn } from '../rate-limit';

function createMockRedisTicketServer() {
  const hashes = new Map<string, { clientHash: string; payload: string; expiresAtMs?: number }>();
  const calls: Array<{ command: unknown[] }> = [];

  const fetchFn: UpstashFetchFn = async (_input, init) => {
    const command = JSON.parse(String(init.body)) as unknown[];
    calls.push({ command });
    const script = String(command[1]);
    const key = String(command[3]);

    if (script.includes('HSET')) {
      const clientHash = String(command[5]);
      const payload = String(command[6]);
      hashes.set(key, { clientHash, payload });
      return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    }

    // Consume script
    const expectedClientHash = String(command[4]);
    const entry = hashes.get(key);
    if (!entry) {
      return new Response(JSON.stringify({ result: [0, 'NOT_FOUND'] }), { status: 200 });
    }
    if (entry.clientHash !== expectedClientHash) {
      return new Response(JSON.stringify({ result: [0, 'CLIENT_MISMATCH'] }), { status: 200 });
    }
    hashes.delete(key);
    return new Response(JSON.stringify({ result: [1, entry.payload] }), { status: 200 });
  };

  return { hashes, calls, fetchFn };
}

test('opaque download tokens never leak URLs and enforce strict format validation', () => {
  const token = generateOpaqueDownloadToken();
  assert.ok(token.startsWith('tok_'));
  assert.equal(isValidOpaqueDownloadToken(token), true);
  assert.equal(isValidOpaqueDownloadToken('https://cdn.example.com/secret.mp4'), false);
  assert.equal(isValidOpaqueDownloadToken('tok_short'), false);
  assert.equal(isValidOpaqueDownloadToken('tok_' + '../etc/passwd'.repeat(4)), false);
});

test('UpstashRedisDownloadTicketStore enforces atomic one-time consumption, client binding, TTL expiry, and fail-closed errors', async () => {
  const mock = createMockRedisTicketServer();
  let fakeNow = 1_700_000_000_000;

  const store = new UpstashRedisDownloadTicketStore({
    restUrl: 'https://redis.example.upstash.io',
    restToken: 'secret-redis-token-999',
    ttlSeconds: 120,
    fetchFn: mock.fetchFn,
    nowFn: () => fakeNow,
  });

  const issued = await store.create(
    {
      canonicalUrl: 'https://cdn.example.com/private/asset.mp4?sig=abc',
      platformId: 'direct',
      formatId: 'direct-source',
      expectedMimeType: 'video/mp4',
      expectedExtension: 'mp4',
      filename: 'asset.mp4',
      contentLengthBytes: 2048,
    },
    'ip:203.0.113.10'
  );

  // Token does not encode source URL or query params
  assert.equal(issued.expiresInSeconds, 120);
  assert.equal(issued.token.includes('cdn.example.com'), false);
  assert.equal(issued.token.includes('sig=abc'), false);

  // Wrong client identity cannot consume ticket
  const wrongClient = await store.consume(issued.token, 'ip:203.0.113.99');
  assert.deepEqual(wrongClient, { status: 'client_mismatch' });

  // Correct client consumes ticket atomically once
  const firstConsume = await store.consume(issued.token, 'ip:203.0.113.10');
  assert.equal(firstConsume.status, 'ok');
  if (firstConsume.status === 'ok') {
    assert.equal(firstConsume.ticket.canonicalUrl, 'https://cdn.example.com/private/asset.mp4?sig=abc');
    assert.equal(firstConsume.ticket.expectedMimeType, 'video/mp4');
  }

  // Replay fails cleanly
  const replay = await store.consume(issued.token, 'ip:203.0.113.10');
  assert.deepEqual(replay, { status: 'not_found' });

  // Concurrent replay race: only 1 of 2 succeeds
  const issued2 = await store.create(
    {
      canonicalUrl: 'https://cdn.example.com/race.mp4',
      platformId: 'direct',
      formatId: 'direct-source',
      expectedMimeType: 'video/mp4',
      expectedExtension: 'mp4',
    },
    'ip:203.0.113.10'
  );
  const [c1, c2] = await Promise.all([
    store.consume(issued2.token, 'ip:203.0.113.10'),
    store.consume(issued2.token, 'ip:203.0.113.10'),
  ]);
  assert.equal([c1.status, c2.status].filter((s) => s === 'ok').length, 1);
  assert.equal([c1.status, c2.status].filter((s) => s === 'not_found').length, 1);

  // Expired ticket payload rejected even if still in store
  const issued3 = await store.create(
    {
      canonicalUrl: 'https://cdn.example.com/exp.mp4',
      platformId: 'direct',
      formatId: 'direct-source',
      expectedMimeType: 'video/mp4',
      expectedExtension: 'mp4',
    },
    'ip:203.0.113.10'
  );
  fakeNow += 121_000;
  const expiredConsume = await store.consume(issued3.token, 'ip:203.0.113.10');
  assert.deepEqual(expiredConsume, { status: 'not_found' });

  // Redis error fails closed without exposing token/URL
  const failingStore = new UpstashRedisDownloadTicketStore({
    restUrl: 'https://secret-host.upstash.io',
    restToken: 'secret-token-xyz',
    fetchFn: async () => new Response('Boom', { status: 500 }),
  });
  await assert.rejects(
    () =>
      failingStore.create(
        {
          canonicalUrl: 'https://cdn.example.com/video.mp4',
          platformId: 'direct',
          formatId: 'direct-source',
          expectedMimeType: 'video/mp4',
          expectedExtension: 'mp4',
        },
        'ip:1.1.1.1'
      ),
    (err: unknown) => {
      assert.ok(err instanceof RateLimitBackendError);
      assert.equal(err.message.includes('secret-host.upstash.io'), false);
      assert.equal(err.message.includes('secret-token-xyz'), false);
      return true;
    }
  );
});

test('InMemoryDownloadTicketStore and getDownloadTicketStore respect TTL bounds and fail closed in production without Redis', async () => {
  resetDownloadTicketStoreCache();
  let fakeNow = 50_000;
  const mem = new InMemoryDownloadTicketStore({
    ttlSeconds: 120,
    maxTickets: 2,
    nowFn: () => fakeNow,
  });

  const t1 = await mem.create(
    {
      canonicalUrl: 'https://cdn.example.com/1.mp4',
      platformId: 'direct',
      formatId: 'direct-source',
      expectedMimeType: 'video/mp4',
      expectedExtension: 'mp4',
    },
    'ip:1'
  );
  fakeNow += 121_000;
  assert.deepEqual(await mem.consume(t1.token, 'ip:1'), { status: 'not_found' });

  // Production without Redis throws RateLimitBackendError
  const devCfg = parseServerEnv({ NODE_ENV: 'development' });
  const prodNoRedis = { ...devCfg, nodeEnv: 'production' as const, services: {} };
  assert.throws(() => getDownloadTicketStore(prodNoRedis), RateLimitBackendError);
});
