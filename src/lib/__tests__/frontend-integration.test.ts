import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_INSPECT_TIMEOUT_MS,
  InspectSubmissionGuard,
  formatMediaBytes,
  formatMediaDuration,
  initiateDownloadWithTicket,
  inspectMediaUrl,
  isSafeDownloadEndpointUrl,
  isTicketExpired,
  parseRetryAfterSeconds,
  requestDownloadTicket,
  sanitizeDownloadFilename,
  triggerBrowserDownload,
} from '../mediaApi';
import { SUPPORTED_PLATFORMS, validateClientUrlInput } from '../platformDetector';
import type { DirectMediaPreview } from '../types';
import { act, mountComponent } from './dom-test-harness';

// Resolve `@/*` path aliases when executing compiled CommonJS tests in Node
const moduleApi = Module as unknown as {
  _resolveFilename: (
    request: string,
    parent: NodeModule | null,
    isMain: boolean,
    options?: unknown
  ) => string;
};
const originalResolveFilename = moduleApi._resolveFilename;
const compiledSrcRoot = path.resolve(__dirname, '..', '..');
moduleApi._resolveFilename = function resolveWithAlias(
  request: string,
  parent: NodeModule | null,
  isMain: boolean,
  options?: unknown
) {
  if (request.startsWith('@/')) {
    const mapped = path.join(compiledSrcRoot, request.slice(2));
    return originalResolveFilename.call(this, mapped, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

// Load React components cleanly in client mode after `@/` alias hook
const { UrlInput } = require('../../components/UrlInput') as {
  UrlInput: React.FC<{
    inspectOptions?: Record<string, unknown>;
    ticketOptions?: Record<string, unknown>;
    triggerFn?: (downloadUrl: string, filename?: string) => boolean;
  }>;
};
const { MediaPreviewCard } = require('../../components/MediaPreviewCard') as {
  MediaPreviewCard: React.FC<{
    preview: DirectMediaPreview;
    onClear: () => void;
    ticketOptions?: Record<string, unknown>;
    triggerFn?: (downloadUrl: string, filename?: string) => boolean;
    monotonicNowFn?: () => number;
    cooldownMs?: number;
  }>;
};
const { PlatformList } = require('../../components/PlatformList') as {
  PlatformList: React.FC;
};
const { Features } = require('../../components/Features') as {
  Features: React.FC;
};
const { Navbar } = require('../../components/Navbar') as {
  Navbar: React.FC<{ onOpenPolicy: (type: 'privacy' | 'terms' | 'about') => void }>;
};
const { Footer } = require('../../components/Footer') as {
  Footer: React.FC<{ onOpenPolicy: (type: 'privacy' | 'terms' | 'about') => void }>;
};
const { HowItWorks } = require('../../components/HowItWorks') as {
  HowItWorks: React.FC;
};
const { AboutSection } = require('../../components/AboutSection') as {
  AboutSection: React.FC;
};

function makeJsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

function createSamplePreview(overrides: Partial<DirectMediaPreview> = {}): DirectMediaPreview {
  return {
    requestId: 'req-sample-1',
    canonicalUrl: 'https://cdn.example.com/media/clip.mp4',
    platformId: 'direct',
    platformName: 'Direct URLs',
    title: 'Sample Direct Video',
    filename: 'clip.mp4',
    contentType: 'video/mp4',
    contentLengthBytes: 4_194_304,
    isDirectStream: true,
    acceptsRanges: true,
    formats: [
      {
        id: 'direct-source',
        label: 'Original Video (MP4)',
        quality: 'Source',
        extension: 'mp4',
        type: 'video',
        mimeType: 'video/mp4',
        sizeBytes: 4_194_304,
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      },
    ],
    ...overrides,
  };
}

// ============================================================================
// C. API client edge cases & H-1 / L-1 / L-3 checks
// ============================================================================

test('H-1: monotonic ticket validity ignores skewed device wall clocks (+/- >2 min) and expires only on elapsed monotonic age', async () => {
  const realDateNow = Date.now;
  let monotonicMs = 10_000;

  // Test 1: Device wall clock is 5 minutes AHEAD (+300s) of server UTC (expiresAt looks 3 min in past)
  Date.now = () => realDateNow() + 300_000;
  try {
    const ticketResAhead = await requestDownloadTicket(
      'https://cdn.example.com/clip.mp4',
      'direct-source',
      {
        monotonicNowFn: () => monotonicMs,
        fetchFn: async () =>
          makeJsonResponse(
            {
              requestId: 'req-skew-ahead',
              token: 'tok_monotonic_ahead_1234567890abcdef',
              downloadUrl: '/api/download?token=tok_monotonic_ahead_1234567890abcdef',
              // Real server UTC is 5 min behind mocked Date.now -> expiresAt < Date.now()
              expiresAt: new Date(realDateNow() + 120_000).toISOString(),
              expiresInSeconds: 120,
            },
            { status: 201 }
          ),
      }
    );
    assert.equal(ticketResAhead.ok, true);
    if (ticketResAhead.ok) {
      let triggered = 0;
      const launch = initiateDownloadWithTicket(ticketResAhead.ticket, {
        issuedMonotonicMs: ticketResAhead.issuedMonotonicMs,
        nowMonotonicMs: monotonicMs + 100, // 100ms elapsed
        triggerFn: () => {
          triggered += 1;
          return true;
        },
      });
      assert.equal(launch.ok, true);
      assert.equal(triggered, 1);
    }

    // Test 2: Device wall clock is 5 minutes BEHIND (-300s), monotonic time elapses past 120s - 5s safety margin
    Date.now = () => realDateNow() - 300_000;
    const ticketResBehind = await requestDownloadTicket(
      'https://cdn.example.com/clip.mp4',
      'direct-source',
      {
        monotonicNowFn: () => 50_000,
        fetchFn: async () =>
          makeJsonResponse(
            {
              requestId: 'req-skew-behind',
              token: 'tok_monotonic_behind_1234567890abcdef',
              downloadUrl: '/api/download?token=tok_monotonic_behind_1234567890abcdef',
              expiresAt: new Date(realDateNow() + 120_000).toISOString(),
              expiresInSeconds: 120,
            },
            { status: 201 }
          ),
      }
    );
    assert.equal(ticketResBehind.ok, true);
    if (ticketResBehind.ok) {
      assert.equal(
        isTicketExpired(
          {
            issuedMonotonicMs: ticketResBehind.issuedMonotonicMs,
            expiresInSeconds: 120,
          },
          { nowMonotonicMs: 164_000 } // +114s elapsed < 115s usable
        ),
        false
      );
      assert.equal(
        isTicketExpired(
          {
            issuedMonotonicMs: ticketResBehind.issuedMonotonicMs,
            expiresInSeconds: 120,
          },
          { nowMonotonicMs: 165_500 } // +115.5s >= 115s usable
        ),
        true
      );
      const expiredLaunch = initiateDownloadWithTicket(ticketResBehind.ticket, {
        issuedMonotonicMs: ticketResBehind.issuedMonotonicMs,
        nowMonotonicMs: 170_000,
        triggerFn: () => {
          throw new Error('Must not trigger expired ticket');
        },
      });
      assert.equal(expiredLaunch.ok, false);
      if (!expiredLaunch.ok) {
        assert.equal(expiredLaunch.reason, 'EXPIRED');
      }
    }
  } finally {
    Date.now = realDateNow;
  }
});

test('L-1 & L-3: timeout accommodates sequential probes, processing formats filtered, and download filenames strictly sanitized', async () => {
  assert.ok(DEFAULT_INSPECT_TIMEOUT_MS >= 30_000 && DEFAULT_INSPECT_TIMEOUT_MS <= 60_000);

  assert.equal(sanitizeDownloadFilename('../../etc/passwd', 'mp4'), 'passwd.mp4');
  assert.equal(sanitizeDownloadFilename('evil<script>:name?.exe', 'mp3'), 'evil_script__name_.mp3');
  assert.equal(sanitizeDownloadFilename('clip.webm', 'mp4'), 'clip.mp4');
  assert.equal(sanitizeDownloadFilename('...', 'wav'), 'unisave-media.wav');

  // Inspect response with only requiresProcessing: true is filtered out cleanly
  const processingOnlyResult = await inspectMediaUrl('https://cdn.example.com/transcode.mp4', {
    fetchFn: async () =>
      makeJsonResponse({
        requestId: 'req-proc',
        canonicalUrl: 'https://cdn.example.com/transcode.mp4',
        platformId: 'direct',
        platformName: 'Direct URLs',
        integrationStatus: 'SUPPORTED',
        integrationMode: 'direct_url',
        media: {
          title: 'Transcoded',
          contentType: 'video/mp4',
          isDirectStream: false,
          acceptsRanges: false,
          formats: [
            {
              id: 'proc-1080',
              label: '1080p Muxed',
              quality: '1080p',
              extension: 'mp4',
              type: 'video',
              mimeType: 'video/mp4',
              bitrateOrResolution: '1080p',
              requiresProcessing: true,
            },
          ],
        },
      }),
  });
  assert.equal(processingOnlyResult.status, 'unsupported');

  // triggerBrowserDownload sanitizes filename and sets rel="noopener noreferrer"
  const createdAnchor: Record<string, unknown> = {
    style: {},
    click: () => {},
    remove: () => {},
  };
  const mockDoc = {
    createElement: () => createdAnchor,
    body: { appendChild: (n: unknown) => n },
  } as unknown as Document;

  const triggered = triggerBrowserDownload(
    '/api/download?token=tok_clean_sanitize_123456',
    '../bad\\path;clip?.exe',
    mockDoc,
    'mp4'
  );
  assert.equal(triggered, true);
  assert.equal(createdAnchor.download, 'path_clip_.mp4');
  assert.equal(createdAnchor.rel, 'noopener noreferrer');
});

test('C. API client handles ticket timeout, network errors, malformed JSON, external AbortSignal, and HTTP-date Retry-After', async () => {
  // 1. Ticket timeout
  const ticketTimeout = await requestDownloadTicket('https://cdn.example.com/v.mp4', 'direct-source', {
    timeoutMs: 20,
    fetchFn: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Timed out');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });
  assert.equal(ticketTimeout.ok, false);
  if (!ticketTimeout.ok) {
    assert.equal(ticketTimeout.code, 'UPSTREAM_TIMEOUT');
  }

  // 2. Ticket network failure
  const ticketNetErr = await requestDownloadTicket('https://cdn.example.com/v.mp4', 'direct-source', {
    fetchFn: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.equal(ticketNetErr.ok, false);
  if (!ticketNetErr.ok) {
    assert.equal(ticketNetErr.code, 'UPSTREAM_ERROR');
  }

  // 3. Malformed JSON responses (both 200 and 502 HTML gateway)
  const bad200Json = await inspectMediaUrl('https://cdn.example.com/v.mp4', {
    fetchFn: async () => new Response('not-json', { status: 200 }),
  });
  assert.equal(bad200Json.status, 'error');
  assert.equal(bad200Json.code, 'INTERNAL_ERROR');

  const bad502Html = await requestDownloadTicket('https://cdn.example.com/v.mp4', 'direct-source', {
    fetchFn: async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
  });
  assert.equal(bad502Html.ok, false);
  if (!bad502Html.ok) {
    assert.equal(bad502Html.code, 'UPSTREAM_ERROR');
  }

  // 4. External AbortSignal rethrows AbortError for both inspect and ticket calls
  const inspectController = new AbortController();
  const inspectPromise = inspectMediaUrl('https://cdn.example.com/v.mp4', {
    signal: inspectController.signal,
    fetchFn: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Caller aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });
  inspectController.abort();
  await assert.rejects(inspectPromise, { name: 'AbortError' });

  const ticketController = new AbortController();
  const ticketPromise = requestDownloadTicket('https://cdn.example.com/v.mp4', 'direct-source', {
    signal: ticketController.signal,
    fetchFn: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Caller aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });
  ticketController.abort();
  await assert.rejects(ticketPromise, { name: 'AbortError' });

  // 5. HTTP-date Retry-After parsing
  const futureHttpDate = new Date(Date.now() + 25_000).toUTCString();
  const parsedSeconds = parseRetryAfterSeconds(new Headers({ 'Retry-After': futureHttpDate }));
  assert.ok(parsedSeconds !== undefined && parsedSeconds >= 20 && parsedSeconds <= 27);

  const rateLimitedWithHttpDate = await requestDownloadTicket(
    'https://cdn.example.com/v.mp4',
    'direct-source',
    {
      fetchFn: async () =>
        makeJsonResponse(
          { requestId: 'r', error: { code: 'RATE_LIMITED', message: 'Limited' } },
          { status: 429, headers: { 'Retry-After': futureHttpDate } }
        ),
    }
  );
  assert.equal(rateLimitedWithHttpDate.ok, false);
  if (!rateLimitedWithHttpDate.ok) {
    assert.equal(rateLimitedWithHttpDate.code, 'RATE_LIMITED');
    assert.match(rateLimitedWithHttpDate.message, /seconds/);
  }
});

// ============================================================================
// A. Interactive UrlInput Component Tests (Mounted React 18 Component)
// ============================================================================

test('A1. UrlInput handles valid inspection transition (idle -> loading -> MediaPreviewCard) and duplicate-submit lock', async () => {
  let fetchCalls = 0;
  let resolveFetch!: (res: Response) => void;

  const harness = await mountComponent(
    React.createElement(UrlInput, {
      inspectOptions: {
        fetchFn: async () => {
          fetchCalls += 1;
          return new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          });
        },
      },
    })
  );

  try {
    const input = harness.getInput();
    await harness.typeInInput(input, 'https://cdn.example.com/media/clip.mp4');

    const submitBtn = harness.findButton(/Get Media/);
    assert.ok(submitBtn);

    // Trigger submit and rapid second click while in-flight
    await harness.clickButton(submitBtn);
    const duplicateBtn = harness.findButton(/Inspecting/);
    assert.ok(duplicateBtn);
    assert.equal(duplicateBtn.disabled, true);
    await harness.submitForm(); // Should be ignored while in-flight

    assert.equal(fetchCalls, 1);
    assert.ok(harness.findButton(/Cancel/));
    assert.equal(harness.getInput().readOnly, true);

    await act(async () => {
      resolveFetch(
        makeJsonResponse({
          requestId: 'req-ui-1',
          canonicalUrl: 'https://cdn.example.com/media/clip.mp4',
          platformId: 'direct',
          platformName: 'Direct URLs',
          integrationStatus: 'SUPPORTED',
          integrationMode: 'direct_url',
          media: {
            title: 'Live Clip Title',
            filename: 'clip.mp4',
            contentType: 'video/mp4',
            contentLengthBytes: 2_097_152,
            isDirectStream: true,
            acceptsRanges: true,
            formats: [
              {
                id: 'direct-source',
                label: 'Original Video (MP4)',
                quality: 'Source',
                extension: 'mp4',
                type: 'video',
                mimeType: 'video/mp4',
                sizeBytes: 2_097_152,
                bitrateOrResolution: 'Original stream',
                requiresProcessing: false,
              },
            ],
          },
        })
      );
      await flushMicrotasks();
    });

    assert.match(harness.container.textContent, /Verified Direct Media/);
    assert.match(harness.container.textContent, /clip\.mp4/);
    assert.match(harness.container.textContent, /2\.0 MB/);
  } finally {
    await harness.unmount();
  }
});

test('A2. UrlInput handles restricted/unsupported states without duplicating heading and supports Cancel during loading', async () => {
  let activeSignal: AbortSignal | undefined;
  let callIndex = 0;

  const harness = await mountComponent(
    React.createElement(UrlInput, {
      inspectOptions: {
        fetchFn: (_url: unknown, init: RequestInit | undefined) => {
          callIndex += 1;
          activeSignal = init?.signal ?? undefined;
          if (callIndex === 1) {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const err = new Error('Aborted by user');
                err.name = 'AbortError';
                reject(err);
              });
            });
          }
          if (callIndex === 2) {
            return Promise.resolve(
              makeJsonResponse({
                requestId: 'req-yt',
                canonicalUrl: 'https://www.youtube.com/watch?v=test',
                platformId: 'youtube',
                platformName: 'YouTube',
                integrationStatus: 'RESTRICTED',
                integrationMode: 'restricted',
                notice: 'YouTube downloads are restricted.',
              })
            );
          }
          return Promise.resolve(
            makeJsonResponse({
              requestId: 'req-unsup',
              canonicalUrl: 'https://example.com/',
              platformId: 'unknown',
              platformName: 'Unsupported Source',
              integrationStatus: 'UNSUPPORTED',
              integrationMode: 'restricted',
              notice: 'URL does not point to direct media.',
            })
          );
        },
      },
    })
  );

  try {
    // 1. Slow probe -> Cancel button aborts signal, preserves typed input, resets loading state
    await harness.typeInInput(harness.getInput(), 'https://cdn.example.com/slow.mp4');
    await harness.submitForm();
    const cancelBtn = harness.findButton(/Cancel media inspection/);
    assert.ok(cancelBtn);
    assert.equal(activeSignal?.aborted, false);

    await harness.clickButton(cancelBtn);
    await act(async () => {
      await flushMicrotasks();
    });

    assert.equal(activeSignal?.aborted, true);
    assert.equal(harness.getInput().value, 'https://cdn.example.com/slow.mp4');
    assert.equal(harness.findButton(/Cancel/), undefined);
    assert.equal(harness.findByRole('alert').length, 0);

    // 2. Restricted social platform renders notice and zero download buttons
    await harness.typeInInput(harness.getInput(), 'https://www.youtube.com/watch?v=test');
    await harness.submitForm();
    await act(async () => {
      await flushMicrotasks();
    });
    assert.match(harness.container.textContent, /Restricted Platform/);
    assert.match(harness.container.textContent, /YouTube downloads are restricted/);
    assert.equal(harness.findButton(/Download/), undefined);

    // 3. Unsupported Source does NOT duplicate "Unsupported Source — Unsupported Source"
    await harness.typeInInput(harness.getInput(), 'https://example.com/');
    await harness.submitForm();
    await act(async () => {
      await flushMicrotasks();
    });
    assert.equal(
      harness.container.textContent.includes('Unsupported Source — Unsupported Source'),
      false
    );
    assert.match(harness.container.textContent, /Unsupported Source/);
  } finally {
    await harness.unmount();
  }
});

test('A3. UrlInput keeps typed URL when dismissing error alert, separates clear action, and drops stale responses', async () => {
  let resolveStale!: (res: Response) => void;
  let reqCount = 0;

  const harness = await mountComponent(
    React.createElement(UrlInput, {
      inspectOptions: {
        fetchFn: async () => {
          reqCount += 1;
          if (reqCount === 1) {
            return makeJsonResponse(
              {
                requestId: 'req-503',
                error: { code: 'SERVICE_UNAVAILABLE', message: 'Temporarily unavailable' },
              },
              { status: 503 }
            );
          }
          return new Promise<Response>((resolve) => {
            resolveStale = resolve;
          });
        },
      },
    })
  );

  try {
    // Error then Dismiss keeps URL intact
    await harness.typeInInput(harness.getInput(), 'https://cdn.example.com/typo.mp4');
    await harness.submitForm();
    await act(async () => {
      await flushMicrotasks();
    });
    assert.equal(harness.findByRole('alert').length, 1);

    const dismissBtn = harness.findButton(/Dismiss error/);
    assert.ok(dismissBtn);
    await harness.clickButton(dismissBtn);
    assert.equal(harness.findByRole('alert').length, 0);
    assert.equal(
      harness.getInput().value,
      'https://cdn.example.com/typo.mp4',
      'Dismissing an error must preserve the entered URL'
    );

    // Editing while a probe is in-flight cancels it and drops late/stale resolution
    await harness.submitForm();
    await harness.typeInInput(harness.getInput(), 'https://cdn.example.com/newer.mp4');
    await act(async () => {
      resolveStale(
        makeJsonResponse({
          requestId: 'req-stale',
          canonicalUrl: 'https://cdn.example.com/typo.mp4',
          platformId: 'direct',
          platformName: 'Direct URLs',
          integrationStatus: 'SUPPORTED',
          integrationMode: 'direct_url',
          media: {
            title: 'Stale Video',
            contentType: 'video/mp4',
            isDirectStream: true,
            acceptsRanges: true,
            formats: [
              {
                id: 'direct-source',
                label: 'MP4',
                quality: 'Source',
                extension: 'mp4',
                type: 'video',
                mimeType: 'video/mp4',
                bitrateOrResolution: 'Direct',
                requiresProcessing: false,
              },
            ],
          },
        })
      );
      await flushMicrotasks();
    });
    assert.equal(harness.container.textContent.includes('Stale Video'), false);

    // Explicit Clear button empties input
    const clearBtn = harness.findButton(/Clear URL input/);
    assert.ok(clearBtn);
    await harness.clickButton(clearBtn);
    assert.equal(harness.getInput().value, '');
  } finally {
    await harness.unmount();
  }
});

// ============================================================================
// B. Interactive MediaPreviewCard Component Tests (Mounted React 18 Component)
// ============================================================================

test('B1. MediaPreviewCard handles format filtering, loading spinner, honest request feedback, duplicate lock, and cooldown retry', async () => {
  const multiFormatPreview = createSamplePreview({
    formats: [
      {
        id: 'fmt-video',
        label: 'Original MP4 Video',
        quality: 'Source',
        extension: 'mp4',
        type: 'video',
        mimeType: 'video/mp4',
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      },
      {
        id: 'fmt-audio',
        label: 'Audio Track (MP3)',
        quality: 'Source',
        extension: 'mp3',
        type: 'audio',
        mimeType: 'audio/mpeg',
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      },
      {
        id: 'fmt-proc',
        label: 'Transcoded 1080p',
        quality: '1080p',
        extension: 'mp4',
        type: 'video',
        mimeType: 'video/mp4',
        bitrateOrResolution: '1080p',
        requiresProcessing: true,
      },
    ],
  });

  let ticketCalls = 0;
  let resolveTicket!: (res: Response) => void;
  const triggeredDownloads: Array<{ url: string; file?: string }> = [];

  const harness = await mountComponent(
    React.createElement(MediaPreviewCard, {
      preview: multiFormatPreview,
      onClear: () => {},
      cooldownMs: 30,
      triggerFn: (url: string, file?: string) => {
        triggeredDownloads.push({ url, file });
        return true;
      },
      ticketOptions: {
        fetchFn: async () => {
          ticketCalls += 1;
          if (ticketCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveTicket = resolve;
            });
          }
          return makeJsonResponse(
            {
              requestId: `req-ticket-${ticketCalls}`,
              token: `tok_fresh_${ticketCalls}_1234567890abcdef`,
              downloadUrl: `/api/download?token=tok_fresh_${ticketCalls}_1234567890abcdef`,
              expiresAt: new Date(Date.now() + 120_000).toISOString(),
              expiresInSeconds: 120,
            },
            { status: 201 }
          );
        },
      },
    })
  );

  try {
    // Transcode format requiring processing must NOT be shown
    assert.equal(harness.container.textContent.includes('Transcoded 1080p'), false);
    assert.match(harness.container.textContent, /All \(2\)/);

    // Filter tabs work cleanly
    const audioTab = harness.findButton(/Audio \(1\)/);
    assert.ok(audioTab);
    await harness.clickButton(audioTab);
    assert.match(harness.container.textContent, /Audio Track \(MP3\)/);
    assert.equal(harness.container.textContent.includes('Original MP4 Video'), false);

    const allTab = harness.findButton(/All \(2\)/);
    assert.ok(allTab);
    await harness.clickButton(allTab);

    // Click MP4 download + immediate duplicate click
    const mp4Btn = harness.findButton(/Download MP4/);
    assert.ok(mp4Btn);
    await act(async () => {
      mp4Btn.click();
    });
    const busyBtn = harness.findButton(/Preparing browser download/);
    assert.ok(busyBtn);
    assert.equal(busyBtn.disabled, true);
    await act(async () => {
      busyBtn.click(); // Disabled duplicate click ignored
    });
    assert.equal(ticketCalls, 1);

    await act(async () => {
      resolveTicket(
        makeJsonResponse(
          {
            requestId: 'req-ticket-1',
            token: 'tok_first_1234567890abcdef123456',
            downloadUrl: '/api/download?token=tok_first_1234567890abcdef123456',
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            expiresInSeconds: 120,
          },
          { status: 201 }
        )
      );
      await flushMicrotasks();
    });

    // Must use honest non-guaranteed copy
    assert.equal(harness.container.textContent.includes('Download started'), false);
    assert.match(harness.container.textContent, /Download request sent/);
    assert.equal(triggeredDownloads.length, 1);
    assert.equal(triggeredDownloads[0]?.file, 'clip.mp4');

    // Wait past short 30ms test cooldown -> Request New Ticket works
    await act(async () => {
      await new Promise((r) => setTimeout(r, 45));
    });
    const newTicketBtn = harness.findButton(/Request New Ticket/);
    assert.ok(newTicketBtn);
    await harness.clickButton(newTicketBtn);
    await act(async () => {
      await flushMicrotasks();
    });
    assert.equal(ticketCalls, 2);
    assert.equal(triggeredDownloads.length, 2);
  } finally {
    await harness.unmount();
  }
});

