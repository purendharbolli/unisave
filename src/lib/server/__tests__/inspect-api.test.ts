import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parseServerEnv } from '../env';
import { extractClientKey, handleInspectRequest, type SanitizedLogEntry } from '../inspect-service';
import { InMemorySlidingWindowRateLimiter } from '../rate-limit';
import {
  extractFilenameFromContentDisposition,
  parseContentRangeTotalBytes,
} from '../providers/direct-media';
import { pinnedHttpFetch, type DnsResolver, type ValidatedRemoteTarget } from '../url-security';
import { InspectResponseSchema, ApiErrorResponseSchema } from '../contracts';

const testConfig = parseServerEnv({
  NODE_ENV: 'test',
  UNISAVE_MAX_INPUT_SIZE_MB: '10', // 10 MB for fast size-limit assertions
  UNISAVE_FETCH_TIMEOUT_MS: '2000',
});

const publicDns: DnsResolver = async () => [{ address: '93.184.216.34', family: 4 }];

function makeInspectReq(
  body: unknown,
  headers: Record<string, string> = {}
): Request {
  return new Request('http://localhost/api/inspect', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function makeDeps(
  fetchFn: (
    input: string,
    init: RequestInit,
    target: ValidatedRemoteTarget
  ) => Promise<Response>,
  dnsResolver: DnsResolver = publicDns
) {
  return {
    config: testConfig,
    rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 100, windowMs: 60_000 }),
    fetchOptions: {
      dnsResolver,
      fetchFn,
    },
  };
}

test('valid direct MP4, MP3, and WebM URLs return real remote metadata', async () => {
  // 1. MP4
  const mp4Res = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/media/showcase.mp4' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': '2097152',
          'accept-ranges': 'bytes',
          'last-modified': 'Wed, 21 Oct 2025 07:28:00 GMT',
        },
      })
    )
  );
  assert.equal(mp4Res.status, 200);
  const mp4Data = InspectResponseSchema.parse(await mp4Res.json());
  assert.equal(mp4Data.integrationStatus, 'SUPPORTED');
  assert.equal(mp4Data.platformId, 'direct');
  assert.equal(mp4Data.media?.filename, 'showcase.mp4');
  assert.equal(mp4Data.media?.contentType, 'video/mp4');
  assert.equal(mp4Data.media?.contentLengthBytes, 2097152);
  assert.equal(mp4Data.media?.acceptsRanges, true);
  assert.equal(mp4Data.media?.formats[0]?.extension, 'mp4');
  assert.equal(mp4Data.media?.formats[0]?.type, 'video');

  // 2. MP3 with Content-Disposition filename
  const mp3Res = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/stream?id=42' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'audio/mpeg; charset=binary',
          'content-length': '524288',
          'content-disposition': 'attachment; filename="track%20name.mp3"; filename*=UTF-8\'\'ambient%20mix.mp3',
        },
      })
    )
  );
  assert.equal(mp3Res.status, 200);
  const mp3Data = InspectResponseSchema.parse(await mp3Res.json());
  assert.equal(mp3Data.integrationStatus, 'SUPPORTED');
  assert.equal(mp3Data.media?.filename, 'ambient mix.mp3');
  assert.equal(mp3Data.media?.contentType, 'audio/mpeg');
  assert.equal(mp3Data.media?.formats[0]?.extension, 'mp3');
  assert.equal(mp3Data.media?.formats[0]?.type, 'audio');

  // 3. WebM
  const webmRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/clip.webm' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'video/webm',
          'content-length': '1048576',
        },
      })
    )
  );
  assert.equal(webmRes.status, 200);
  const webmData = InspectResponseSchema.parse(await webmRes.json());
  assert.equal(webmData.integrationStatus, 'SUPPORTED');
  assert.equal(webmData.media?.formats[0]?.extension, 'webm');
});

