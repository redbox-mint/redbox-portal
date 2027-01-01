import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import rateLimit from '@fastify/rate-limit';
import fastify from 'fastify';
import { compressPublicResponse } from '../../../src/http/fastify/responseCompression.js';
import { sendAssetFile } from '../../../src/http/fastify/assets.js';

const text = 'public example. '.repeat(256);
const bytes = Buffer.from(text);

describe('Opt-in native response compression', () => {
  const app = fastify();
  let directory: string;
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'redbox-compression-'));
    const file = join(directory, 'app.js');
    await writeFile(file, bytes);
    app.addHook('onSend', compressPublicResponse);
    await app.register(rateLimit, { global: false });
    for (const [url, compress] of [
      ['/asset', true],
      ['/identity', false],
    ] as const) {
      app.get(url, { config: { rateLimit: { max: 16, timeWindow: 60_000 } } }, async (request, reply) => {
        if (compress) reply.header('Cache-Control', 'public, immutable');
        await sendAssetFile(request, reply, file, compress);
        return reply;
      });
    }
    app.get('/sample/:kind', async (request, reply) => {
      const { kind } = request.params as { kind: string };
      reply.type('text/plain').header('Cache-Control', 'public, max-age=600').header('Vary', 'Origin');
      switch (kind) {
        case 'short':
          return 'small';
        case 'large':
          return Buffer.alloc(8 * 1024 * 1024 + 1);
        case 'stream':
          return Readable.from([bytes]);
        case 'sse':
          reply.type('text/event-stream');
          break;
        case 'image':
          reply.type('image/png');
          break;
        case 'attachment':
          reply.header('Content-Disposition', 'attachment; filename="list.csv"');
          break;
        case 'streaming':
          reply.header('X-Accel-Buffering', 'no');
          break;
        case 'encoded':
          reply.header('Content-Encoding', 'identity');
          break;
        case 'partial':
          reply.code(206);
          break;
        case 'digest':
          reply.header('Content-Digest', 'test');
          break;
        case 'etag':
          reply.header('ETag', '"strong"');
          break;
        case 'cookie':
          reply.header('Set-Cookie', 'token=test');
          break;
        case 'auth':
          reply.header('Vary', 'Authorization, Cookie');
          break;
        case 'private':
          reply.header('Cache-Control', 'private');
          break;
        case 'unclassified':
          reply.removeHeader('Cache-Control');
          break;
        case 'nostore':
          reply.header('Cache-Control', 'no-store');
          break;
        case 'unchanged':
          reply.header('Cache-Control', 'public, no-transform');
          break;
        case 'buffer':
          return bytes;
        default:
          reply.header('Content-Length', bytes.length);
      }
      return text;
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  for (const [encoding, decode] of Object.entries({
    gzip: gunzipSync,
    br: brotliDecompressSync,
    deflate: inflateSync,
  })) {
    it('negotiates ' + encoding + ' for public text, buffers and static files', async () => {
      for (const url of ['/sample/text', '/sample/buffer', '/asset']) {
        const result = await app.inject({ url, headers: { 'accept-encoding': encoding } });
        assert.equal(result.statusCode, 200);
        assert.equal(result.headers['content-encoding'], encoding);
        assert.deepEqual(decode(result.rawPayload), bytes);
        assert.equal(result.headers.vary, url === '/asset' ? 'Accept-Encoding' : 'Origin, Accept-Encoding');
        if (result.headers['content-length'])
          assert.equal(Number(result.headers['content-length']), result.rawPayload.length);
      }
    });
  }
  it('honours quality values and identity while keeping negotiation visible to caches', async () => {
    for (const [ask, expected] of [
      ['gzip;q=0, br', 'br'],
      ['identity', undefined],
      ['gzip;q=0', undefined],
    ] as const) {
      const result = await app.inject({ url: '/sample/text', headers: { 'accept-encoding': ask } });
      assert.equal(result.headers['content-encoding'], expected);
      assert.equal(result.headers.vary, 'Origin, Accept-Encoding');
    }
  });
  it('limits repeated static file reads independently of other clients', async () => {
    const options = { url: '/asset', remoteAddress: '192.0.2.1' };
    for (let i = 0; i < 16; i++) assert.equal((await app.inject(options)).statusCode, 200);
    assert.equal((await app.inject(options)).statusCode, 429);
    assert.equal((await app.inject({ url: '/asset' })).statusCode, 200);
  });

  it('preserves static opt-out, byte ranges, freshness and HEAD', async () => {
    const headers = { 'accept-encoding': 'gzip' };
    const disabled = await app.inject({ url: '/identity', headers });
    assert.deepEqual(disabled.rawPayload, bytes);
    assert.equal(disabled.headers.vary, undefined);
    const partial = await app.inject({ url: '/asset', headers: { ...headers, range: 'bytes=0-1700' } });
    assert.equal(partial.statusCode, 206);
    assert.deepEqual(partial.rawPayload, bytes.subarray(0, 1701));
    const fresh = await app.inject({
      url: '/asset',
      headers: { ...headers, 'if-modified-since': String(disabled.headers['last-modified']) },
    });
    assert.equal(fresh.statusCode, 304);
    assert.equal(fresh.headers.vary, 'Accept-Encoding');
    const head = await app.inject({ method: 'HEAD', url: '/asset', headers });
    assert.equal(head.headers['content-encoding'], undefined);
    assert.equal(head.rawPayload.length, 0);
  });
  it('leaves private, conditional, streamed and out-of-bounds responses untouched', async () => {
    for (const kind of [
      'short',
      'large',
      'stream',
      'sse',
      'image',
      'attachment',
      'streaming',
      'encoded',
      'partial',
      'etag',
      'digest',
      'cookie',
      'auth',
      'private',
      'unclassified',
      'nostore',
      'unchanged',
    ]) {
      const result = await app.inject({ url: '/sample/' + kind, headers: { 'accept-encoding': 'gzip' } });
      assert.equal(result.statusCode, kind === 'partial' ? 206 : 200, kind);
      assert.equal(result.headers['content-encoding'], kind === 'encoded' ? 'identity' : undefined, kind);
      if (kind === 'etag') assert.equal(result.headers.etag, '"strong"');
    }
    for (const extra of [
      { authorization: 'Bearer test' },
      { cookie: 'sid=test' },
      { range: 'bytes=0-100' },
      { 'cache-control': 'no-transform' },
    ]) {
      const result = await app.inject({ url: '/sample/text', headers: { 'accept-encoding': 'gzip', ...extra } });
      assert.deepEqual(result.rawPayload, bytes);
    }
  });
});