test('B2. MediaPreviewCard handles 429/503 retries, monotonic expired ticket recovery, and per-format unmount AbortController cleanup', async () => {
  const preview = createSamplePreview({
    formats: [
      {
        id: 'fmt-a',
        label: 'Video Format A',
        quality: 'Source',
        extension: 'mp4',
        type: 'video',
        mimeType: 'video/mp4',
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      },
      {
        id: 'fmt-b',
        label: 'Audio Format B',
        quality: 'Source',
        extension: 'mp3',
        type: 'audio',
        mimeType: 'audio/mpeg',
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      },
    ],
  });

  let callStep = 0;
  let monotonicMs = 1_000;
  const monotonicClock = () => monotonicMs;

  const harness = await mountComponent(
    React.createElement(MediaPreviewCard, {
      preview,
      onClear: () => {},
      monotonicNowFn: monotonicClock,
      triggerFn: () => true,
      ticketOptions: {
        fetchFn: async () => {
          callStep += 1;
          if (callStep === 1) {
            return makeJsonResponse(
              { requestId: 'e429', error: { code: 'RATE_LIMITED', message: 'Limited' } },
              { status: 429, headers: { 'Retry-After': '10' } }
            );
          }
          if (callStep === 2) {
            return makeJsonResponse(
              { requestId: 'e503', error: { code: 'SERVICE_UNAVAILABLE', message: 'Down' } },
              { status: 503 }
            );
          }
          if (callStep === 3) {
            // Simulate a 118s slow ticket response exceeding usable 115s window
            monotonicMs += 118_000;
          }
          return makeJsonResponse(
            {
              requestId: `req-ok-${callStep}`,
              token: `tok_step_${callStep}_1234567890abcdef12`,
              downloadUrl: `/api/download?token=tok_step_${callStep}_1234567890abcdef12`,
              expiresAt: new Date(Date.now() + 120_000).toISOString(),
              expiresInSeconds: 120,
            },
            { status: 201 }
          );
        },
      },
    })
  );

  try {
    // 1 -> 429 error + Retry button
    await harness.clickButton(harness.findButton(/Download MP4/)!);
    await act(async () => {
      await flushMicrotasks();
    });
    assert.match(harness.container.textContent, /10 seconds/);

    // 2 -> Retry -> 503 error
    await harness.clickButton(harness.findButton(/Retry Download/)!);
    await act(async () => {
      await flushMicrotasks();
    });
    assert.match(harness.container.textContent, /temporarily unavailable/i);

    // 3 -> Retry -> ticket succeeds, monotonic clock jumps past 115s -> EXPIRED state
    await harness.clickButton(harness.findButton(/Retry Download/)!);
    await act(async () => {
      await flushMicrotasks();
    });
    assert.match(harness.container.textContent, /expired/i);

    // 4 -> Retry -> monotonic elapsed ~0ms -> succeeds!
    await harness.clickButton(harness.findButton(/Retry Download/)!);
    await act(async () => {
      await flushMicrotasks();
    });
    assert.match(harness.container.textContent, /Download request sent/);
  } finally {
    await harness.unmount();
  }

  // Verify independent AbortControllers per format abort ALL active requests on unmount
  const observedSignals: AbortSignal[] = [];
  const abortHarness = await mountComponent(
    React.createElement(MediaPreviewCard, {
      preview,
      onClear: () => {},
      ticketOptions: {
        fetchFn: (_url: unknown, init: RequestInit | undefined) =>
          new Promise<Response>((_resolve, reject) => {
            if (init?.signal) {
              observedSignals.push(init.signal);
              init.signal.addEventListener('abort', () => {
                const err = new Error('Unmounted');
                err.name = 'AbortError';
                reject(err);
              });
            }
          }),
      },
    })
  );

  await act(async () => {
    abortHarness.findButton(/Download MP4/)?.click();
    abortHarness.findButton(/Download MP3/)?.click();
  });
  assert.equal(observedSignals.length, 2);
  assert.equal(observedSignals[0]?.aborted, false);
  assert.equal(observedSignals[1]?.aborted, false);

  await abortHarness.unmount();
  assert.equal(observedSignals[0]?.aborted, true);
  assert.equal(observedSignals[1]?.aborted, true);
});

