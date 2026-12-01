import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  validateUrlSyntax,
  validateSafeRemoteUrl,
  createPinnedLookup,
  buildPinnedRequestOptions,
  pinnedHttpFetch,
  safeFetchWithRedirectValidation,
  readResponseBytesWithLimit,
  SecurityValidationError,
  type DnsResolver,
  type ValidatedRemoteTarget,
} from '../url-security';

const publicDns: DnsResolver = async () => [{ address: '93.184.216.34', family: 4 }];

test('validateUrlSyntax rejects unsupported protocols, credentials, bad chars, internal hosts, and SIIT IPv6', () => {
  const rejectedInputs = [
    '',
    '   ',
    'not-a-url',
    'youtube.com/watch?v=123',
    'file:///etc/passwd',
    'ftp://cdn.example.com/video.mp4',
    'javascript:alert(1)',
    'data:text/plain;base64,SGVsbG8=',
    'https://user:pass@cdn.example.com/video.mp4',
    'https://cdn.example.com/video.mp4\\@127.0.0.1',
    'https://localhost/video.mp4',
    'https://localhost./video.mp4',
    'https://sub.localhost/video.mp4',
    'https://printer.local/video.mp4',
    'https://service.internal/video.mp4',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://intranet/video.mp4',
    'https://cdn.example.com:8080/video.mp4',
    'http://127.0.0.1/video.mp4',
    'http://169.254.169.254/latest/meta-data/',
    'http://2852039166/latest/meta-data/', // decimal 169.254.169.254
    'http://2130706433/video.mp4', // decimal 127.0.0.1
    'http://0x7f000001/video.mp4', // hex 127.0.0.1
    'http://[::1]/video.mp4',
    'http://[::ffff:127.0.0.1]/video.mp4',
    'http://[::ffff:0:127.0.0.1]/video.mp4', // SIIT IPv4-translated
    'http://[::ffff:0:169.254.169.254]/latest/meta-data/',
  ];

  for (const input of rejectedInputs) {
    assert.throws(
      () => validateUrlSyntax(input),
      SecurityValidationError,
      `Expected syntax check to reject: ${input}`
    );
  }
});

test('validateUrlSyntax canonicalizes trailing-dot hostnames consistently', () => {
  const res = validateUrlSyntax('https://CDN.EXAMPLE.COM./media/clip.mp4?dl=1');
  assert.equal(res.hostname, 'cdn.example.com');
  assert.equal(res.canonicalUrl, 'https://cdn.example.com/media/clip.mp4?dl=1');
  assert.equal(res.port, 443);
  assert.equal(res.isIpLiteral, false);

  const ipRes = validateUrlSyntax('https://93.184.216.34/clip.mp4');
  assert.equal(ipRes.isIpLiteral, true);
  assert.equal(ipRes.port, 443);
});

