import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MEDIA_SNIFF_BYTES,
  verifyMediaMagicBytes,
  verifyAndWrapMediaStream,
} from '../media-sniff';
import { SecurityValidationError } from '../url-security';

function makeFtyp(brand: string, compatBrand?: string): Uint8Array {
  const buf = new Uint8Array(24);
  const size = compatBrand ? 20 : 16;
  buf[3] = size;
  buf.set(Buffer.from('ftyp', 'ascii'), 4);
  buf.set(Buffer.from(brand, 'ascii'), 8);
  if (compatBrand) {
    buf.set(Buffer.from(compatBrand, 'ascii'), 16);
  }
  return buf;
}

function makeEbml(docType: 'webm' | 'matroska'): Uint8Array {
  const docBytes = Buffer.from(docType, 'ascii');
  const buf = new Uint8Array(16 + docBytes.length);
  buf.set([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01], 0);
  buf[9] = 0x42;
  buf[10] = 0x82;
  buf[11] = 0x80 | docBytes.length;
  buf.set(docBytes, 12);
  return buf;
}

function makeWav(): Uint8Array {
  const buf = new Uint8Array(16);
  buf.set(Buffer.from('RIFF', 'ascii'), 0);
  buf.set(Buffer.from('WAVE', 'ascii'), 8);
  return buf;
}

function makeOgg(): Uint8Array {
  const buf = new Uint8Array(28);
  buf.set(Buffer.from('OggS', 'ascii'), 0);
  buf[4] = 0x00;
  return buf;
}

function makeMp3Id3(): Uint8Array {
  const buf = new Uint8Array(16);
  buf.set(Buffer.from('ID3', 'ascii'), 0);
  buf[3] = 4; // ID3v2.4
  buf[4] = 0;
  buf[5] = 0;
  buf[9] = 0x20;
  return buf;
}

function makeMp3FrameSync(): Uint8Array {
  // MPEG-1 Layer III, 128 kbps (index 9), 44.1 kHz (index 0)
  return new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
}

function makeAdtsAac(): Uint8Array {
  // Sync 0xFFF, MPEG-4, layer 00, AAC-LC, 44.1kHz (idx 4), frame length 16
  return new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]);
}

test('verifyMediaMagicBytes accepts valid signatures for every supported media format', () => {
  assert.equal(verifyMediaMagicBytes(makeFtyp('isom'), 'video/mp4').extension, 'mp4');
  assert.equal(verifyMediaMagicBytes(makeFtyp('mp42'), 'video/mp4').mimeType, 'video/mp4');
  assert.equal(verifyMediaMagicBytes(makeFtyp('M4A '), 'audio/mp4').extension, 'm4a');
  assert.equal(verifyMediaMagicBytes(makeFtyp('qt  '), 'video/quicktime').extension, 'mov');
  assert.equal(verifyMediaMagicBytes(makeEbml('webm'), 'video/webm').extension, 'webm');
  assert.equal(verifyMediaMagicBytes(makeEbml('webm'), 'audio/webm').mimeType, 'audio/webm');
  assert.equal(verifyMediaMagicBytes(makeEbml('matroska'), 'video/x-matroska').extension, 'mkv');
  assert.equal(verifyMediaMagicBytes(makeOgg(), 'audio/ogg').extension, 'ogg');
  assert.equal(verifyMediaMagicBytes(makeWav(), 'audio/wav').extension, 'wav');
  assert.equal(verifyMediaMagicBytes(makeWav(), 'audio/x-wav').mimeType, 'audio/wav');
  assert.equal(verifyMediaMagicBytes(makeMp3Id3(), 'audio/mpeg').extension, 'mp3');
  assert.equal(verifyMediaMagicBytes(makeMp3FrameSync(), 'audio/mp3').mimeType, 'audio/mpeg');
  assert.equal(verifyMediaMagicBytes(makeAdtsAac(), 'audio/aac').extension, 'm4a');
  assert.equal(
    verifyMediaMagicBytes(Buffer.from('ADIF\x00\x00\x00\x00'), 'audio/aac').mimeType,
    'audio/aac'
  );
});