// ============================================================================
// N-1, N-2, N-3 Restored & Expanded Regression Coverage
// ============================================================================

test('N-1: validateClientUrlInput enforces full invalid-input matrix and scheme-less normalization', () => {
  const withScheme = validateClientUrlInput('  https://cdn.example.com/media/sample.mp4  ');
  assert.equal(withScheme.ok, true);
  if (withScheme.ok) {
    assert.equal(withScheme.url, 'https://cdn.example.com/media/sample.mp4');
  }

  const missingScheme = validateClientUrlInput('cdn.example.com/audio.mp3');
  assert.equal(missingScheme.ok, true);
  if (missingScheme.ok) {
    assert.equal(missingScheme.url, 'https://cdn.example.com/audio.mp3');
  }

  for (const invalid of [
    '',
    '   ',
    'javascript:alert(1)',
    'ftp://files.example.com/video.mp4',
    'file:///etc/passwd',
    'https://user:secret@cdn.example.com/clip.mp4',
    'https://localhost/clip.mp4',
    'https://cdn.example.com/has space.mp4',
    'https://cdn.example.com/back\\slash.mp4',
    `https://cdn.example.com/${'a'.repeat(2050)}`,
  ]) {
    const check = validateClientUrlInput(invalid);
    assert.equal(
      check.ok,
      false,
      `Expected client URL rejection for "${invalid.slice(0, 40)}"`
    );
  }
});