test('validateSafeRemoteUrl blocks DNS resolving to private IP or mixed public+private records', async () => {
  await assert.rejects(
    () =>
      validateSafeRemoteUrl('https://evil.example.com/video.mp4', {
        dnsResolver: async () => [{ address: '10.0.0.5', family: 4 }],
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'BLOCKED_TARGET'
  );

  // Mixed public + private A records must be rejected in full
  await assert.rejects(
    () =>
      validateSafeRemoteUrl('https://dual.example.com/video.mp4', {
        dnsResolver: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ],
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'BLOCKED_TARGET'
  );

  // Empty DNS answer throws UPSTREAM_ERROR
  await assert.rejects(
    () =>
      validateSafeRemoteUrl('https://empty.example.com/video.mp4', {
        dnsResolver: async () => [],
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'UPSTREAM_ERROR'
  );
});

test('createPinnedLookup handles numeric family, object options, { all }, and rejects mismatches', async () => {
  const lookupV4 = createPinnedLookup({ address: '93.184.216.34', family: 4 });

  // Callback-only signature
  await new Promise<void>((resolve, reject) => {
    lookupV4('cdn.example.com', (err, addr, fam) => {
      try {
        assert.equal(err, null);
        assert.equal(addr, '93.184.216.34');
        assert.equal(fam, 4);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  // Numeric family 4 (match) and 0 (any)
  for (const reqFam of [4, 0]) {
    await new Promise<void>((resolve, reject) => {
      lookupV4('cdn.example.com', reqFam, (err, addr, fam) => {
        try {
          assert.equal(err, null);
          assert.equal(addr, '93.184.216.34');
          assert.equal(fam, 4);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  // Object { all: true } and { all: false }
  await new Promise<void>((resolve, reject) => {
    lookupV4('cdn.example.com', { all: true, family: 4 }, (err, addrs) => {
      try {
        assert.equal(err, null);
        assert.deepEqual(addrs, [{ address: '93.184.216.34', family: 4 }]);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    lookupV4('cdn.example.com', { all: false }, (err, addr, fam) => {
      try {
        assert.equal(err, null);
        assert.equal(addr, '93.184.216.34');
        assert.equal(fam, 4);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  // Family mismatch (numeric 6 and object { family: 6 }) rejects with ENOTFOUND
  for (const opts of [6, { family: 6, all: false }, { family: 6, all: true }] as const) {
    await new Promise<void>((resolve, reject) => {
      lookupV4('cdn.example.com', opts, (err) => {
        try {
          assert.ok(err);
          assert.equal(err.code, 'ENOTFOUND');
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  }
});

test('buildPinnedRequestOptions preserves HTTPS TLS servername verification and disables pooling', async () => {
  const domainTarget = await validateSafeRemoteUrl('https://cdn.example.com/video.mp4', {
    dnsResolver: publicDns,
  });
  const tlsOpts = buildPinnedRequestOptions(domainTarget, { method: 'GET' });
  assert.equal(tlsOpts.rejectUnauthorized, true);
  assert.equal(tlsOpts.servername, 'cdn.example.com');
  assert.equal(tlsOpts.agent, false);
  assert.equal(typeof tlsOpts.lookup, 'function');
  assert.equal((tlsOpts.headers as Record<string, string>)['host'], 'cdn.example.com');

  // IP literal HTTPS targets must NOT send IP in TLS SNI servername
  const ipTarget = await validateSafeRemoteUrl('https://93.184.216.34/video.mp4');
  const ipTlsOpts = buildPinnedRequestOptions(ipTarget, { method: 'HEAD' });
  assert.equal(ipTlsOpts.rejectUnauthorized, true);
  assert.equal(ipTlsOpts.servername, undefined);
});

test('pinnedHttpFetch genuinely pins TCP socket IP on local HTTP server, bypassing OS DNS', async () => {
  let observedRemoteAddress: string | undefined;
  let observedHostHeader: string | undefined;

  const server = http.createServer((req, res) => {
    observedRemoteAddress = req.socket.remoteAddress;
    observedHostHeader = req.headers.host;
    res.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': '5',
    });
    res.end('hello');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addressInfo = server.address();
  assert.ok(addressInfo && typeof addressInfo === 'object');
  const port = addressInfo.port;

  try {
    // Non-existent domain 'rebind-proof.invalid' would fail OS DNS if unpinned;
    // pinnedHttpFetch must connect strictly to 127.0.0.1 while sending Host: rebind-proof.invalid:<port>.
    const syntheticTarget: ValidatedRemoteTarget = {
      url: new URL(`http://rebind-proof.invalid:${port}/clip.mp4`),
      canonicalUrl: `http://rebind-proof.invalid:${port}/clip.mp4`,
      hostname: 'rebind-proof.invalid',
      port,
      isIpLiteral: false,
      addresses: [{ address: '127.0.0.1', family: 4 }],
      pinnedAddress: { address: '127.0.0.1', family: 4 },
    };

    const response = await pinnedHttpFetch(
      syntheticTarget.canonicalUrl,
      { method: 'GET' },
      syntheticTarget
    );
    assert.equal(response.status, 200);
    const bodyText = await response.text();
    assert.equal(bodyText, 'hello');
    assert.equal(observedRemoteAddress, '127.0.0.1');
    assert.equal(observedHostHeader, `rebind-proof.invalid:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('safeFetchWithRedirectValidation default transport rejects SSRF targets before any socket opens', async () => {
  await assert.rejects(
    () => safeFetchWithRedirectValidation('http://[::ffff:0:127.0.0.1]/secret'),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'BLOCKED_TARGET'
  );
});

test('safeFetchWithRedirectValidation rejects malformed Content-Length and cancels redirect bodies', async () => {
  let redirectBodyCancelled = false;

  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://cdn.example.com/start.mp4', {
        dnsResolver: publicDns,
        fetchFn: async (url) => {
          if (url.endsWith('/start.mp4')) {
            const redirectStream = new ReadableStream<Uint8Array>({
              cancel() {
                redirectBodyCancelled = true;
              },
            });
            return new Response(redirectStream, {
              status: 302,
              headers: { location: '/ambiguous.mp4' },
            });
          }
          return new Response(null, {
            status: 200,
            headers: {
              'content-type': 'video/mp4',
              'content-length': '100, 999999999',
            },
          });
        },
      }),
    (err: unknown) =>
      err instanceof SecurityValidationError &&
      err.code === 'UPSTREAM_ERROR' &&
      err.statusCode === 502
  );
  assert.equal(redirectBodyCancelled, true);

  // Non-numeric Content-Length rejected
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://cdn.example.com/bad-len.mp4', {
        dnsResolver: publicDns,
        fetchFn: async () =>
          new Response(null, {
            status: 200,
            headers: { 'content-length': '-50' },
          }),
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'UPSTREAM_ERROR'
  );
});

test('safeFetchWithRedirectValidation blocks redirects to internal hosts, rebinding, loops, and oversized Content-Length', async () => {
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://public.example.com/start.mp4', {
        dnsResolver: publicDns,
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          }),
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'BLOCKED_TARGET'
  );

  // DNS rebinding across redirect / second lookup on same host
  let lookupCount = 0;
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://rebind.example.com/step1.mp4', {
        dnsResolver: async () => {
          lookupCount++;
          return lookupCount === 1
            ? [{ address: '93.184.216.34', family: 4 }]
            : [{ address: '127.0.0.1', family: 4 }];
        },
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: '/step2.mp4' },
          }),
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'BLOCKED_TARGET'
  );

  // Redirect loop detection
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://loop.example.com/a.mp4', {
        dnsResolver: publicDns,
        fetchFn: async (url) =>
          new Response(null, {
            status: 302,
            headers: {
              location: url.endsWith('/a.mp4')
                ? 'https://loop.example.com/b.mp4'
                : 'https://loop.example.com/a.mp4',
            },
          }),
      }),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'UPSTREAM_ERROR'
  );

  // Oversized Content-Length rejected with 413 MEDIA_TOO_LARGE
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://cdn.example.com/huge.mp4', {
        dnsResolver: publicDns,
        maxContentLengthBytes: 100 * 1024 * 1024,
        fetchFn: async () =>
          new Response(null, {
            status: 200,
            headers: {
              'content-type': 'video/mp4',
              'content-length': String(101 * 1024 * 1024),
            },
          }),
      }),
    (err: unknown) =>
      err instanceof SecurityValidationError &&
      err.code === 'MEDIA_TOO_LARGE' &&
      err.statusCode === 413
  );
});

test('bounded streaming enforces maxBytes for chunked streams and spoofed small Content-Length', async () => {
  // 1. Chunked stream without Content-Length exceeding maxBytes aborts underlying request
  let underlyingAborted = false;
  const resultChunked = await safeFetchWithRedirectValidation('https://cdn.example.com/chunked.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    maxContentLengthBytes: 10,
    fetchFn: async (_url, init) => {
      init.signal?.addEventListener('abort', () => {
        underlyingAborted = true;
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(6));
          controller.enqueue(new Uint8Array(6)); // total 12 > 10
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });

  await assert.rejects(
    () => resultChunked.response.arrayBuffer(),
    (err: unknown) =>
      err instanceof SecurityValidationError &&
      err.code === 'MEDIA_TOO_LARGE' &&
      err.statusCode === 413
  );
  assert.equal(underlyingAborted, true);

  // 2. Spoofed small Content-Length (claims 5 bytes, streams 16 bytes) still aborts
  const resultSpoofed = await safeFetchWithRedirectValidation('https://cdn.example.com/spoof.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    maxContentLengthBytes: 10,
    fetchFn: async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(16));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '5' },
      });
    },
  });

  await assert.rejects(
    () => resultSpoofed.response.arrayBuffer(),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'MEDIA_TOO_LARGE'
  );
});

test('bounded streaming enforces bodyTimeoutMs and aborts stalled upstream streams', async () => {
  let aborted = false;
  const res = await safeFetchWithRedirectValidation('https://cdn.example.com/slow.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    timeoutMs: 5000,
    bodyTimeoutMs: 50,
    maxContentLengthBytes: 1024,
    fetchFn: async (_url, init) => {
      init.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      const stalledStream = new ReadableStream<Uint8Array>({
        start() {
          // Never enqueues or closes
        },
      });
      return new Response(stalledStream, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });

  await assert.rejects(
    () => res.response.arrayBuffer(),
    (err: unknown) =>
      err instanceof SecurityValidationError &&
      err.code === 'UPSTREAM_TIMEOUT' &&
      err.statusCode === 504
  );
  assert.equal(aborted, true);
});

test('readResponseBytesWithLimit returns full bytes when within limit and safe redirect completes', async () => {
  const result = await safeFetchWithRedirectValidation('https://cdn.example.com/redirect.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    maxContentLengthBytes: 1024,
    fetchFn: async (url) => {
      if (url.endsWith('/redirect.mp4')) {
        return new Response(null, {
          status: 302,
          headers: { location: '/assets/final.mp4' },
        });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': '4',
        },
      });
    },
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.finalTarget.canonicalUrl, 'https://cdn.example.com/assets/final.mp4');
  assert.deepEqual(result.redirectChain, [
    'https://cdn.example.com/redirect.mp4',
    'https://cdn.example.com/assets/final.mp4',
  ]);

  const bytes = await readResponseBytesWithLimit(result.response, { maxBytes: 1024 });
  assert.deepEqual(Array.from(bytes), [1, 2, 3, 4]);
});

test('external AbortSignal aborts pinned local HTTP stream immediately and destroys upstream socket', async () => {
  let serverSocketClosed = false;
  let chunkTimer: ReturnType<typeof setInterval> | undefined;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4' });
    res.write(Buffer.alloc(1024, 0x41));
    req.on('close', () => {
      serverSocketClosed = true;
      if (chunkTimer) clearInterval(chunkTimer);
    });
    chunkTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(Buffer.alloc(1024, 0x42));
      }
    }, 20);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const port = addr.port;

  try {
    const clientAbort = new AbortController();
    const res = await safeFetchWithRedirectValidation(`http://stream.invalid:${port}/live.mp4`, {
      method: 'GET',
      allowedPorts: [port],
      timeoutMs: 3000,
      idleTimeoutMs: 1000,
      maxContentLengthBytes: 10 * 1024 * 1024,
      signal: clientAbort.signal,
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: (input, init, target) =>
        pinnedHttpFetch(input, init, { ...target, pinnedAddress: { address: '127.0.0.1', family: 4 } }),
    });

    const reader = res.response.body!.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.ok((first.value?.byteLength ?? 0) > 0);

    clientAbort.abort();
    await assert.rejects(
      async () => {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
        }
      },
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(serverSocketClosed, true);

    // Pre-aborted signal prevents opening any request
    await assert.rejects(
      () =>
        safeFetchWithRedirectValidation(`http://stream.invalid:${port}/live.mp4`, {
          method: 'GET',
          allowedPorts: [port],
          signal: clientAbort.signal,
          dnsResolver: async () => {
            throw new Error('should not even resolve DNS when already aborted');
          },
        }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );
  } finally {
    if (chunkTimer) clearInterval(chunkTimer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('idleTimeoutMs aborts stalled streams while resetting cleanly on slow continuous data', async () => {
  // 1. Slow continuous stream (4 chunks spaced 35ms apart = ~140ms total) succeeds under idleTimeoutMs=90ms
  const slowRes = await safeFetchWithRedirectValidation('https://cdn.example.com/slow-steady.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    timeoutMs: 2000,
    idleTimeoutMs: 90,
    maxContentLengthBytes: 4096,
    fetchFn: async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let sent = 0;
          const timer = setInterval(() => {
            sent += 1;
            controller.enqueue(new Uint8Array([sent]));
            if (sent >= 4) {
              clearInterval(timer);
              controller.close();
            }
          }, 35);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });

  const data = await readResponseBytesWithLimit(slowRes.response, { maxBytes: 4096 });
  assert.deepEqual(Array.from(data), [1, 2, 3, 4]);

  // 2. Stream sends 1 byte then stalls past idleTimeoutMs=70ms -> 504 UPSTREAM_TIMEOUT + aborts underlying socket
  let stalledAborted = false;
  const stalledRes = await safeFetchWithRedirectValidation('https://cdn.example.com/mid-stall.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    timeoutMs: 2000,
    idleTimeoutMs: 70,
    maxContentLengthBytes: 4096,
    fetchFn: async (_url, init) => {
      init.signal?.addEventListener('abort', () => {
        stalledAborted = true;
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([99]));
          // Intentionally stalls forever after first byte
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });

  await assert.rejects(
    () => stalledRes.response.arrayBuffer(),
    (err: unknown) =>
      err instanceof SecurityValidationError &&
      err.code === 'UPSTREAM_TIMEOUT' &&
      err.statusCode === 504
  );
  assert.equal(stalledAborted, true);
});

test('M-1: trickling upstream cannot exceed explicit or budgeted total body timeout while idle timeout stays independent', async () => {
  // 1. Deadline exceeding executionBudgetMs is rejected before any DNS or socket call
  let dnsCalled = false;
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://cdn.example.com/clip.mp4', {
        method: 'GET',
        idleTimeoutMs: 1000,
        bodyTimeoutMs: 400_000,
        executionBudgetMs: 300_000,
        dnsResolver: async () => {
          dnsCalled = true;
          return [{ address: '93.184.216.34', family: 4 }];
        },
      }),
    (err: unknown) =>
      err instanceof SecurityValidationError &&
      err.code === 'VALIDATION_ERROR' &&
      err.statusCode === 400
  );
  assert.equal(dnsCalled, false);

  // 2. Trickling stream sending 1 byte every 25ms keeps resetting idleTimeoutMs=80ms,
  //    but hits total executionBudgetMs/bodyTimeoutMs=110ms cleanly and aborts socket.
  let trickleAborted = false;
  let trickleTimer: ReturnType<typeof setInterval> | undefined;
  const trickleRes = await safeFetchWithRedirectValidation('https://cdn.example.com/trickle.mp4', {
    method: 'GET',
    dnsResolver: publicDns,
    timeoutMs: 2000,
    idleTimeoutMs: 80,
    executionBudgetMs: 110,
    bodyTimeoutMs: 110,
    maxContentLengthBytes: 1024 * 1024,
    fetchFn: async (_url, init) => {
      init.signal?.addEventListener('abort', () => {
        trickleAborted = true;
        if (trickleTimer) clearInterval(trickleTimer);
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          trickleTimer = setInterval(() => {
            controller.enqueue(new Uint8Array([1]));
          }, 25);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });

  try {
    await assert.rejects(
      () => trickleRes.response.arrayBuffer(),
      (err: unknown) =>
        err instanceof SecurityValidationError &&
        err.code === 'UPSTREAM_TIMEOUT' &&
        err.statusCode === 504
    );
    assert.equal(trickleAborted, true);
  } finally {
    if (trickleTimer) clearInterval(trickleTimer);
  }
});

test('L-1: DNS abort cancels resolution immediately, opens zero sockets, and cleans up without unhandled rejections', async () => {
  let socketAttempted = false;
  let rejectLateDns: ((err: Error) => void) | undefined;
  const ac = new AbortController();

  const fetchPromise = safeFetchWithRedirectValidation('https://slow-dns.example/clip.mp4', {
    method: 'GET',
    signal: ac.signal,
    dnsResolver: () =>
      new Promise((_resolve, reject) => {
        rejectLateDns = reject;
      }),
    fetchFn: async () => {
      socketAttempted = true;
      return new Response(null, { status: 200 });
    },
  });

  // Abort while DNS promise is still pending
  setTimeout(() => ac.abort(), 15);

  await assert.rejects(
    () => fetchPromise,
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );
  assert.equal(socketAttempted, false);

  // Trigger a late rejection on the abandoned DNS promise to ensure no UnhandledPromiseRejection occurs
  rejectLateDns?.(new Error('late ENOTFOUND'));
  await new Promise((r) => setTimeout(r, 15));
});
