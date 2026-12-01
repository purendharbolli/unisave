import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InspectRequestSchema,
  CreateJobRequestSchema,
  InspectResponseSchema,
  IntegrationStatusSchema,
  ApiErrorResponseSchema,
} from '../contracts';

test('InspectRequestSchema accepts valid trimmed URLs and rejects empty or oversized input', () => {
  const valid = InspectRequestSchema.safeParse({ url: '  https://cdn.example.com/video.mp4  ' });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.url, 'https://cdn.example.com/video.mp4');
  }

  const empty = InspectRequestSchema.safeParse({ url: '   ' });
  assert.equal(empty.success, false);

  const tooLong = InspectRequestSchema.safeParse({ url: `https://example.com/${'a'.repeat(2050)}` });
  assert.equal(tooLong.success, false);
});

test('IntegrationStatusSchema enforces Milestone 2 statuses', () => {
  for (const status of ['SUPPORTED', 'RESTRICTED', 'UNSUPPORTED', 'TEMPORARILY_UNAVAILABLE']) {
    assert.equal(IntegrationStatusSchema.safeParse(status).success, true);
  }
  assert.equal(IntegrationStatusSchema.safeParse('available').success, false);
});

test('CreateJobRequestSchema validates formatId pattern', () => {
  const valid = CreateJobRequestSchema.safeParse({
    url: 'https://cdn.example.com/clip.mp4',
    formatId: 'audio-mp3-320',
  });
  assert.equal(valid.success, true);

  const badFormat = CreateJobRequestSchema.safeParse({
    url: 'https://cdn.example.com/clip.mp4',
    formatId: '../etc/passwd',
  });
  assert.equal(badFormat.success, false);
});

test('InspectResponseSchema and ApiErrorResponseSchema validate structured payloads', () => {
  const inspectOk = InspectResponseSchema.safeParse({
    requestId: 'req_123',
    canonicalUrl: 'https://cdn.example.com/sample.mp4',
    platformId: 'direct',
    platformName: 'Direct URLs',
    integrationStatus: 'SUPPORTED',
    integrationMode: 'direct_url',
    media: {
      title: 'sample.mp4',
      filename: 'sample.mp4',
      contentType: 'video/mp4',
      contentLengthBytes: 1024000,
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
          sizeBytes: 1024000,
          bitrateOrResolution: 'Original stream',
          requiresProcessing: false,
        },
      ],
    },
  });
  assert.equal(inspectOk.success, true);

  const errOk = ApiErrorResponseSchema.safeParse({
    requestId: 'req_456',
    error: {
      code: 'BLOCKED_TARGET',
      message: 'Blocked internal IP',
    },
  });
  assert.equal(errOk.success, true);
});