test('verifyMediaMagicBytes rejects HTML, SVG, PDF, ZIP, executables, scripts, images, and cross-format spoofs', () => {
  const maliciousPayloads: Uint8Array[] = [
    Buffer.from('<!DOCTYPE html><html><body>fake</body></html>'),
    Buffer.from('\ufeff  \n<html><script>alert(1)</script></html>'),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'),
    Buffer.from('%PDF-1.7\n%binary'),
    new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]), // ZIP
    new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), // PE/MZ exe
    new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), // ELF
    Buffer.from('#!/bin/sh\ncurl evil.com\n'),
    Buffer.from('{"error":"not media"}'),
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG
    new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), // JPEG
    makeFtyp('heic'), // HEIC image brand disguised as MP4
    new Uint8Array([0x00, 0x01]), // Too short
  ];

  for (const payload of maliciousPayloads) {
    assert.throws(
      () => verifyMediaMagicBytes(payload, 'video/mp4'),
      (err: unknown) => err instanceof SecurityValidationError && err.code === 'UNSUPPORTED_MEDIA_TYPE' && err.statusCode === 415
    );
    assert.throws(
      () => verifyMediaMagicBytes(payload, 'audio/mpeg'),
      (err: unknown) => err instanceof SecurityValidationError && err.code === 'UNSUPPORTED_MEDIA_TYPE' && err.statusCode === 415
    );
  }

  // Cross-format spoofing: valid OGG claimed as MP4, valid WebM claimed as MKV
  assert.throws(
    () => verifyMediaMagicBytes(makeOgg(), 'video/mp4'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );
  assert.throws(
    () => verifyMediaMagicBytes(makeEbml('webm'), 'video/x-matroska'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );
});

test('verifyAndWrapMediaStream preserves every byte across chunks > 8 KB and cancels upstream immediately on invalid bytes', async () => {
  // 1. Valid 20 KB MP4 stream delivered in 2 chunks (12 KB + 8 KB): prefix > MAX_MEDIA_SNIFF_BYTES
  const header = makeFtyp('isom');
  const part1 = new Uint8Array(12 * 1024);
  part1.set(header, 0);
  part1.fill(0x55, header.length);
  const part2 = new Uint8Array(8 * 1024).fill(0xaa);

  const validSource = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(part1);
      c.enqueue(part2);
      c.close();
    },
  });

  const wrapped = await verifyAndWrapMediaStream(validSource, 'video/mp4; codecs="avc1"', 'video/mp4');
  assert.equal(wrapped.verified.mimeType, 'video/mp4');
  assert.equal(wrapped.verified.extension, 'mp4');
  assert.ok(part1.byteLength > MAX_MEDIA_SNIFF_BYTES);

  const delivered = new Uint8Array(await new Response(wrapped.stream).arrayBuffer());
  assert.equal(delivered.byteLength, part1.byteLength + part2.byteLength);
  assert.deepEqual(delivered.subarray(0, header.length), header);
  assert.equal(delivered[part1.byteLength - 1], 0x55);
  assert.equal(delivered[part1.byteLength], 0xaa);

  // 2. HTML disguised as video/mp4 cancels upstream immediately and never emits a downstream stream
  let cancelled = false;
  const evilSource = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(Buffer.from('<html><body>Phishing page</body></html>'));
    },
    cancel() {
      cancelled = true;
    },
  });

  await assert.rejects(
    () => verifyAndWrapMediaStream(evilSource, 'video/mp4', 'video/mp4'),
    (err: unknown) => err instanceof SecurityValidationError && err.code === 'UNSUPPORTED_MEDIA_TYPE' && err.statusCode === 415
  );
  assert.equal(cancelled, true);

  // 3. MIME drift between ticket and upstream GET response rejected
  let driftCancelled = false;
  const driftSource = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(makeOgg());
    },
    cancel() {
      driftCancelled = true;
    },
  });
  await assert.rejects(
    () => verifyAndWrapMediaStream(driftSource, 'audio/ogg', 'video/mp4'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );
  assert.equal(driftCancelled, true);
});

