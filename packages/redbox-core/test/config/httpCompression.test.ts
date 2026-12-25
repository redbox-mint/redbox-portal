import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { rateLimit } from 'express-rate-limit';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime } from '../../src/application';
import { ExpressHost } from '../../src/http/express/ExpressHost';
import { PageArtifacts } from '../../src/pages/Artifacts';
import { mountStaticPageArtifacts } from '../../src/http/express/pageAssets';
import { pageResponseHeaders } from '../../src/http/express/pageHeaders';
import express from 'express';
import { gzipSync } from 'node:zlib';

// The portal has no compression switch. Exercise the installed Express middleware
// with explicit deployment options, without depending on process-wide settings.
type Compression = {
  (options: { filter(req: express.Request, res: express.Response): boolean }): express.RequestHandler;
  filter(req: express.Request, res: express.Response): boolean;
};
const compression: Compression = require('compression');

const request = require('supertest');
let expect: Chai.ExpectStatic;

describe('Express compression middleware contract', function () {
  const text = 'Compressible portal response. '.repeat(200);

  before(async function () { ({ expect } = await import('chai')); });

  function app(headers: Record<string, string> = {}, status = 200, enabled: boolean | string = true) {
    const server = express();
    if (String(enabled) === 'true') {
      server.use(compression({
        filter(req, res) {
          return res.statusCode !== 206 && !req.headers.range &&
            !res.hasHeader('Content-Disposition') && res.getHeader('X-Accel-Buffering') !== 'no' &&
            !String(res.getHeader('Content-Type')).startsWith('text/event-stream') &&
            compression.filter(req, res);
        },
      }));
    }
    server.get('/response', (_req, res) => {
      res.set({ 'Content-Type': 'text/plain', ...headers });
      res.status(status).send(headers['Content-Encoding'] ? gzipSync(text) : text);
    });
    return server;
  }

  it('negotiates gzip by default and leaves identity requests unchanged', async function () {
    const server = app();
    const zipped = await request(server).get('/response').set('Accept-Encoding', 'gzip').expect(200);
    expect(zipped.headers['content-encoding']).to.equal('gzip');
    expect(zipped.text).to.equal(text);
    const plain = await request(server).get('/response').set('Accept-Encoding', 'identity').expect(200);
    expect(plain.headers['content-encoding']).to.equal(undefined);
    expect(plain.text).to.equal(text);
  });

  it('honors explicit boolean and string compression options', async function () {
    for (const enabled of [true, 'true', false, 'false']) {
      const response = await request(app({}, 200, enabled)).get('/response').set('Accept-Encoding', 'gzip');
      expect(response.headers['content-encoding']).to.equal(String(enabled) === 'true' ? 'gzip' : undefined);
      expect(response.text).to.equal(text);
    }
  });


  it('compresses a response from a nested Express router', async function () {
    const parent = express();
    parent.use('/nested', app());
    const response = await request(parent).get('/nested' + '/response').set('Accept-Encoding', 'gzip').expect(200);
    expect(response.headers['content-encoding']).to.equal('gzip');
    expect(response.text).to.equal(text);
  });

  it('negotiates gzip, varies by encoding and preserves security/session/cache headers', async function () {
    const response = await request(app({
      'Set-Cookie': 'session=existing; HttpOnly; SameSite=Lax',
      'Content-Security-Policy': "script-src 'nonce-test-nonce'",
      'Cache-Control': 'private, max-age=600',
      Vary: 'Origin',
    })).get('/response').set('Accept-Encoding', 'gzip').expect(200);
    expect(response.headers['content-encoding']).to.equal('gzip');
    expect(response.headers.vary).to.include('Origin').and.include('Accept-Encoding');
    expect(response.headers['set-cookie'][0]).to.include('session=existing');
    expect(response.headers['content-security-policy']).to.equal("script-src 'nonce-test-nonce'");
    expect(response.headers['cache-control']).to.equal('private, max-age=600');
    expect(response.text).to.equal(text);
  });

  it('supports identity negotiation and deployment opt-out', async function () {
    const identity = await request(app()).get('/response').set('Accept-Encoding', 'identity');
    expect(identity.headers['content-encoding']).to.equal(undefined);
    expect(identity.headers.vary).to.include('Accept-Encoding');
    const disabled = await request(app({}, 200, false)).get('/response').set('Accept-Encoding', 'gzip');
    expect(disabled.headers['content-encoding']).to.equal(undefined);
    expect(disabled.text).to.equal(text);
  });

  const exclusions: Record<string, string>[] = [
    { 'Content-Type': 'text/event-stream' },
    { 'Content-Disposition': 'attachment; filename="export.csv"' },
    { 'X-Accel-Buffering': 'no' },
    { 'Cache-Control': 'no-transform' },
    { 'Content-Type': 'image/png' },
  ];
  for (const headers of exclusions) {
    it(`leaves ${JSON.stringify(headers)} uncompressed`, async function () {
      const response = await request(app(headers)).get('/response').set('Accept-Encoding', 'gzip');
      expect(response.headers['content-encoding']).to.equal(undefined);
    });
  }

  it('preserves existing encoding and range responses', async function () {
    const encoded = await request(app({ 'Content-Encoding': 'gzip' }))
      .get('/response').set('Accept-Encoding', 'gzip');
    expect(encoded.headers['content-encoding']).to.equal('gzip');
    expect(encoded.text).to.equal(text);
    const ranged = await request(app({}, 206)).get('/response')
      .set('Accept-Encoding', 'gzip').set('Range', 'bytes=0-100');
    expect(ranged.headers['content-encoding']).to.equal(undefined);
  });
});

describe('ExpressHost static delivery with and without deployment middleware', function () {
  for (const rootContext of ['', '/nested/portal']) {
    for (const withMiddleware of [false, true]) {
      it(`checks compression and the fourth request at ${rootContext || '/'} with middleware ${withMiddleware}`, async function () {
        this.timeout(15000);
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'host-delivery-'));
        const content = 'body { color: navy; }\n'.repeat(256);
        const owner = { config: {}, log: nothingLogger };
        const host = new ExpressHost(new ApplicationRuntime(owner), {
          owner,
          hostname: '127.0.0.1',
          port: 0,
          rootContext,
          prepare: async router => {
            if (withMiddleware) {
              router.use(rateLimit({ windowMs: 60000, limit: 3 }) as unknown as express.RequestHandler);
              router.use(compression({ filter: compression.filter }));
            }
            router.use(pageResponseHeaders({ sessionMaxAgeMs: 600000 }));
            mountStaticPageArtifacts(router, new PageArtifacts([directory], [directory]));
          },
        });
        try {
          await fs.writeFile(path.join(directory, 'delivery.css'), content);
          await host.initialize();
          await host.activate();
          const url = `http://127.0.0.1:${host.address()!.port}${rootContext}/delivery.css`;
          for (let index = 0; index < 4; index++) {
            const encoding = index === 1 ? 'identity' : 'gzip';
            const response = await fetch(url, { headers: { 'Accept-Encoding': encoding, Connection: 'close' } });
            const bytes = await response.text();
            if (withMiddleware && index === 3) {
              assert.equal(response.status, 429);
              assert.notEqual(bytes, content);
            } else {
              assert.equal(response.status, 200);
              assert.equal(response.headers.get('content-encoding'), withMiddleware && encoding === 'gzip' ? 'gzip' : null);
              assert.equal(response.headers.get('cache-control'), 'no-cache');
              assert.equal(bytes, content);
            }
          }
        } finally {
          try { await host.stop(); } finally { await fs.rm(directory, { recursive: true, force: true }); }
        }
      });
    }
  }
});
