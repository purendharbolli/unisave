import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  initiateDownloadWithTicket,
  inspectMediaUrl,
  requestDownloadTicket,
} from '../../mediaApi';
import { handleInspectRequest } from '../inspect-service';
import {
  handleCreateDownloadTicketRequest,
  handleDownloadRequest,
  type DownloadHandlerDependencies,
} from '../download-service';
import { InMemoryDownloadTicketStore } from '../download-ticket';
import { parseServerEnv } from '../env';
import {
  InMemorySlidingWindowRateLimiter,
  InMemoryStreamLeaseLimiter,
} from '../rate-limit';
import { pinnedHttpFetch, type ValidatedRemoteTarget } from '../url-security';
import { ApiErrorResponseSchema } from '../contracts';

function makeValidMp4Header(size = 512): Uint8Array {
  const buf = new Uint8Array(size);
  buf[3] = 16;
  buf.set(Buffer.from('ftypisom', 'ascii'), 4);
  return buf;
}

async function nodeReqToWebRequest(
  req: http.IncomingMessage,
  baseUrl: string
): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const body = Buffer.concat(chunks);
  const headers = new Headers();
  Object.entries(req.headers).forEach(([key, value]) => {
    if (typeof value === 'string') {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      headers.set(key, value.join(', '));
    }
  });

  const method = req.method ?? 'GET';
  return new Request(`${baseUrl}${req.url ?? '/'}`, {
    method,
    headers,
    ...(method !== 'GET' && method !== 'HEAD' ? { body } : {}),
  });
}