test('M-2: incremental verification handles late EBML DocType, extended >24B ftyp brands, split chunks, and truncated/malformed headers', async () => {
  // 1. Late Matroska EBML DocType appearing at offset 260 in 16-byte split chunks
  const docTypeBytes = Buffer.from('matroska', 'ascii');
  const lateMkv = new Uint8Array(320);
  lateMkv.set([0x1a, 0x45, 0xdf, 0xa3, 0x9f], 0); // EBML root
  lateMkv.fill(0xec, 5, 258); // Extended EBML Void/header padding
  lateMkv[258] = 0x42;
  lateMkv[259] = 0x82;
  lateMkv[260] = 0x80 | docTypeBytes.length;
  lateMkv.set(docTypeBytes, 261);
  // Segment starts later + trailing payload
  lateMkv.set([0x18, 0x53, 0x80, 0x67, 0x01, 0x02, 0x03], 280);

  const mkvStream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < lateMkv.length; i += 16) {
        c.enqueue(lateMkv.subarray(i, Math.min(i + 16, lateMkv.length)));
      }
      c.close();
    },
  });

  const verifiedMkv = await verifyAndWrapMediaStream(mkvStream, 'video/x-matroska', 'video/x-matroska');
  assert.equal(verifiedMkv.verified.mimeType, 'video/x-matroska');
  assert.equal(verifiedMkv.verified.extension, 'mkv');
  const mkvOut = new Uint8Array(await new Response(verifiedMkv.stream).arrayBuffer());
  assert.deepEqual(mkvOut, lateMkv);

  // 2. MOV compatible 'qt  ' brand appearing beyond byte 24 (at byte 36) in 12-byte chunks
  const extendedMov = new Uint8Array(64);
  extendedMov[3] = 44; // ftyp box size
  extendedMov.set(Buffer.from('ftyp', 'ascii'), 4);
  extendedMov.set(Buffer.from('isom', 'ascii'), 8);
  extendedMov.set(Buffer.from('iso2', 'ascii'), 16);
  extendedMov.set(Buffer.from('mp41', 'ascii'), 20);
  extendedMov.set(Buffer.from('avc1', 'ascii'), 24);
  extendedMov.set(Buffer.from('qt  ', 'ascii'), 36);

  const movStream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < extendedMov.length; i += 12) {
        c.enqueue(extendedMov.subarray(i, Math.min(i + 12, extendedMov.length)));
      }
      c.close();
    },
  });

  const verifiedMov = await verifyAndWrapMediaStream(movStream, 'video/quicktime', 'video/quicktime');
  assert.equal(verifiedMov.verified.extension, 'mov');
  const movOut = new Uint8Array(await new Response(verifiedMov.stream).arrayBuffer());
  assert.deepEqual(movOut, extendedMov);

  // 3. Truncated ftyp & EBML Segment before DocType cleanly fail 415
  const truncatedFtyp = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70])); // Only 8 bytes
      c.close();
    },
  });
  await assert.rejects(
    () => verifyAndWrapMediaStream(truncatedFtyp, 'video/mp4', 'video/mp4'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );

  // Segment begins before any DocType -> DocType ignored inside Segment
  const badMkv = new Uint8Array(64);
  badMkv.set([0x1a, 0x45, 0xdf, 0xa3, 0x18, 0x53, 0x80, 0x67, 0x42, 0x82, 0x88], 0);
  badMkv.set(Buffer.from('matroska', 'ascii'), 11);
  const badMkvStream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(badMkv);
      c.close();
    },
  });
  await assert.rejects(
    () => verifyAndWrapMediaStream(badMkvStream, 'video/x-matroska', 'video/x-matroska'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );
});

test('regression: whitespace-padded HTML/SVG split across tiny chunks and media/script polyglot checks', async () => {
  // 1. Whitespace-padded HTML split into 4-byte chunks rejects immediately once tag arrives
  let htmlCancelled = false;
  const paddedHtml = Buffer.from('            \t\r\n   <!DOCTYPE html><html><script>alert(1)</script></html>');
  const htmlStream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < paddedHtml.length; i += 4) {
        c.enqueue(paddedHtml.subarray(i, Math.min(i + 4, paddedHtml.length)));
      }
      c.close();
    },
    cancel() {
      htmlCancelled = true;
    },
  });
  await assert.rejects(
    () => verifyAndWrapMediaStream(htmlStream, 'video/mp4', 'video/mp4'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );
  assert.equal(htmlCancelled, true);

  // 2. Whitespace-padded SVG disguised as audio/ogg
  const paddedSvg = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(Buffer.from('   \n\t  <svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'));
      c.close();
    },
  });
  await assert.rejects(
    () => verifyAndWrapMediaStream(paddedSvg, 'audio/ogg', 'audio/ogg'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );

  // 3. Polyglot GIF/ZIP/ELF prefixes with media trailing bytes still rejected cleanly
  const polyglotZipMp4 = new Uint8Array(40);
  polyglotZipMp4.set([0x50, 0x4b, 0x03, 0x04], 0);
  polyglotZipMp4.set(makeFtyp('isom'), 12);
  assert.throws(
    () => verifyMediaMagicBytes(polyglotZipMp4, 'video/mp4'),
    (err: unknown) => err instanceof SecurityValidationError && err.statusCode === 415
  );
});
