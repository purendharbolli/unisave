import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parseServerEnv } from '../env';
import {
  handleCreateDownloadTicketRequest,
  handleDownloadRequest,
  type DownloadHandlerDependencies,
} from '../download-service';
import { InMemoryDownloadTicketStore } from '../download-ticket';
import {
  InMemorySlidingWindowRateLimiter,
  InMemoryStreamLeaseLimiter,
} from '../rate-limit';
import { pinnedHttpFetch, type ValidatedRemoteTarget } from '../url-security';
import { ApiErrorResponseSchema, DownloadTicketResponseSchema } from '../contracts';

function makeValidMp4Header(size = 24): Uint8Array {
  const buf = new Uint8Array(size);
  buf[3] = 16;
  buf.set(Buffer.from('ftypisom', 'ascii'), 4);
  return buf;
}

function makeTicketPost(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost/api/download/ticket', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function makeDownloadGet(
  downloadUrl: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal
): Request {
  return new Request(`http://localhost${downloadUrl}`, {
    method: 'GET',
    headers,
    signal,
  });
}

test('E2E local HTTP server: ticket -> >5MB pinned MP4 download, header stripping, safe attachment filename, and one-time replay block', async () => {
  const totalBytes = 5 * 1024 * 1024 + 128; // > 5 MB (> 4.5 MB Vercel buffered limit)
  const validPrefix = makeValidMp4Header(1024);
  let capturedUpstreamHeaders: http.IncomingHttpHeaders | undefined;

  const server = http.createServer((req, res) => {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    capturedUpstreamHeaders = req.headers;

    if (req.url === '/redirect-video') {
      res.writeHead(302, { location: '/media/final-asset' });
      res.end();
      return;
    }

    if (req.url === '/media/final-asset') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': String(totalBytes),
          'content-disposition': 'inline; filename="../../evil\\path;clip?.mp4"; filename*=UTF-8\'\'evil%0D%0Aclip.mp4',
        });
        res.end();
        return;
      }

      if (req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': String(totalBytes),
          'content-disposition': 'inline; filename="../../evil\\path;clip?.mp4"; filename*=UTF-8\'\'evil%0D%0Aclip.mp4',
        });
        res.write(validPrefix);
        // Stream remaining ~5MB in 512 KB chunks without buffering
        let remaining = totalBytes - validPrefix.byteLength;
        const chunk = Buffer.alloc(512 * 1024, 0x3c);
        const pump = () => {
          while (remaining > 0) {
            const slice = remaining >= chunk.byteLength ? chunk : chunk.subarray(0, remaining);
            remaining -= slice.byteLength;
            if (!res.write(slice)) {
              res.once('drain', pump);
              return;
            }
          }
          res.end();
        };
        pump();
        return;
      }
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;

  try {
    const config = parseServerEnv({
      NODE_ENV: 'test',
      UNISAVE_ALLOWED_PORTS: String(port),
      UNISAVE_MAX_INPUT_SIZE_MB: '10',
      UNISAVE_FETCH_TIMEOUT_MS: '3000',
      UNISAVE_STREAM_IDLE_TIMEOUT_MS: '3000',
      UNISAVE_STREAM_MAX_DURATION_MS: '10000',
      VERCEL: '1',
    });

    const rateLimiter = new InMemorySlidingWindowRateLimiter({ maxRequests: 20, windowMs: 60_000 });
    const leaseLimiter = new InMemoryStreamLeaseLimiter({ maxConcurrent: 2, leaseTtlMs: 30_000 });
    const ticketStore = new InMemoryDownloadTicketStore({ ttlSeconds: 120 });

    const deps: DownloadHandlerDependencies = {
      config,
      rateLimiter,
      leaseLimiter,
      ticketStore,
      fetchOptions: {
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 as const }],
        fetchFn: (input: string, init: RequestInit, target: ValidatedRemoteTarget) => {
          assert.equal(target.pinnedAddress.address, '93.184.216.34');
          return pinnedHttpFetch(input, init, {
            ...target,
            pinnedAddress: { address: '127.0.0.1', family: 4 },
          });
        },
      },
    };

    // 1. Issue opaque ticket
    const ticketRes = await handleCreateDownloadTicketRequest(
      makeTicketPost(
        { url: `http://cdn-local.invalid:${port}/redirect-video`, formatId: 'direct-source' },
        { 'x-vercel-forwarded-for': '203.0.113.7' }
      ),
      deps
    );
    assert.equal(ticketRes.status, 201);
    const ticketJson = DownloadTicketResponseSchema.parse(await ticketRes.json());
    assert.equal(ticketJson.token.includes('cdn-local.invalid'), false);
    assert.equal(ticketJson.expiresInSeconds, 120);

    // 2. Wrong client identity is rejected (403)
    const wrongClientRes = await handleDownloadRequest(
      makeDownloadGet(ticketJson.downloadUrl, { 'x-vercel-forwarded-for': '203.0.113.88' }),
      deps
    );
    assert.equal(wrongClientRes.status, 403);
    assert.equal(leaseLimiter.getActiveCount('ip:203.0.113.88'), 0);

    // 3. Valid client streams entire >5MB file with dangerous headers stripped
    const dlRes = await handleDownloadRequest(
      makeDownloadGet(ticketJson.downloadUrl, {
        'x-vercel-forwarded-for': '203.0.113.7',
        cookie: 'session=top-secret',
        authorization: 'Bearer user-secret',
        range: 'bytes=0-100',
        'x-custom-leak': 'nope',
      }),
      deps
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-type'), 'video/mp4');
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(dlRes.headers.get('accept-ranges'), 'none');
    const disp = dlRes.headers.get('content-disposition') ?? '';
    assert.ok(disp.startsWith('attachment; '));
    assert.equal(disp.includes('..'), false);
    assert.equal(disp.includes('\r'), false);
    assert.equal(disp.includes('\n'), false);

    // Sensitive client headers & Range were NOT sent upstream, while Accept-Encoding: identity WAS sent
    assert.equal(capturedUpstreamHeaders?.cookie, undefined);
    assert.equal(capturedUpstreamHeaders?.authorization, undefined);
    assert.equal(capturedUpstreamHeaders?.range, undefined);
    assert.equal(capturedUpstreamHeaders?.['x-custom-leak'], undefined);
    assert.equal(capturedUpstreamHeaders?.['accept-encoding'], 'identity');
    assert.equal(dlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(ticketRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(wrongClientRes.headers.get('referrer-policy'), 'no-referrer');

    const downloaded = new Uint8Array(await dlRes.arrayBuffer());
    assert.equal(downloaded.byteLength, totalBytes);
    assert.deepEqual(downloaded.subarray(0, validPrefix.byteLength), validPrefix);
    assert.equal(downloaded[totalBytes - 1], 0x3c);

    // Lease released after stream completion
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(leaseLimiter.getActiveCount('ip:203.0.113.7'), 0);

    // 4. Ticket replay fails (one-time consumption)
    const replayRes = await handleDownloadRequest(
      makeDownloadGet(ticketJson.downloadUrl, { 'x-vercel-forwarded-for': '203.0.113.7' }),
      deps
    );
    assert.equal(replayRes.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('download rejects HTML disguised as MP4, SSRF redirects, chunked >maxBytes overflow, timeouts, and releases leases on client disconnect', async () => {
  let socketClosedOnDisconnect = false;
  let disconnectTimer: ReturnType<typeof setInterval> | undefined;

  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '1024' });
      res.end();
      return;
    }

    if (req.url === '/html-disguised.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.end('<!DOCTYPE html><html><body>Not a video</body></html>');
      return;
    }

    if (req.url === '/ssrf-redirect.mp4') {
      res.writeHead(302, { location: 'http://127.0.0.1/admin' });
      res.end();
      return;
    }

    if (req.url === '/chunked-overflow.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'transfer-encoding': 'chunked' });
      res.write(makeValidMp4Header(2048));
      setTimeout(() => {
        if (!res.writableEnded && !res.destroyed) {
          res.write(Buffer.alloc(2 * 1024 * 1024, 0x44));
          res.end();
        }
      }, 15);
      return;
    }

    if (req.url === '/disconnect-me.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.write(makeValidMp4Header(2048));
      req.on('close', () => {
        socketClosedOnDisconnect = true;
        if (disconnectTimer) clearInterval(disconnectTimer);
      });
      disconnectTimer = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) {
          res.write(Buffer.alloc(1024, 0x22));
        }
      }, 20);
      return;
    }

    if (req.url === '/stall-midstream.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.write(makeValidMp4Header(2048));
      // Stalls indefinitely after initial prefix
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;

  try {
    const config = parseServerEnv({
      NODE_ENV: 'test',
      UNISAVE_ALLOWED_PORTS: String(port),
      UNISAVE_MAX_INPUT_SIZE_MB: '1', // 1 MB limit
      UNISAVE_FETCH_TIMEOUT_MS: '2000',
      UNISAVE_STREAM_IDLE_TIMEOUT_MS: '1000',
    });
    const leaseLimiter = new InMemoryStreamLeaseLimiter({ maxConcurrent: 1, leaseTtlMs: 30_000 });
    const ticketStore = new InMemoryDownloadTicketStore({ ttlSeconds: 120 });

    const issueAndGet = async (path: string, extra: Partial<DownloadHandlerDependencies> = {}) => {
      const rateLimiter = new InMemorySlidingWindowRateLimiter({ maxRequests: 50, windowMs: 60_000 });
      const baseDeps: DownloadHandlerDependencies = {
        config,
        rateLimiter,
        leaseLimiter,
        ticketStore,
        fetchOptions: {
          dnsResolver: async (host) => {
            if (host === '127.0.0.1') return [{ address: '127.0.0.1', family: 4 }];
            return [{ address: '93.184.216.34', family: 4 }];
          },
          fetchFn: (input, init, target) =>
            pinnedHttpFetch(input, init, { ...target, pinnedAddress: { address: '127.0.0.1', family: 4 } }),
        },
        ...extra,
      };
      const tRes = await handleCreateDownloadTicketRequest(
        makeTicketPost({ url: `http://cdn-test.invalid:${port}${path}`, formatId: 'direct-source' }),
        baseDeps
      );
      assert.equal(tRes.status, 201);
      const t = DownloadTicketResponseSchema.parse(await tRes.json());
      return { tokenUrl: t.downloadUrl, deps: baseDeps };
    };

    // 1. HTML disguised as MP4 -> 415 and lease released
    const htmlCase = await issueAndGet('/html-disguised.mp4');
    const htmlDl = await handleDownloadRequest(makeDownloadGet(htmlCase.tokenUrl), htmlCase.deps);
    assert.equal(htmlDl.status, 415);
    assert.equal(leaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);

    // 2. Redirect to 127.0.0.1 SSRF target blocked with 403 and lease released
    const ssrfCase = await issueAndGet('/ssrf-redirect.mp4');
    const ssrfDl = await handleDownloadRequest(makeDownloadGet(ssrfCase.tokenUrl), ssrfCase.deps);
    assert.equal(ssrfDl.status, 403);
    assert.equal(leaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);

    // 3. Chunked stream > 1 MB aborts mid-transfer and releases lease
    const overCase = await issueAndGet('/chunked-overflow.mp4');
    const overDl = await handleDownloadRequest(makeDownloadGet(overCase.tokenUrl), overCase.deps);
    assert.equal(overDl.status, 200);
    await assert.rejects(() => overDl.arrayBuffer());
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(leaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);

    // 4. Client disconnect destroys socket and releases lease cleanly
    const discCase = await issueAndGet('/disconnect-me.mp4');
    const ac = new AbortController();
    const discDl = await handleDownloadRequest(
      makeDownloadGet(discCase.tokenUrl, {}, ac.signal),
      discCase.deps
    );
    assert.equal(discDl.status, 200);
    const reader = discDl.body!.getReader();
    const firstRead = await reader.read();
    assert.equal(firstRead.done, false);
    ac.abort();
    await assert.rejects(() => reader.read());
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(socketClosedOnDisconnect, true);
    assert.equal(leaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);

    // 5. Upstream idle timeout mid-stream aborts stream and releases lease
    const stallCase = await issueAndGet('/stall-midstream.mp4', {
      fetchOptions: {
        idleTimeoutMs: 60,
        bodyTimeoutMs: 500,
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchFn: (input, init, target) =>
          pinnedHttpFetch(input, init, { ...target, pinnedAddress: { address: '127.0.0.1', family: 4 } }),
      },
    });
    const stallDl = await handleDownloadRequest(makeDownloadGet(stallCase.tokenUrl), stallCase.deps);
    assert.equal(stallDl.status, 200);
    await assert.rejects(() => stallDl.arrayBuffer());
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(leaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);

    // 6. Misleading small Content-Length (HEAD=1024, GET claims 100 bytes but streams 2 MB) aborts mid-transfer & releases lease
    const spoofCase = await issueAndGet('/chunked-overflow.mp4', {
      fetchOptions: {
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchFn: async (input, init, target) => {
          if ((init.method ?? '').toUpperCase() === 'HEAD') {
            return new Response(null, {
              status: 200,
              headers: { 'content-type': 'video/mp4', 'content-length': '1024' },
            });
          }
          const prefixChunk = makeValidMp4Header(2048);
          const overflowChunk = new Uint8Array(1.5 * 1024 * 1024).fill(0x55);
          let step = 0;
          return new Response(
            new ReadableStream({
              pull(c) {
                if (step === 0) {
                  step = 1;
                  c.enqueue(prefixChunk);
                } else {
                  c.enqueue(overflowChunk);
                  c.close();
                }
              },
            }),
            {
              status: 200,
              headers: { 'content-type': 'video/mp4', 'content-length': '100' }, // Misleading small CL
            }
          );
        },
      },
    });
    const spoofDl = await handleDownloadRequest(makeDownloadGet(spoofCase.tokenUrl), spoofCase.deps);
    assert.equal(spoofDl.status, 200);
    await assert.rejects(() => spoofDl.arrayBuffer());
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(leaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);
  } finally {
    if (disconnectTimer) clearInterval(disconnectTimer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('restricted social URLs and missing production Redis config fail closed with sanitized logs', async () => {
  const logs: Array<{ event: string; requestId: string; errorType: string }> = [];
  const baseConfig = parseServerEnv({ NODE_ENV: 'test' });

  // Restricted social platform -> 403 zero outbound
  const socialRes = await handleCreateDownloadTicketRequest(
    makeTicketPost({ url: 'https://www.youtube.com/watch?v=123', formatId: 'direct-source' }),
    {
      config: baseConfig,
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 10 }),
      ticketStore: new InMemoryDownloadTicketStore(),
      fetchOptions: {
        fetchFn: async () => {
          throw new Error('must never touch network for restricted platform');
        },
      },
    }
  );
  assert.equal(socialRes.status, 403);

  // Production without Redis -> 503 on both ticket and download endpoints
  const prodNoRedis = { ...baseConfig, nodeEnv: 'production' as const, services: {} };
  const prodTicketRes = await handleCreateDownloadTicketRequest(
    makeTicketPost({ url: 'https://cdn.example.com/a.mp4', formatId: 'direct-source' }),
    { config: prodNoRedis, logger: (e) => logs.push(e) }
  );
  assert.equal(prodTicketRes.status, 503);
  assert.equal(ApiErrorResponseSchema.parse(await prodTicketRes.json()).error.code, 'SERVICE_UNAVAILABLE');

  const prodDlRes = await handleDownloadRequest(makeDownloadGet('/api/download?token=tok_' + 'a'.repeat(43)), {
    config: prodNoRedis,
    logger: (e) => logs.push(e),
  });
  assert.equal(prodDlRes.status, 503);
  assert.equal(prodDlRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(prodTicketRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(ApiErrorResponseSchema.parse(await prodDlRes.json()).error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(logs.length, 2);
});

test('M-1, M-3, L-2 & regression: Content-Encoding rejection, Referrer-Policy, concurrent replay, lease exhaustion, and zero token/URL log leakage', async () => {
  const logs: Array<{ event: string; requestId: string; errorType: string }> = [];
  const baseConfig = parseServerEnv({
    NODE_ENV: 'test',
    UNISAVE_FETCH_TIMEOUT_MS: '2000',
    UNISAVE_STREAM_IDLE_TIMEOUT_MS: '2000',
  });
  const ticketStore = new InMemoryDownloadTicketStore({ ttlSeconds: 120 });

  // 1. Reject gzip, deflate, and br Content-Encoding before headers and cancel upstream body
  for (const encoding of ['gzip', 'deflate', 'br']) {
    let bodyCancelled = false;
    const deps: DownloadHandlerDependencies = {
      config: baseConfig,
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 20 }),
      leaseLimiter: new InMemoryStreamLeaseLimiter({ maxConcurrent: 2, leaseTtlMs: 30_000 }),
      ticketStore,
      logger: (e) => logs.push(e),
      fetchOptions: {
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchFn: async (_input, init) => {
          if ((init.method ?? '').toUpperCase() === 'HEAD') {
            return new Response(null, { status: 200, headers: { 'content-type': 'video/mp4' } });
          }
          assert.equal(new Headers(init.headers).get('accept-encoding'), 'identity');
          return new Response(
            new ReadableStream({
              cancel() {
                bodyCancelled = true;
              },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'video/mp4',
                'content-encoding': encoding,
              },
            }
          );
        },
      },
    };

    const tRes = await handleCreateDownloadTicketRequest(
      makeTicketPost({ url: 'https://cdn.example.com/compressed.mp4?secret_q=1', formatId: 'direct-source' }),
      deps
    );
    assert.equal(tRes.status, 201);
    const tJson = DownloadTicketResponseSchema.parse(await tRes.json());
    const dlRes = await handleDownloadRequest(makeDownloadGet(tJson.downloadUrl), deps);
    assert.equal(dlRes.status, 415);
    assert.equal(dlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(bodyCancelled, true);
  }

  // 2. Allow 'identity' Content-Encoding cleanly
  const identityDeps: DownloadHandlerDependencies = {
    config: baseConfig,
    rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 20 }),
    leaseLimiter: new InMemoryStreamLeaseLimiter({ maxConcurrent: 1, leaseTtlMs: 30_000 }),
    ticketStore,
    logger: (e) => logs.push(e),
    fetchOptions: {
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: async (_input, init) => {
        if ((init.method ?? '').toUpperCase() === 'HEAD') {
          return new Response(null, { status: 200, headers: { 'content-type': 'video/mp4' } });
        }
        return new Response(Buffer.from(makeValidMp4Header(32)), {
          status: 200,
          headers: { 'content-type': 'video/mp4', 'content-encoding': 'identity' },
        });
      },
    },
  };
  const idTicketRes = await handleCreateDownloadTicketRequest(
    makeTicketPost({ url: 'https://cdn.example.com/identity.mp4', formatId: 'direct-source' }),
    identityDeps
  );
  const idTicket = DownloadTicketResponseSchema.parse(await idTicketRes.json());
  const idDl = await handleDownloadRequest(makeDownloadGet(idTicket.downloadUrl), identityDeps);
  assert.equal(idDl.status, 200);
  await idDl.arrayBuffer();

  // 3. Concurrent ticket replay race through handleDownloadRequest -> 1 succeeds (200), 1 fails (404)
  const raceDeps: DownloadHandlerDependencies = {
    config: baseConfig,
    rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 20 }),
    leaseLimiter: new InMemoryStreamLeaseLimiter({ maxConcurrent: 4, leaseTtlMs: 30_000 }),
    ticketStore,
    logger: (e) => logs.push(e),
    fetchOptions: {
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: async (_input, init) => {
        if ((init.method ?? '').toUpperCase() === 'HEAD') {
          return new Response(null, { status: 200, headers: { 'content-type': 'video/mp4' } });
        }
        return new Response(Buffer.from(makeValidMp4Header(32)), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      },
    },
  };
  const raceTicket = DownloadTicketResponseSchema.parse(
    await (
      await handleCreateDownloadTicketRequest(
        makeTicketPost({ url: 'https://cdn.example.com/race-dl.mp4', formatId: 'direct-source' }),
        raceDeps
      )
    ).json()
  );
  const [raceA, raceB] = await Promise.all([
    handleDownloadRequest(makeDownloadGet(raceTicket.downloadUrl), raceDeps),
    handleDownloadRequest(makeDownloadGet(raceTicket.downloadUrl), raceDeps),
  ]);
  const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 404]);
  await raceA.body?.cancel().catch(() => {});
  await raceB.body?.cancel().catch(() => {});

  // 4. Lease exhaustion (maxConcurrent: 1) rejects 2nd concurrent download with 429 + Referrer-Policy
  const sharedLeaseLimiter = new InMemoryStreamLeaseLimiter({ maxConcurrent: 1, leaseTtlMs: 30_000 });
  const holdAc = new AbortController();
  const exhaustDeps: DownloadHandlerDependencies = {
    config: baseConfig,
    rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 20 }),
    leaseLimiter: sharedLeaseLimiter,
    ticketStore,
    logger: (e) => logs.push(e),
    fetchOptions: {
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: async (_input, init) => {
        if ((init.method ?? '').toUpperCase() === 'HEAD') {
          return new Response(null, { status: 200, headers: { 'content-type': 'video/mp4' } });
        }
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(makeValidMp4Header(32));
              // stays open until cancelled
            },
          }),
          { status: 200, headers: { 'content-type': 'video/mp4' } }
        );
      },
    },
  };
  const tActive = DownloadTicketResponseSchema.parse(
    await (
      await handleCreateDownloadTicketRequest(
        makeTicketPost({ url: 'https://cdn.example.com/active.mp4?secret_token=xyz', formatId: 'direct-source' }),
        exhaustDeps
      )
    ).json()
  );
  const tSecond = DownloadTicketResponseSchema.parse(
    await (
      await handleCreateDownloadTicketRequest(
        makeTicketPost({ url: 'https://cdn.example.com/second.mp4?secret_token=xyz', formatId: 'direct-source' }),
        exhaustDeps
      )
    ).json()
  );

  const activeDl = await handleDownloadRequest(
    makeDownloadGet(tActive.downloadUrl, {}, holdAc.signal),
    exhaustDeps
  );
  assert.equal(activeDl.status, 200);

  const deniedDl = await handleDownloadRequest(makeDownloadGet(tSecond.downloadUrl), exhaustDeps);
  assert.equal(deniedDl.status, 429);
  assert.equal(deniedDl.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(sharedLeaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 1);

  holdAc.abort();
  await activeDl.body?.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sharedLeaseLimiter.getActiveCount('ip:untrusted-proxy-shared'), 0);

  // 5. Internal error logs must NEVER leak ticket token or canonical URL
  await handleDownloadRequest(makeDownloadGet(tActive.downloadUrl), {
    config: baseConfig,
    rateLimiter: {
      check: async () => {
        throw new Error(`Boom on ${tActive.token} https://cdn.example.com/active.mp4?secret_token=xyz`);
      },
    },
    logger: (e) => logs.push(e),
  });

  const serializedLogs = JSON.stringify(logs);
  assert.equal(serializedLogs.includes('tok_'), false);
  assert.equal(serializedLogs.includes('cdn.example.com'), false);
  assert.equal(serializedLogs.includes('secret_token'), false);
  assert.equal(serializedLogs.includes('secret_q'), false);
});