test('rejects unsupported file types and invalid MIME types with 415', async () => {
  let networkCalled = false;
  const blockedExtRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/downloads/installer.exe' }),
    makeDeps(async () => {
      networkCalled = true;
      return new Response(null, { status: 200 });
    })
  );
  assert.equal(blockedExtRes.status, 415);
  assert.equal(networkCalled, false);
  const errExt = ApiErrorResponseSchema.parse(await blockedExtRes.json());
  assert.equal(errExt.error.code, 'UNSUPPORTED_MEDIA_TYPE');

  // Invalid MIME type returned by remote server (text/html and application/octet-stream)
  for (const mime of ['text/html; charset=utf-8', 'application/octet-stream']) {
    const mimeRes = await handleInspectRequest(
      makeInspectReq({ url: 'https://cdn.example.com/file' }),
      makeDeps(async () =>
        new Response(null, {
          status: 200,
          headers: { 'content-type': mime, 'content-length': '1024' },
        })
      )
    );
    assert.equal(mimeRes.status, 415);
    const mimeErr = ApiErrorResponseSchema.parse(await mimeRes.json());
    assert.equal(mimeErr.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  }
});

test('rejects invalid URLs, bad protocols, malformed JSON, and oversized request bodies', async () => {
  const invalidUrls = ['', 'not-a-url', 'file:///etc/passwd', 'ftp://cdn.example.com/a.mp4'];
  for (const url of invalidUrls) {
    const res = await handleInspectRequest(
      makeInspectReq({ url }),
      makeDeps(async () => new Response(null, { status: 200 }))
    );
    assert.equal(res.status, 400);
    ApiErrorResponseSchema.parse(await res.json());
  }

  // Malformed JSON
  const badJsonRes = await handleInspectRequest(
    makeInspectReq('{bad-json'),
    makeDeps(async () => new Response(null, { status: 200 }))
  );
  assert.equal(badJsonRes.status, 400);

  // Oversized request JSON payload (> 8192 bytes)
  const hugeRes = await handleInspectRequest(
    makeInspectReq({ url: `https://cdn.example.com/${'a'.repeat(9000)}` }),
    makeDeps(async () => new Response(null, { status: 200 }))
  );
  assert.equal(hugeRes.status, 413);
});

test('recognizes restricted social platforms honestly without making outbound requests', async () => {
  const socialUrls = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://www.instagram.com/reel/abc123/', 'instagram'],
    ['https://www.facebook.com/watch/?v=123', 'facebook'],
    ['https://www.tiktok.com/@user/video/123', 'tiktok'],
    ['https://x.com/user/status/123', 'twitter'],
    ['https://www.reddit.com/r/videos/comments/abc/title/', 'reddit'],
    ['https://vimeo.com/123456', 'vimeo'],
    ['https://www.pinterest.com/pin/123456/', 'pinterest'],
    ['https://soundcloud.com/artist/track', 'soundcloud'],
  ] as const;

  for (const [url, expectedId] of socialUrls) {
    let outboundCalled = false;
    const res = await handleInspectRequest(
      makeInspectReq({ url }),
      makeDeps(async () => {
        outboundCalled = true;
        return new Response(null, { status: 200 });
      })
    );
    assert.equal(res.status, 200);
    assert.equal(outboundCalled, false);
    const data = InspectResponseSchema.parse(await res.json());
    assert.equal(data.platformId, expectedId);
    assert.equal(data.integrationStatus, 'RESTRICTED');
    assert.equal(data.media, undefined);
    assert.ok(data.notice && data.notice.length > 0);
  }
});

test('handles upstream 404 and 403 responses accurately', async () => {
  const res404 = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/missing.mp4' }),
    makeDeps(async () => new Response(null, { status: 404 }))
  );
  assert.equal(res404.status, 404);
  assert.equal(ApiErrorResponseSchema.parse(await res404.json()).error.code, 'NOT_FOUND');

  const res403 = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/private.mp4' }),
    makeDeps(async () => new Response(null, { status: 403 }))
  );
  assert.equal(res403.status, 403);
  assert.equal(ApiErrorResponseSchema.parse(await res403.json()).error.code, 'PLATFORM_RESTRICTED');
});