test('D. Local HTTP roundtrip: mediaApi client -> /api/inspect -> /api/download/ticket -> /api/download and HTML/JSON error negotiation', async () => {
  const mp4Bytes = makeValidMp4Header(2048);

  // 1. Mock remote media CDN origin
  const cdnServer = http.createServer((req, res) => {
    if (req.url === '/video.mp4') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': String(mp4Bytes.byteLength),
          'accept-ranges': 'bytes',
        });
        res.end();
        return;
      }
      if (req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': String(mp4Bytes.byteLength),
        });
        res.end(mp4Bytes);
        return;
      }
    }

    if (req.url === '/fake-video.mp4') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': '64',
        });
        res.end();
        return;
      }
      if (req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
        });
        res.end('<!DOCTYPE html><html><body>Fake video</body></html>');
        return;
      }
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => cdnServer.listen(0, '127.0.0.1', () => resolve()));
  const cdnPort = (cdnServer.address() as { port: number }).port;

  const config = parseServerEnv({
    NODE_ENV: 'test',
    UNISAVE_ALLOWED_PORTS: String(cdnPort),
    UNISAVE_MAX_INPUT_SIZE_MB: '10',
    UNISAVE_FETCH_TIMEOUT_MS: '3000',
    UNISAVE_STREAM_IDLE_TIMEOUT_MS: '3000',
    UNISAVE_STREAM_MAX_DURATION_MS: '10000',
    VERCEL: '1',
  });

  const deps: DownloadHandlerDependencies = {
    config,
    rateLimiter: new InMemorySlidingWindowRateLimiter({ maxRequests: 30, windowMs: 60_000 }),
    leaseLimiter: new InMemoryStreamLeaseLimiter({ maxConcurrent: 2, leaseTtlMs: 30_000 }),
    ticketStore: new InMemoryDownloadTicketStore({ ttlSeconds: 120 }),
    fetchOptions: {
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 as const }],
      fetchFn: (input: string, init: RequestInit, target: ValidatedRemoteTarget) =>
        pinnedHttpFetch(input, init, {
          ...target,
          pinnedAddress: { address: '127.0.0.1', family: 4 },
        }),
    },
  };

  // 2. Local UniSave Next API server wrapping real route handlers
  let appBaseUrl = '';
  const appServer = http.createServer(async (req, res) => {
    try {
      const webReq = await nodeReqToWebRequest(req, appBaseUrl);
      const pathname = new URL(webReq.url).pathname;

      let webRes: Response;
      if (pathname === '/api/inspect' && webReq.method === 'POST') {
        webRes = await handleInspectRequest(webReq, {
          config,
          rateLimiter: deps.rateLimiter,
          fetchOptions: deps.fetchOptions,
        });
      } else if (pathname === '/api/download/ticket' && webReq.method === 'POST') {
        webRes = await handleCreateDownloadTicketRequest(webReq, deps);
      } else if (pathname === '/api/download' && webReq.method === 'GET') {
        webRes = await handleDownloadRequest(webReq, deps);
      } else {
        webRes = new Response('Not found', { status: 404 });
      }

      const outHeaders: Record<string, string> = {};
      webRes.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(webRes.status, outHeaders);
      const bodyBuf = Buffer.from(await webRes.arrayBuffer());
      res.end(bodyBuf);
    } catch {
      res.writeHead(500).end('Server error');
    }
  });

  await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', () => resolve()));
  const appPort = (appServer.address() as { port: number }).port;
  appBaseUrl = `http://127.0.0.1:${appPort}`;

  const localFetch: typeof fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input.toString();
    const targetUrl = raw.startsWith('/') ? `${appBaseUrl}${raw}` : raw;
    return fetch(targetUrl, {
      ...init,
      headers: {
        ...(init?.headers as Record<string, string> | undefined),
        'x-vercel-forwarded-for': '203.0.113.42',
      },
    });
  };

  try {
    // Step 1: Real frontend inspectMediaUrl -> POST /api/inspect
    const mediaUrl = `http://cdn-roundtrip.invalid:${cdnPort}/video.mp4`;
    const inspectResult = await inspectMediaUrl(mediaUrl, { fetchFn: localFetch });
    assert.equal(inspectResult.status, 'valid');
    if (inspectResult.status !== 'valid') return;

    assert.equal(inspectResult.preview.filename, 'video.mp4');
    assert.equal(inspectResult.preview.contentType, 'video/mp4');
    assert.equal(inspectResult.preview.contentLengthBytes, mp4Bytes.byteLength);
    assert.equal(inspectResult.preview.acceptsRanges, true);

    // Step 2: Real frontend requestDownloadTicket -> POST /api/download/ticket
    const formatId = inspectResult.preview.formats[0]!.id;
    const ticketResult = await requestDownloadTicket(
      inspectResult.preview.canonicalUrl,
      formatId,
      { fetchFn: localFetch }
    );
    assert.equal(ticketResult.ok, true);
    if (!ticketResult.ok) return;

    let launchedUrl = '';
    const launch = initiateDownloadWithTicket(ticketResult.ticket, {
      issuedMonotonicMs: ticketResult.issuedMonotonicMs,
      filename: inspectResult.preview.filename,
      expectedExtension: 'mp4',
      triggerFn: (url) => {
        launchedUrl = url;
        return true;
      },
    });
    assert.equal(launch.ok, true);

    // Step 3: Download from GET /api/download?token=... over HTTP
    const downloadRes = await localFetch(launchedUrl, { method: 'GET' });
    assert.equal(downloadRes.status, 200);
    assert.equal(downloadRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(downloadRes.headers.get('content-disposition')?.startsWith('attachment;'));
    const downloadedBytes = new Uint8Array(await downloadRes.arrayBuffer());
    assert.deepEqual(downloadedBytes, mp4Bytes);

    // Step 4: Replay with browser Accept: text/html -> receives strict-CSP dark HTML error page (NOT raw JSON)
    const replayHtmlRes = await localFetch(launchedUrl, {
      method: 'GET',
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    assert.equal(replayHtmlRes.status, 404);
    assert.equal(replayHtmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.match(replayHtmlRes.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(replayHtmlRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    const replayHtml = await replayHtmlRes.text();
    assert.match(replayHtml, /NOT_FOUND/);
    assert.match(replayHtml, /Return to UniSave/);
    assert.equal(replayHtml.includes(ticketResult.ticket.token), false);
    assert.equal(replayHtml.includes('cdn-roundtrip.invalid'), false);

    // Step 5: Disguised HTML-as-MP4 ticket -> browser Accept: text/html receives 415 HTML, JSON Accept receives 415 JSON
    const badMediaUrl = `http://cdn-roundtrip.invalid:${cdnPort}/fake-video.mp4`;
    const badInspect = await inspectMediaUrl(badMediaUrl, { fetchFn: localFetch });
    assert.equal(badInspect.status, 'valid');
    if (badInspect.status !== 'valid') return;

    const badTicketHtml = await requestDownloadTicket(badInspect.preview.canonicalUrl, 'direct-source', {
      fetchFn: localFetch,
    });
    assert.equal(badTicketHtml.ok, true);
    if (!badTicketHtml.ok) return;

    const htmlRejectedRes = await localFetch(badTicketHtml.ticket.downloadUrl, {
      method: 'GET',
      headers: { Accept: 'text/html' },
    });
    assert.equal(htmlRejectedRes.status, 415);
    assert.match(htmlRejectedRes.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(await htmlRejectedRes.text(), /UNSUPPORTED_MEDIA_TYPE/);

    const badTicketJson = await requestDownloadTicket(badInspect.preview.canonicalUrl, 'direct-source', {
      fetchFn: localFetch,
    });
    assert.equal(badTicketJson.ok, true);
    if (!badTicketJson.ok) return;

    const jsonRejectedRes = await localFetch(badTicketJson.ticket.downloadUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    assert.equal(jsonRejectedRes.status, 415);
    assert.match(jsonRejectedRes.headers.get('content-type') ?? '', /^application\/json/);
    const parsedErr = ApiErrorResponseSchema.parse(await jsonRejectedRes.json());
    assert.equal(parsedErr.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  } finally {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => cdnServer.close(() => resolve()));
  }
});