test('N-1: inspectMediaUrl handles 413/429/415/timeout/invalid-before-fetch and never logs URLs or tokens via console.*', async () => {
  const urlSecretSentinel = 'SECRET_URL_QUERY_SENTINEL';
  const tokenSecretSentinel = 'tok_console_secret_sentinel_1234567890';

  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const origInfo = console.info;
  const origDebug = console.debug;
  const trap = (...args: unknown[]) => {
    capturedLogs.push(args.map((x) => String(x)).join(' '));
  };
  console.log = trap;
  console.warn = trap;
  console.error = trap;
  console.info = trap;
  console.debug = trap;

  try {
    // 1. Invalid URL must avoid network fetch completely
    let fetchCount = 0;
    const invalidRes = await inspectMediaUrl('not a valid url', {
      fetchFn: async () => {
        fetchCount += 1;
        return makeJsonResponse({});
      },
    });
    assert.equal(fetchCount, 0);
    assert.equal(invalidRes.status, 'error');
    assert.equal(invalidRes.code, 'INVALID_URL');

    // 2. 413 MEDIA_TOO_LARGE
    const res413 = await inspectMediaUrl(
      `https://cdn.example.com/huge.mp4?secret=${urlSecretSentinel}`,
      {
        fetchFn: async () =>
          makeJsonResponse(
            {
              requestId: 'req-413',
              error: {
                code: 'MEDIA_TOO_LARGE',
                message: 'Media exceeds the 100 MB limit.',
              },
            },
            { status: 413 }
          ),
      }
    );
    assert.equal(res413.status, 'error');
    assert.equal(res413.code, 'MEDIA_TOO_LARGE');

    // 3. 429 RATE_LIMITED with numeric Retry-After
    const res429 = await inspectMediaUrl(
      `https://cdn.example.com/clip.mp4?secret=${urlSecretSentinel}`,
      {
        fetchFn: async () =>
          makeJsonResponse(
            {
              requestId: 'req-429',
              error: { code: 'RATE_LIMITED', message: 'Too many requests.' },
            },
            { status: 429, headers: { 'Retry-After': '30' } }
          ),
      }
    );
    assert.equal(res429.status, 'error');
    assert.equal(res429.code, 'RATE_LIMITED');
    assert.match(res429.message, /30 seconds/);

    // 4. 415 UNSUPPORTED_MEDIA_TYPE
    const res415 = await inspectMediaUrl('https://cdn.example.com/archive.zip', {
      fetchFn: async () =>
        makeJsonResponse(
          {
            requestId: 'req-415',
            error: {
              code: 'UNSUPPORTED_MEDIA_TYPE',
              message: 'Unsupported MIME type application/zip.',
            },
          },
          { status: 415 }
        ),
    });
    assert.equal(res415.status, 'error');
    assert.equal(res415.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 5. inspectMediaUrl timeout
    const resTimeout = await inspectMediaUrl('https://cdn.example.com/slow.mp4', {
      timeoutMs: 20,
      fetchFn: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Timed out');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    assert.equal(resTimeout.status, 'error');
    assert.equal(resTimeout.code, 'UPSTREAM_TIMEOUT');
    assert.match(resTimeout.message, /timed out/i);

    // 6. Token response & error must not log token/URL sentinels
    const ticketRes = await requestDownloadTicket(
      `https://cdn.example.com/clip.mp4?secret=${urlSecretSentinel}`,
      'direct-source',
      {
        fetchFn: async () =>
          makeJsonResponse(
            {
              requestId: 'req-nolog',
              token: tokenSecretSentinel,
              downloadUrl: `/api/download?token=${tokenSecretSentinel}`,
              expiresAt: new Date(Date.now() + 120_000).toISOString(),
              expiresInSeconds: 120,
            },
            { status: 201 }
          ),
      }
    );
    assert.equal(ticketRes.ok, true);

    assert.equal(
      capturedLogs.some(
        (line) =>
          line.includes(urlSecretSentinel) || line.includes(tokenSecretSentinel)
      ),
      false,
      'Must never log sensitive URL query values or tokens via console.*'
    );
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    console.info = origInfo;
    console.debug = origDebug;
  }
});

test('N-1: ticket unsafe URL rejection, triggerBrowserDownload javascript: block & .click()/.remove(), and consumed ticket guard', async () => {
  // 1. Unsafe external downloadUrl rejected
  const unsafeTicket = await requestDownloadTicket(
    'https://cdn.example.com/demo.mp4',
    'direct-source',
    {
      fetchFn: async () =>
        makeJsonResponse(
          {
            requestId: 'req-unsafe',
            token: 'tok_unsafe_1234567890abcdef',
            downloadUrl: 'https://evil.example.com/phish?token=123',
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            expiresInSeconds: 120,
          },
          { status: 201 }
        ),
    }
  );
  assert.equal(unsafeTicket.ok, false);

  // 2. triggerBrowserDownload rejects javascript: URLs and tests appendChild -> click -> remove lifecycle
  let createCalls = 0;
  let appended = 0;
  let clicked = 0;
  let removed = 0;
  const createdAnchor: Record<string, unknown> = {
    style: {},
    click: () => {
      clicked += 1;
    },
    remove: () => {
      removed += 1;
    },
  };
  const mockDoc = {
    createElement: (tag: string) => {
      createCalls += 1;
      assert.equal(tag, 'a');
      return createdAnchor;
    },
    body: {
      appendChild: (node: unknown) => {
        appended += 1;
        assert.equal(node, createdAnchor);
        return node;
      },
    },
  } as unknown as Document;

  assert.equal(
    triggerBrowserDownload('javascript:alert(1)', 'x.mp4', mockDoc, 'mp4'),
    false
  );
  assert.equal(createCalls, 0);

  const ok = triggerBrowserDownload(
    '/api/download?token=tok_clean_lifecycle_123456',
    'sample-video.mp4',
    mockDoc,
    'mp4'
  );
  assert.equal(ok, true);
  assert.equal(createCalls, 1);
  assert.equal(appended, 1);
  assert.equal(clicked, 1);
  assert.equal(removed, 1);
  assert.equal(createdAnchor.rel, 'noopener noreferrer');
  assert.equal(createdAnchor.download, 'sample-video.mp4');

  // 3. initiateDownloadWithTicket consumed guard
  const validTicket = {
    requestId: 'req-consumed',
    token: 'tok_consumed_guard_1234567890abcdef',
    downloadUrl: '/api/download?token=tok_consumed_guard_1234567890abcdef',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    expiresInSeconds: 120,
  };
  let triggerCalls = 0;
  const consumedResult = initiateDownloadWithTicket(validTicket, {
    issuedMonotonicMs: 1_000,
    nowMonotonicMs: 2_000,
    consumed: true,
    triggerFn: () => {
      triggerCalls += 1;
      return true;
    },
  });
  assert.equal(consumedResult.ok, false);
  if (!consumedResult.ok) {
    assert.equal(consumedResult.reason, 'CONSUMED');
  }
  assert.equal(triggerCalls, 0);
});

test('N-2: delayed ticket response counts network RTT conservatively against monotonic TTL', async () => {
  let monotonicClock = 1_000;

  const res = await requestDownloadTicket(
    'https://cdn.example.com/slow-ticket.mp4',
    'direct-source',
    {
      monotonicNowFn: () => monotonicClock,
      fetchFn: async () => {
        // Simulate 10 seconds spent waiting for POST /api/download/ticket response
        monotonicClock += 10_000;
        return makeJsonResponse(
          {
            requestId: 'req-slow-rtt',
            token: 'tok_slow_rtt_1234567890abcdef',
            downloadUrl: '/api/download?token=tok_slow_rtt_1234567890abcdef',
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            expiresInSeconds: 120,
          },
          { status: 201 }
        );
      },
    }
  );

  assert.equal(res.ok, true);
  if (!res.ok) return;

  // Issued monotonic time must reflect pre-request time (1_000), not post-RTT (11_000)
  assert.equal(res.issuedMonotonicMs, 1_000);

  // At 105s post-receipt (116_000 - 1_000 = 115_000s total including 10s RTT): expired with 5s margin!
  assert.equal(
    isTicketExpired(
      {
        issuedMonotonicMs: res.issuedMonotonicMs,
        expiresInSeconds: 120,
      },
      { nowMonotonicMs: 116_000 }
    ),
    true
  );

  // Still valid right before 115s elapsed boundary
  assert.equal(
    isTicketExpired(
      {
        issuedMonotonicMs: res.issuedMonotonicMs,
        expiresInSeconds: 120,
      },
      { nowMonotonicMs: 115_999 }
    ),
    false
  );
});

test('N-3: MediaPreviewCard synchronous cooldown guard blocks duplicate clicks in microtask gap before React commit', async () => {
  const preview = createSamplePreview();
  let ticketCalls = 0;
  let triggerCalls = 0;
  let resolveFirst!: (res: Response) => void;

  const harness = await mountComponent(
    React.createElement(MediaPreviewCard, {
      preview,
      onClear: () => {},
      cooldownMs: 60,
      triggerFn: () => {
        triggerCalls += 1;
        return true;
      },
      ticketOptions: {
        fetchFn: async () => {
          ticketCalls += 1;
          if (ticketCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveFirst = resolve;
            });
          }
          return makeJsonResponse(
            {
              requestId: `req-n3-${ticketCalls}`,
              token: `tok_n3_${ticketCalls}_1234567890abcdef12`,
              downloadUrl: `/api/download?token=tok_n3_${ticketCalls}_1234567890abcdef12`,
              expiresAt: new Date(Date.now() + 120_000).toISOString(),
              expiresInSeconds: 120,
            },
            { status: 201 }
          );
        },
      },
    })
  );

  try {
    const rawButton = harness.findButton(/Download MP4/)!;
    assert.ok(rawButton);

    // Click once to start ticket fetch
    await act(async () => {
      rawButton.click();
    });
    assert.equal(ticketCalls, 1);

    // Resolve ticket and immediately dispatch raw DOM clicks within the same microtask / pre-cooldown window
    await act(async () => {
      resolveFirst(
        makeJsonResponse(
          {
            requestId: 'req-n3-1',
            token: 'tok_n3_1_1234567890abcdef12',
            downloadUrl: '/api/download?token=tok_n3_1_1234567890abcdef12',
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            expiresInSeconds: 120,
          },
          { status: 201 }
        )
      );
      await Promise.resolve();
      // Even if a caller triggers the button reference directly right after `finally`, cooldownUntilRef blocks it
      rawButton.disabled = false;
      rawButton.click();
      rawButton.click();
      await flushMicrotasks();
    });

    assert.equal(ticketCalls, 1);
    assert.equal(triggerCalls, 1);

    // After cooldown expires, intentional Request New Ticket still works cleanly
    await act(async () => {
      await new Promise((r) => setTimeout(r, 75));
    });
    const retryBtn = harness.findButton(/Request New Ticket/);
    assert.ok(retryBtn);
    await harness.clickButton(retryBtn);
    await act(async () => {
      await flushMicrotasks();
    });
    assert.equal(ticketCalls, 2);
    assert.equal(triggerCalls, 2);
  } finally {
    await harness.unmount();
  }
});

test('N-1: MediaPreviewCard omitted size fallback & canonicalUrl exclusion plus Features/UI copy checks', () => {
  const noSizePreview = createSamplePreview({
    canonicalUrl: 'https://cdn.example.com/live/audio.mp3?secret=private-query',
    filename: undefined,
    title: 'Audio Track',
    contentType: 'audio/mpeg',
    contentLengthBytes: undefined,
    acceptsRanges: false,
    formats: [
      {
        id: 'direct-mp3',
        label: 'Original MP3 Audio',
        quality: 'Original Stream',
        extension: 'mp3',
        type: 'audio',
        mimeType: 'audio/mpeg',
        bitrateOrResolution: 'Original stream',
        requiresProcessing: false,
      },
    ],
  });

  const cardHtml = renderToStaticMarkup(
    React.createElement(MediaPreviewCard, {
      preview: noSizePreview,
      onClear: () => {},
    })
  );
  assert.match(cardHtml, /Audio Track/);
  assert.match(cardHtml, /audio\/mpeg/);
  assert.match(cardHtml, /Size not reported by server/);
  assert.match(cardHtml, /Sequential stream/);
  assert.equal(cardHtml.includes('Simulated Demo Preview'), false);
  assert.equal(cardHtml.includes('Phase 1 Interface Ready'), false);
  assert.equal(cardHtml.includes('https://cdn.example.com/live/audio.mp3'), false);
  assert.equal(cardHtml.includes('private-query'), false);

  assert.equal(formatMediaBytes(undefined), 'Size not reported');
  assert.equal(formatMediaDuration(65), '1:05');
  assert.equal(isSafeDownloadEndpointUrl('/api/download?token=tok_abc123'), true);

  const supported = SUPPORTED_PLATFORMS.filter((p) => p.availability === 'supported');
  const restricted = SUPPORTED_PLATFORMS.filter((p) => p.availability === 'restricted');
  assert.equal(supported.length, 1);
  assert.equal(supported[0]?.id, 'direct');
  assert.equal(restricted.length, 9);

  const featuresHtml = renderToStaticMarkup(React.createElement(Features));
  assert.equal(featuresHtml.includes('1080p'), false);
  assert.equal(featuresHtml.includes('320k'), false);
  assert.match(featuresHtml, /Direct Streams/);

  const navHtml = renderToStaticMarkup(React.createElement(Navbar, { onOpenPolicy: () => {} }));
  assert.equal(navHtml.includes('Phase 1 Frontend'), false);
  assert.match(navHtml, /Direct Media Live/);

  const footerHtml = renderToStaticMarkup(React.createElement(Footer, { onOpenPolicy: () => {} }));
  assert.equal(footerHtml.includes('Phase 1 Frontend'), false);
  assert.equal(footerHtml.includes('Target: main branch'), false);

  const howHtml = renderToStaticMarkup(React.createElement(HowItWorks));
  assert.equal(howHtml.includes('favorite platform'), false);
  assert.match(howHtml, /Restricted social platforms are blocked/);

  const platformsHtml = renderToStaticMarkup(React.createElement(PlatformList));
  assert.match(platformsHtml, /Active/);
  assert.match(platformsHtml, /Restricted/);

  const aboutHtml = renderToStaticMarkup(React.createElement(AboutSection));
  assert.equal(aboutHtml.includes('simulated demo mode'), false);

  const guard = new InspectSubmissionGuard();
  assert.equal(guard.isInFlight(), false);
});