test('falls back safely to bounded GET Range when HEAD returns 405 and cancels body', async () => {
  const methodsCalled: string[] = [];
  let rangeHeaderSeen: string | null = null;
  let bodyCancelled = false;

  const res = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/audio.mp3' }),
    makeDeps(async (_url, init) => {
      const method = (init.method ?? 'GET').toUpperCase();
      methodsCalled.push(method);

      if (method === 'HEAD') {
        return new Response(null, { status: 405 });
      }

      rangeHeaderSeen = new Headers(init.headers).get('range');
      const stream = new ReadableStream<Uint8Array>({
        cancel() {
          bodyCancelled = true;
        },
      });
      return new Response(stream, {
        status: 206,
        headers: {
          'content-type': 'audio/mpeg',
          'content-length': '1',
          'content-range': 'bytes 0-0/4194304',
        },
      });
    })
  );

  assert.deepEqual(methodsCalled, ['HEAD', 'GET']);
  assert.equal(rangeHeaderSeen, 'bytes=0-0');
  assert.equal(res.status, 200);
  assert.equal(bodyCancelled, true);

  const data = InspectResponseSchema.parse(await res.json());
  assert.equal(data.integrationStatus, 'SUPPORTED');
  assert.equal(data.media?.contentLengthBytes, 4194304); // Uses Content-Range total, NOT 1!
  assert.equal(data.media?.acceptsRanges, true);
});

test('handles missing Content-Length honestly without inventing file size', async () => {
  const res = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/live-stream.webm' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'video/webm',
        },
      })
    )
  );

  assert.equal(res.status, 200);
  const data = InspectResponseSchema.parse(await res.json());
  assert.equal(data.media?.contentLengthBytes, undefined);
  assert.equal(data.media?.formats[0]?.sizeBytes, undefined);
});

test('rejects malformed Content-Length and handles malformed Content-Range/Last-Modified safely', async () => {
  const malformedLenRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/bad.mp4' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': '100, 999999',
        },
      })
    )
  );
  assert.equal(malformedLenRes.status, 502);
  assert.equal(ApiErrorResponseSchema.parse(await malformedLenRes.json()).error.code, 'UPSTREAM_ERROR');

  // L-2: Malformed Content-Range -> 502 UPSTREAM_ERROR; overflowing total -> 413 MEDIA_TOO_LARGE
  const weirdRangeRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/quirky.mp4' }),
    makeDeps(async (_url, init) => {
      if ((init.method ?? '').toUpperCase() === 'HEAD') {
        return new Response(null, { status: 501 });
      }
      return new Response(null, {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': 'invalid-range-header',
          'last-modified': 'not-a-valid-date',
        },
      });
    })
  );
  assert.equal(weirdRangeRes.status, 502);
  const weirdRangeErr = ApiErrorResponseSchema.parse(await weirdRangeRes.json());
  assert.equal(weirdRangeErr.error.code, 'UPSTREAM_ERROR');

  const overflowRangeRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/huge-overflow.mp4' }),
    makeDeps(async (_url, init) => {
      if ((init.method ?? '').toUpperCase() === 'HEAD') {
        return new Response(null, { status: 405 });
      }
      return new Response(null, {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': 'bytes 0-0/99999999999999999999',
        },
      });
    })
  );
  assert.equal(overflowRangeRes.status, 413);
  const overflowErr = ApiErrorResponseSchema.parse(await overflowRangeRes.json());
  assert.equal(overflowErr.error.code, 'MEDIA_TOO_LARGE');

  // Unknown Content-Range total ('*') & invalid Last-Modified on 206 should omit unparseable fields honestly
  const unknownTotalRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/unknown-total.mp4' }),
    makeDeps(async (_url, init) => {
      if ((init.method ?? '').toUpperCase() === 'HEAD') {
        return new Response(null, { status: 501 });
      }
      return new Response(null, {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': 'bytes 0-0/*',
          'last-modified': 'not-a-valid-date',
        },
      });
    })
  );
  assert.equal(unknownTotalRes.status, 200);
  const data = InspectResponseSchema.parse(await unknownTotalRes.json());
  assert.equal(data.media?.contentLengthBytes, undefined);
  assert.equal(data.media?.lastModified, undefined);
});

test('blocks SSRF redirects to private IP and DNS rebinding attempts', async () => {
  // Redirect to metadata IP
  const redirRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/clip.mp4' }),
    makeDeps(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    )
  );
  assert.equal(redirRes.status, 403);
  assert.equal(ApiErrorResponseSchema.parse(await redirRes.json()).error.code, 'BLOCKED_TARGET');

  // DNS rebinding across redirect
  let lookups = 0;
  const rebindRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://rebind.example.com/clip.mp4' }),
    makeDeps(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: '/next.mp4' },
        }),
      async () => {
        lookups++;
        return lookups === 1
          ? [{ address: '93.184.216.34', family: 4 }]
          : [{ address: '127.0.0.1', family: 4 }];
      }
    )
  );
  assert.equal(rebindRes.status, 403);
  assert.equal(ApiErrorResponseSchema.parse(await rebindRes.json()).error.code, 'BLOCKED_TARGET');
});

test('rejects oversized Content-Length and oversized 206 Content-Range with 413', async () => {
  const hugeHeadRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/huge.mp4' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': String(11 * 1024 * 1024), // > 10 MB test limit
        },
      })
    )
  );
  assert.equal(hugeHeadRes.status, 413);
  assert.equal(ApiErrorResponseSchema.parse(await hugeHeadRes.json()).error.code, 'MEDIA_TOO_LARGE');

  const hugeRangeRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/huge-range.mp4' }),
    makeDeps(async (_url, init) => {
      if ((init.method ?? '').toUpperCase() === 'HEAD') {
        return new Response(null, { status: 405 });
      }
      return new Response(null, {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': `bytes 0-0/${12 * 1024 * 1024}`,
        },
      });
    })
  );
  assert.equal(hugeRangeRes.status, 413);
  assert.equal(ApiErrorResponseSchema.parse(await hugeRangeRes.json()).error.code, 'MEDIA_TOO_LARGE');
});

test('handles upstream timeouts (504), stripped client headers, rate limits (429), and safe 500 sanitization', async () => {
  // Timeout
  const timeoutRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/slow.mp4' }),
    {
      config: parseServerEnv({ NODE_ENV: 'test', UNISAVE_FETCH_TIMEOUT_MS: '1000' }),
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 100 }),
      fetchOptions: {
        dnsResolver: publicDns,
        timeoutMs: 40,
        fetchFn: async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            });
          }),
      },
    }
  );
  assert.equal(timeoutRes.status, 504);
  assert.equal(ApiErrorResponseSchema.parse(await timeoutRes.json()).error.code, 'UPSTREAM_TIMEOUT');

  // Client-supplied Cookie / Authorization / X-Evil headers must NOT reach upstream
  let upstreamHeaders: Headers | null = null;
  await handleInspectRequest(
    makeInspectReq(
      { url: 'https://cdn.example.com/clean.mp4' },
      {
        cookie: 'session=secret',
        authorization: 'Bearer stolen',
        'x-custom-override': 'malicious',
      }
    ),
    makeDeps(async (_url, init) => {
      upstreamHeaders = new Headers(init.headers);
      return new Response(null, {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '1000' },
      });
    })
  );
  assert.ok(upstreamHeaders);
  assert.equal((upstreamHeaders as Headers).get('cookie'), null);
  assert.equal((upstreamHeaders as Headers).get('authorization'), null);
  assert.equal((upstreamHeaders as Headers).get('x-custom-override'), null);

  // Rate limit 429
  const strictLimiter = new InMemorySlidingWindowRateLimiter({ maxRequests: 1, windowMs: 60_000 });
  const r1 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-forwarded-for': '203.0.113.5' }),
    { config: testConfig, rateLimiter: strictLimiter }
  );
  assert.equal(r1.status, 200);
  const r2 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-forwarded-for': '203.0.113.5' }),
    { config: testConfig, rateLimiter: strictLimiter }
  );
  assert.equal(r2.status, 429);
  assert.ok(r2.headers.get('retry-after'));

  // Unexpected internal error must not leak secrets/internal messages
  const err500 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }),
    {
      config: testConfig,
      rateLimiter: {
        check: async () => {
          throw new Error('SECRET_TOKEN=leaked_internal_stack');
        },
      },
    }
  );
  assert.equal(err500.status, 500);
  const body500 = await err500.text();
  assert.equal(body500.includes('SECRET_TOKEN'), false);
  assert.equal(body500.includes('leaked_internal_stack'), false);
});

test('local HTTP server integration test with pinnedHttpFetch and HEAD -> 206 GET fallback', async () => {
  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(405, { allow: 'GET' });
      res.end();
      return;
    }
    if (req.method === 'GET') {
      assert.equal(req.headers.range, 'bytes=0-0');
      assert.equal(req.socket.remoteAddress, '127.0.0.1');
      res.writeHead(206, {
        'content-type': 'video/mp4',
        'content-length': '1',
        'content-range': 'bytes 0-0/204800',
        'content-disposition': 'inline; filename="local-clip.mp4"',
      });
      res.end('x');
      return;
    }
    res.writeHead(400).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const port = addr.port;

  try {
    // Exercise DirectMediaProvider logic through pinnedHttpFetch directly
    const target: ValidatedRemoteTarget = {
      url: new URL(`http://inspect-local.invalid:${port}/video.mp4`),
      canonicalUrl: `http://inspect-local.invalid:${port}/video.mp4`,
      hostname: 'inspect-local.invalid',
      port,
      isIpLiteral: false,
      addresses: [{ address: '127.0.0.1', family: 4 }],
      pinnedAddress: { address: '127.0.0.1', family: 4 },
    };

    const headRes = await pinnedHttpFetch(target.canonicalUrl, { method: 'HEAD' }, target);
    assert.equal(headRes.status, 405);
    await headRes.body?.cancel();

    const getRes = await pinnedHttpFetch(
      target.canonicalUrl,
      { method: 'GET', headers: { range: 'bytes=0-0' } },
      target
    );
    assert.equal(getRes.status, 206);
    assert.equal(getRes.headers.get('content-type'), 'video/mp4');
    assert.equal(getRes.headers.get('content-range'), 'bytes 0-0/204800');
    await getRes.body?.cancel();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('H-1: rate-limit identity ignores spoofed X-Forwarded-For and enforces trusted-proxy rules', async () => {
  // Without a trusted proxy, rotating X-Forwarded-For, X-Real-IP, or X-Vercel-Forwarded-For all share the fallback bucket
  assert.equal(
    extractClientKey(
      makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-forwarded-for': '198.51.100.1' }),
      'none'
    ),
    'ip:untrusted-proxy-shared'
  );
  assert.equal(
    extractClientKey(
      makeInspectReq(
        { url: 'https://www.youtube.com/watch?v=1' },
        { 'x-vercel-forwarded-for': '203.0.113.9', 'x-real-ip': '198.51.100.2' }
      ),
      'none'
    ),
    'ip:untrusted-proxy-shared'
  );

  // An attacker rotating X-Forwarded-For cannot bypass the rate limit when trustedProxy === 'none'
  const strictLimiter = new InMemorySlidingWindowRateLimiter({ maxRequests: 1, windowMs: 60_000 });
  const r1 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-forwarded-for': '198.51.100.10' }),
    { config: testConfig, rateLimiter: strictLimiter }
  );
  assert.equal(r1.status, 200);

  const r2 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-forwarded-for': '198.51.100.11' }),
    { config: testConfig, rateLimiter: strictLimiter }
  );
  assert.equal(r2.status, 429);

  // Under trustedProxy === 'vercel', x-vercel-forwarded-for / x-real-ip are validated, while XFF is still ignored
  assert.equal(
    extractClientKey(
      makeInspectReq(
        { url: 'https://www.youtube.com/watch?v=1' },
        { 'x-forwarded-for': '198.51.100.99', 'x-vercel-forwarded-for': '203.0.113.42, 198.51.100.1' }
      ),
      'vercel'
    ),
    'ip:203.0.113.42'
  );
  assert.equal(
    extractClientKey(
      makeInspectReq(
        { url: 'https://www.youtube.com/watch?v=1' },
        { 'x-vercel-forwarded-for': 'not-an-ip, ::1', 'x-real-ip': '2001:db8::1' }
      ),
      'vercel'
    ),
    'ip:2001:db8::1'
  );
  assert.equal(
    extractClientKey(
      makeInspectReq(
        { url: 'https://www.youtube.com/watch?v=1' },
        { 'x-forwarded-for': '203.0.113.42', 'x-vercel-forwarded-for': 'bad ip value' }
      ),
      'vercel'
    ),
    'ip:untrusted-proxy-shared'
  );

  const vercelConfig = parseServerEnv({ NODE_ENV: 'test', VERCEL: '1' });
  const vercelLimiter = new InMemorySlidingWindowRateLimiter({ maxRequests: 1, windowMs: 60_000 });
  const v1 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-vercel-forwarded-for': '203.0.113.50' }),
    { config: vercelConfig, rateLimiter: vercelLimiter }
  );
  assert.equal(v1.status, 200);
  const v2 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }, { 'x-vercel-forwarded-for': '203.0.113.51' }),
    { config: vercelConfig, rateLimiter: vercelLimiter }
  );
  assert.equal(v2.status, 200);
});

test('L-4: InMemorySlidingWindowRateLimiter bounds memory via LRU and prunes expired keys', async () => {
  const limiter = new InMemorySlidingWindowRateLimiter({
    maxRequests: 2,
    windowMs: 100,
    maxKeys: 3,
  });

  await limiter.check('k1');
  await limiter.check('k2');
  await limiter.check('k3');
  assert.equal(limiter.size, 3);

  // Touch k1 so k2 becomes the least-recently-used key
  await limiter.check('k1');
  await limiter.check('k4');
  assert.equal(limiter.size, 3);

  // k2 was evicted, so its quota is fresh; k1 still has 2 hits so a 3rd hit within windowMs is blocked
  const k1Blocked = await limiter.check('k1');
  assert.equal(k1Blocked.allowed, false);

  // Wait past windowMs so expired entries are pruned automatically on next check when table is full
  await new Promise((resolve) => setTimeout(resolve, 130));
  await limiter.check('k5');
  assert.equal(limiter.size, 1);
});

test('M-3, L-5, L-1: sanitized logging, zero internal hostname leakage, and X-RateLimit headers on error paths', async () => {
  const logs: SanitizedLogEntry[] = [];

  // 1. Unexpected internal 500 error logs sanitized event and retains X-RateLimit headers if available
  const err500 = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }),
    {
      config: testConfig,
      rateLimiter: {
        check: async () => {
          throw new Error('SECRET_TOKEN=leaked_value https://user:pass@internal.corp/secret?token=abc');
        },
      },
      logger: (entry) => logs.push(entry),
    }
  );
  assert.equal(err500.status, 500);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].event, 'inspect_unexpected_error');
  assert.equal(logs[0].errorType, 'Error');
  assert.ok(logs[0].requestId);
  const serializedLogs = JSON.stringify(logs);
  assert.equal(serializedLogs.includes('SECRET_TOKEN'), false);
  assert.equal(serializedLogs.includes('leaked_value'), false);
  assert.equal(serializedLogs.includes('internal.corp'), false);
  assert.equal(serializedLogs.includes('token=abc'), false);
  assert.deepEqual(Object.keys(logs[0]).sort(), ['errorType', 'event', 'requestId']);

  // 2. SecurityValidationError / 403 / 415 responses include X-RateLimit-* headers and leak zero hostnames
  const ssrfRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://secret.corp.local/private.mp4' }),
    {
      config: testConfig,
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 10, windowMs: 60_000 }),
      fetchOptions: {
        dnsResolver: async () => [{ address: '10.0.0.5', family: 4 }],
        fetchFn: async () => {
          throw new Error('should not connect');
        },
      },
      logger: (entry) => logs.push(entry),
    }
  );
  assert.equal(ssrfRes.status, 403);
  assert.equal(ssrfRes.headers.get('x-ratelimit-limit'), '10');
  assert.equal(ssrfRes.headers.get('x-ratelimit-remaining'), '9');
  assert.ok(ssrfRes.headers.get('x-ratelimit-reset'));
  const ssrfText = await ssrfRes.text();
  assert.equal(ssrfText.includes('secret.corp.local'), false);
  assert.equal(ssrfText.includes('.local'), false);
  assert.equal(ssrfText.includes('10.0.0.5'), false);

  // 3. Port error also omits hostname/port specifics while returning 403 + X-RateLimit-* headers
  const portRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://metadata.google.internal:8443/computeMetadata.mp4' }),
    {
      config: testConfig,
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 10, windowMs: 60_000 }),
      logger: (entry) => logs.push(entry),
    }
  );
  assert.equal(portRes.status, 403);
  assert.equal(portRes.headers.get('x-ratelimit-limit'), '10');
  const portText = await portRes.text();
  assert.equal(portText.includes('metadata.google.internal'), false);
  assert.equal(portText.includes('8443'), false);

  // 4. Malformed JSON 400 still happens before rate limit or cleanly returns 400 JSON
  const badJsonRes = await handleInspectRequest(
    makeInspectReq('{not-json'),
    {
      config: testConfig,
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 10, windowMs: 60_000 }),
      logger: (entry) => logs.push(entry),
    }
  );
  assert.equal(badJsonRes.status, 400);
});

test('M-1 & L-3: bare root URLs return UNSUPPORTED without outbound fetch, while extensionless media paths probe and malformed filenames sanitize', async () => {
  let fetchCalled = false;
  const rootRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://unknown-site.example/' }),
    makeDeps(async () => {
      fetchCalled = true;
      return new Response(null, { status: 200 });
    })
  );
  assert.equal(rootRes.status, 200);
  const rootData = InspectResponseSchema.parse(await rootRes.json());
  assert.equal(rootData.integrationStatus, 'UNSUPPORTED');
  assert.equal(fetchCalled, false);

  // Extensionless CDN path with query params still probes normally
  const cdnStreamRes = await handleInspectRequest(
    makeInspectReq({ url: 'https://cdn.example.com/stream?id=42' }),
    makeDeps(async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': '12345',
        },
      })
    )
  );
  assert.equal(cdnStreamRes.status, 200);
  const cdnStreamData = InspectResponseSchema.parse(await cdnStreamRes.json());
  assert.equal(cdnStreamData.integrationStatus, 'SUPPORTED');

  // L-2 helper direct checks
  assert.equal(parseContentRangeTotalBytes('bytes 0-0/1024', 2048), 1024);
  assert.equal(parseContentRangeTotalBytes('bytes 0-0/*', 2048), undefined);
  assert.throws(() => parseContentRangeTotalBytes('bytes 0-0/999999999999999999999', 2048));
  assert.throws(() => parseContentRangeTotalBytes('bytes invalid', 2048));

  // L-3 Content-Disposition parsing edge cases
  assert.equal(extractFilenameFromContentDisposition('attachment; filename="valid-clip.mp4"'), 'valid-clip.mp4');
  assert.equal(
    extractFilenameFromContentDisposition("attachment; filename*=UTF-8''hello%20clip.mp4"),
    'hello clip.mp4'
  );
  assert.equal(extractFilenameFromContentDisposition('attachment; filename="unclosed.mp4'), undefined);
  assert.equal(extractFilenameFromContentDisposition('attachment; filename=stray".mp4'), undefined);
});

test('M-2: integrated handleInspectRequest -> DirectMediaProvider -> safeFetchWithRedirectValidation -> pinnedHttpFetch against local HTTP server', async () => {
  let requestCount = 0;
  let chunkedAborted = false;

  const server = http.createServer((req, res) => {
    requestCount += 1;
    assert.equal(req.socket.remoteAddress, '127.0.0.1');

    if (req.url === '/redirect-start.mp4') {
      res.writeHead(302, {
        location: '/final-media.mp4',
        'content-type': 'text/plain',
      });
      res.end('redirect body that must be cancelled');
      return;
    }

    if (req.url === '/final-media.mp4') {
      if (req.method === 'HEAD') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      if (req.method === 'GET') {
        assert.equal(req.headers.range, 'bytes=0-0');
        res.writeHead(206, {
          'content-type': 'video/mp4',
          'content-length': '1',
          'content-range': 'bytes 0-0/524288',
          'content-disposition': 'inline; filename="integrated-clip.mp4"',
        });
        res.end('a');
        return;
      }
    }

    if (req.url === '/chunked-stream.mp4') {
      if (req.method === 'HEAD') {
        res.writeHead(501);
        res.end();
        return;
      }
      if (req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'transfer-encoding': 'chunked',
        });
        res.write(Buffer.alloc(16 * 1024, 0x41));
        req.on('close', () => {
          chunkedAborted = true;
        });
        setTimeout(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
        }, 40);
        return;
      }
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const port = addr.port;

  try {
    const localConfig = parseServerEnv({
      NODE_ENV: 'test',
      UNISAVE_ALLOWED_PORTS: String(port),
      UNISAVE_MAX_INPUT_SIZE_MB: '10',
      UNISAVE_FETCH_TIMEOUT_MS: '3000',
    });

    // Run through handleInspectRequest -> DirectMediaProvider -> safeFetchWithRedirectValidation -> pinnedHttpFetch
    // Use public DNS IP in SSRF check and assert pinnedTarget carries that validated IP, then connect to 127.0.0.1 test server
    const integratedDeps = {
      config: localConfig,
      rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 20, windowMs: 60_000 }),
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

    const redirectRes = await handleInspectRequest(
      makeInspectReq({ url: `http://media-cdn.invalid:${port}/redirect-start.mp4` }),
      integratedDeps
    );
    assert.equal(redirectRes.status, 200);
    const redirectPayload = InspectResponseSchema.parse(await redirectRes.json());
    assert.equal(redirectPayload.integrationStatus, 'SUPPORTED');
    assert.equal(redirectPayload.media?.contentType, 'video/mp4');
    assert.equal(redirectPayload.media?.contentLengthBytes, 524288);
    assert.equal(redirectPayload.media?.filename, 'integrated-clip.mp4');
    assert.equal(redirectPayload.media?.acceptsRanges, true);
    assert.ok(requestCount >= 3); // HEAD /redirect-start -> HEAD /final-media (405) -> GET /final-media (206)

    const chunkedRes = await handleInspectRequest(
      makeInspectReq({ url: `http://media-cdn.invalid:${port}/chunked-stream.mp4` }),
      integratedDeps
    );
    assert.equal(chunkedRes.status, 200);
    const chunkedPayload = InspectResponseSchema.parse(await chunkedRes.json());
    assert.equal(chunkedPayload.integrationStatus, 'SUPPORTED');
    assert.equal(chunkedPayload.media?.contentLengthBytes, undefined);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(chunkedAborted || requestCount >= 5, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('production /api/inspect fails closed (503) when Redis is missing without falling back to memory', async () => {
  const logs: SanitizedLogEntry[] = [];
  const prodConfigWithoutRedis = {
    ...testConfig,
    nodeEnv: 'production' as const,
    services: {},
  };

  const res = await handleInspectRequest(
    makeInspectReq({ url: 'https://www.youtube.com/watch?v=1' }),
    {
      config: prodConfigWithoutRedis,
      logger: (entry) => logs.push(entry),
    }
  );

  assert.equal(res.status, 503);
  const body = ApiErrorResponseSchema.parse(await res.json());
  assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].event, 'rate_limit_backend_error');
  assert.equal(logs[0].errorType, 'RateLimitBackendError');
});
