import assert from 'node:assert/strict';
import express from 'express';
import * as path from 'path';
import { escapeHtmlText } from '@researchdatabox/sails-ng-common';

import { promises as asyncFs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime } from '../../src/application';
import { ExpressHost, HttpIdentity, prepareHttpMiddleware, httpErrorHandler } from '../../src/http/express';
import fs from 'node:fs';
import os from 'node:os';
import { PageArtifacts } from '../../src/pages/Artifacts';
import { mountStaticPageArtifacts } from '../../src/http/express/pageAssets';
import { pageResponseHeaders, isImmutableAssetPath } from '../../src/http/express/pageHeaders';
import { buildCompanionSendTokenConfig, buildCompanionSendTokenHtml } from '../../src/http/express/companionSendToken';
import { httpBodyParser } from '../../src/http/express/middleware';
import { emailAdminParser, emailAdminRequest } from '../../src/http/express/emailTemplates';
import { createFigshareBoundary } from '../../src/http/express/figshareRecords';
const supertest = require('supertest');
let expect!: Chai.ExpectStatic;

describe('HTTP config security helpers', function () {
  before(async function () {
    ({ expect } = await import('chai'));
  });

  describe('Companion send-token response', function () {
    it('should escape malicious provider values out of inert HTML text content', function () {
      const appUrl = 'https://portal.example.edu/default/rdmp';
      const provider = 'drive</script><script>alert(1)</script>';
      const html = buildCompanionSendTokenHtml(appUrl, provider);
      const expectedConfigJson = escapeHtmlText(JSON.stringify(buildCompanionSendTokenConfig(appUrl, provider)));

      expect(html).to.include('<div hidden id="companion-send-token-config">');
      expect(html).not.to.include('drive</script><script>alert(1)</script>');
      expect(html).to.include(expectedConfigJson);
    });

    it('should normalize configured appUrl to an origin', function () {
      const config = buildCompanionSendTokenConfig('https://portal.example.edu/default/rdmp?x=1', 'drive');

      expect(config.targetOrigin).to.equal('https://portal.example.edu');
      expect(config.provider).to.equal('drive');
      expect(config.secureCookie).to.equal(true);
    });

    it('should keep invalid appUrl as inert data without executing injected HTML', function () {
      const html = buildCompanionSendTokenHtml('"><img src=x onerror=alert(1)>', 'drive');

      expect(html).not.to.include('"><img src=x onerror=alert(1)>');
      expect(html).to.include('&quot;targetOrigin&quot;:&quot;\\&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&quot;');
    });

    it('should mark HTTPS send-token cookies as Secure', function () {
      const appUrl = 'https://portal.example.edu';
      const provider = 'onedrive';
      const html = buildCompanionSendTokenHtml(appUrl, provider);
      const expectedConfigJson = escapeHtmlText(JSON.stringify(buildCompanionSendTokenConfig(appUrl, provider)));

      expect(html).to.include("config.secureCookie?'; Secure':''");
      expect(html).to.include(expectedConfigJson);
    });
  });

  describe('branding static routing path helpers', function () {

    it('resolves safe nested files and rejects traversal, hidden files and escaping symlinks', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-path-'));
      try {
        const root = path.join(dir, 'public');
        const relative = 'assets/app.js';
        const target = path.join(root, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, 'asset');
        const files = new PageArtifacts([root], [root]);
        expect(files.find(files.assets, relative)).to.equal(target);
        const router = express.Router();
        mountStaticPageArtifacts(router, files);
        const app = express().use(router);
        await supertest(app).get('/' + 'assets/app.js?cache=1').expect(200, 'asset');
        for (const segment of ['default', 'rdmp_portal-1']) {
          fs.mkdirSync(path.join(root, segment), { recursive: true });
          fs.writeFileSync(path.join(root, segment, 'file.txt'), 'ok');
          await supertest(app).get('/' + segment + '/file.txt').expect(200, 'ok');
        }
        const outside = path.join(dir, 'private.txt');
        fs.writeFileSync(outside, 'private');
        fs.symlinkSync(outside, path.join(root, 'alias'));
        fs.writeFileSync(path.join(root, '.hidden'), 'private');
        for (const name of ['../default', '%2e%2e', 'default<script>', '', '../secrets.txt', '%2e%2e/secrets.txt', '/absolute/path', 'assets/%2e%2e/secrets.txt', '../private.txt', '.hidden', 'alias']) {
          expect(files.find(files.assets, decodeURIComponent(name))).to.equal(undefined);
        }
        for (const url of ['/alias', '/.hidden', '/%2e%2e%2fprivate.txt', '/assets/%2e%2e%2fprivate.txt']) {
          await supertest(app).get(url).expect(404);
        }
        await supertest(app).get('/%ZZ').expect(400);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
    it('should only mark fingerprinted static asset paths as immutable', function () {
      expect(isImmutableAssetPath('/default/default/angular/form/browser/main-IJTXDIZ5.js')).to.equal(true);
      expect(isImmutableAssetPath('/default/default/angular/form/browser/styles-5INURTSO.css')).to.equal(true);
      expect(isImmutableAssetPath('/default/default/js/index.bundle.js')).to.equal(false);
      expect(isImmutableAssetPath('/default/default/js/jquery.min.js')).to.equal(false);
      expect(isImmutableAssetPath('/default/default/images/logo.png')).to.equal(false);
    });
  });

  describe('declared static routing path protection', () => {
    let directory: string;
    let artifacts: PageArtifacts;
    beforeEach(async () => {
      directory = await asyncFs.mkdtemp(path.join(os.tmpdir(), 'redbox-static-path-'));
      await asyncFs.mkdir(path.join(directory, 'default/rdmp_portal-1/assets'), { recursive: true });
      await asyncFs.writeFile(path.join(directory, 'default/rdmp_portal-1/assets/app.js'), 'safe');
      artifacts = new PageArtifacts([directory], [directory]);
    });
    afterEach(async () => asyncFs.rm(directory, { recursive: true, force: true }));
    function request() {
      const app = express();
      mountStaticPageArtifacts(app, artifacts);
      return supertest(app);
    }
    it('accepts simple branding and portal segments', async () => {
      expect((await request().get('/default/rdmp_portal-1/assets/app.js').expect(200)).text).to.equal('safe');
    });
    it('rejects malicious branding and portal segments', async () => {
      for (const name of ['../default', '%2e%2e', 'default<script>', ''])
        expect(artifacts.find(artifacts.assets, `${name}/rdmp/assets/app.js`)).to.equal(undefined);
    });
    it('excludes query data from resource paths and rejects traversal', async () => {
      expect((await request().get('/default/rdmp_portal-1/assets/app.js?cache=1').expect(200)).text).to.equal('safe');
      for (const name of ['../secrets.txt', '%2e%2e/secrets.txt', '/absolute/path', 'assets/%2e%2e/secrets.txt'])
        expect(artifacts.find(artifacts.assets, name)).to.equal(undefined);
    });
    it('resolves assets only under declared roots', () => {
      expect(artifacts.find(artifacts.assets, 'default/rdmp_portal-1/assets/app.js')).to.equal(
        path.join(directory, 'default/rdmp_portal-1/assets/app.js')
      );
      expect(artifacts.find(artifacts.assets, 'default/../../secrets.txt')).to.equal(undefined);
    });
    it('marks only fingerprinted static paths immutable', () => {
      expect(isImmutableAssetPath('/default/default/angular/form/browser/main-ABC123DEF.js')).to.equal(false);
      expect(isImmutableAssetPath('/default/default/angular/form/browser/styles-ABC123DEF.css')).to.equal(false);
      expect(isImmutableAssetPath('/default/default/angular/form/browser/main-IJTXDIZ5.js')).to.equal(true);
      expect(isImmutableAssetPath('/default/default/angular/form/browser/styles-5INURTSO.css')).to.equal(true);
      for (const name of [
        '/default/default/js/index.bundle.js',
        '/default/default/js/jquery.min.js',
        '/default/default/images/logo.png',
        '/api/main-ABC123DEF.js',
      ])
        expect(isImmutableAssetPath(name)).to.equal(false);
    });
  });

  describe('owned cache-control response headers', () => {
    let directory: string;
    beforeEach(async () => {
      directory = await asyncFs.mkdtemp(path.join(os.tmpdir(), 'header-owner-'));
    });
    afterEach(async () => asyncFs.rm(directory, { recursive: true, force: true }));
    function headers(
      pathname: string,
      session: { cookie?: { maxAge?: number } } | false = { cookie: { maxAge: 600000 } },
      noCache: string[] = [],
      publicUrl = 'https://portal.example.edu',
      artifact = false
    ) {
      const app = express();
      const input = { sessionMaxAgeMs: session ? session.cookie?.maxAge : undefined, noCache, publicUrl };
      app.use(pageResponseHeaders(input));
      if (artifact) {
        const file = path.join(directory, pathname);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '/* header owner */');
        mountStaticPageArtifacts(app, new PageArtifacts([directory], [directory]), input);
      }
      app.use((_req, res) => { res.status(artifact ? 404 : 200).end(); });
      return supertest(app).get(pathname).expect(200);
    }
    it('preserves immutable caching for fingerprinted Angular artifacts', async () => {
      const response = await headers('/default/default/angular/form/browser/main-IJTXDIZ5.js', undefined, [], undefined, true);
      expect(response.headers['cache-control']).to.equal('public, max-age=31536000, immutable');
      expect(response.headers.pragma).to.equal(undefined);
      expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
    });
    it('keeps a bundle-shaped page private until an artifact resolves', async () => {
      const response = await headers('/default/default/angular/form/browser/main-IJTXDIZ5.js');
      expect(response.headers['cache-control']).to.equal('max-age=600, private');
      expect(response.headers.pragma).to.equal('no-cache');
    });
    it('preserves private session-age caching for unversioned bundles', async () => {
      const response = await headers('/default/default/js/index.bundle.js');
      expect(response.headers['cache-control']).to.equal('max-age=600, private');
      expect(response.headers.pragma).to.equal('no-cache');
      expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
    });
    it('omits the HTTPS-only opener policy on a configured HTTP origin despite forwarded protocol headers', async () => {
      const response = await headers('/default/default/js/index.bundle.js', false, [], 'http://redboxportal:1500').set(
        'X-Forwarded-Proto',
        'https'
      );
      expect(response.headers['cross-origin-opener-policy']).to.equal(undefined);
      expect(response.headers['cache-control']).to.equal('max-age=31536000, private');
    });
    it('retains the opener policy for a configured HTTPS origin despite forwarded HTTP headers', async () => {
      const response = await headers('/default/default/js/index.bundle.js').set('X-Forwarded-Proto', 'http');
      expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
    });
    for (const { description, session, expected } of [
      { description: 'zero-age fallback', session: { cookie: { maxAge: 0 } }, expected: 'max-age=31536000, private' },
      { description: 'positive cookie age', session: { cookie: { maxAge: 600000 } }, expected: 'no-cache, no-store' },
      { description: 'unset cookie age', session: { cookie: {} }, expected: 'no-cache, no-store' },
      { description: 'unset cookie config', session: {}, expected: 'no-cache, no-store' },
      { description: 'no cookie lifetime', session: false as const, expected: 'no-cache, no-store' },
    ])
      it(`honors configured no-cache suffixes with ${description}`, async () => {
        expect(
          (await headers('/default/default/js/index.bundle.js', session, ['/js/index.bundle.js'])).headers[
            'cache-control'
          ]
        ).to.equal(expected);
      });
  });

  describe('body parser skip path helpers', function () {
    it('defers malformed JSON to validation only on registered Figshare administration POST paths', async () => {
        for (const prefix of ['', '/portal/root']) {

        const app = express();
        const router = express.Router();
        const boundary = createFigshareBoundary({
          enabled: () => true, portals: ['portal'], csrf: { protect: (_req, _res, next) => next() },
          translate: () => '', diagnostic: () => {},
        });
        router.use(boundary.visibility);
        const parse = httpBodyParser();
        router.use((req, res, next) => boundary.matches(req) ? next() : parse(req, res, next));
        app.use(prefix || '/', router);
      app.use((req, res) => res.json({ discarded: req.body === undefined }));
      app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(400).json({ parserError: true });
      });
          const target = prefix + '/brand/portal/api/figshare-admin/records/oid/';
          const request = (path: string) => supertest(app).post(path).type('json').send('{');
          await request(target + 'apply').expect(200, { discarded: true });
          await request(target + 'unregistered').expect(400, { parserError: true });
          await request(target.replace('figshare-admin', 'other') + 'apply').expect(400, { parserError: true });
        }
    });

    it('keeps unrelated form and multipart bodies outside the email admin parser', async () => {
        for (const root of ['', '/portal/root']) {

        const router = express.Router();
        router.use(emailAdminParser());
        const parse = httpBodyParser();
        router.use((req, res, next) => emailAdminRequest(req) ? next() : parse(req, res, next));
        router.use((req, res) => {
          if (!req.is('multipart/form-data')) return res.json({ body: req.body });
          const chunks: Buffer[] = [];
          req.on('data', chunk => chunks.push(chunk));
          req.on('end', () => res.json({ multipart: true, raw: Buffer.concat(chunks).toString() }));
        });
        const app = express().use(root || '/', router);
          const unrelated = `${root}/app/email-templates/recordmeta/rdmp`;
          const form = await supertest(app).post(unrelated).type('form').send({ title: 'Hello' }).expect(200);
          assert.deepEqual(form.body.body, { title: 'Hello' });
          const multipart = await supertest(app).post(unrelated).field('title', 'Multipart').expect(200);

        assert.match(multipart.body.raw, /name="title"/);
        assert(multipart.body.raw.includes('Multipart'));
          assert.equal(multipart.body.multipart, true);
          const upload = await supertest(app).post(`${root}/app/email-templates/record/oid/attach`)
            .field('title', 'Attachment').expect(200);
          assert.equal(upload.body.multipart, true);
          const admin = `${root}/brand/portal/app/email-templates/templates/notice/draft`;
          const parsed = await supertest(app).put(admin).send({ content: { subject: 'Draft' } }).expect(200);
          assert.deepEqual(parsed.body.body, { content: { subject: 'Draft' } });
          const malformed = await supertest(app).put(admin).set('Content-Type', 'application/json').send('{').expect(400);
          assert.equal(malformed.body.error.code, 'INVALID_TEMPLATE');
        }
    });

    async function parsed(url: string, patterns: string[]) {
      const app = express();
      app.use(emailAdminParser({ skipPaths: patterns }));
      app.use((req, res) => res.json({ parsed: req.body !== undefined }));
      const response = await supertest(app).post(url).send({ hello: 'world' }).expect(200);
      return response.body.parsed;
    }

    it('honors configured email exclusions and parses adjacent routes', async () => {
      const patterns = ['/:branding/:portal/app/email-templates/templates/:id/draft'];
      const target = '/a/p/app/email-templates/templates/notice/draft';
      expect(await parsed(target, patterns)).to.equal(false);
      expect(await parsed(target + '/extra', patterns)).to.equal(true);
      expect(await parsed(target + '?v=1', patterns)).to.equal(false);
      expect(await parsed(target.toUpperCase() + '////', patterns)).to.equal(false);
      expect(await parsed(target + '/', patterns)).to.equal(false);
      expect(await parsed(target.replace('/a/b/', '/other/tenant/'), patterns)).to.equal(false);
      expect(await parsed(target, [])).to.equal(true);
    });

    it('excludes only a configured stream root and its descendants from ordinary parsing', async () => {
      const app = express();
      app.use(httpBodyParser(['/stream']));
      app.use((req, res) => res.json({ parsed: req.body !== undefined }));
      for (const url of ['/stream', '/STREAM/part', '/stream?query=1', '/stream////']) {
        await supertest(app).post(url).send({ n: 1 }).expect(200, { parsed: false });
      }
      for (const url of ['/streaming', '/other/stream', '/other']) {
        await supertest(app).post(url).send({ n: 1 }).expect(200, { parsed: true });
      }
    });
  });
  describe('explicit raw parser mounts', () => {
    let host: ExpressHost;
    let url: string;
    afterEach(async () => host?.stop());
    async function fixture(exclusions: string[]) {
      const owner = { config: {}, log: nothingLogger };
      host = new ExpressHost(new ApplicationRuntime(owner), {
        owner,
        hostname: '127.0.0.1',
        port: 0,
        prepare: async router => {
          await prepareHttpMiddleware(router, {
            owner,
            identity: new HttpIdentity({
              one: async () => null,
              verifyPassword: async () => false,
              findByApiTokenHash: async () => null,
            }),
          session: { secret: randomBytes(32).toString('hex'), cookie: { secure: false } },
            log: nothingLogger,
            parserExclusions: exclusions,
          });
          router.use(express.raw({ type: 'application/json' }));
          router.use((req, res) =>
            res.json({
              raw: Buffer.isBuffer(req.body),
              value: Buffer.isBuffer(req.body) ? req.body.toString() : req.body,
            })
          );
          router.use(httpErrorHandler(nothingLogger));
        },
      });
      await host.initialize();
      await host.activate();
      url = `http://127.0.0.1:${host.address()!.port}`;
    }
    async function post(pathname: string) {
      const response = await fetch(url + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"value":"kept"}',
      });
      expect(response.status).to.equal(200);
      return response.json() as Promise<{ raw: boolean; value: unknown }>;
    }
    it('matches explicit raw mount boundaries, case and query/trailing slash handling', async () => {
      await fixture(['/default/rdmp/raw']);
      for (const pathname of [
        '/default/rdmp/raw',
        '/default/rdmp/raw/oid-1',
        '/DEFAULT/RDMP/raw?foo=bar',
        '/default/rdmp/raw/',
      ])
        expect((await post(pathname)).raw).to.equal(true);
      expect((await post('/default/rdmp/raw-other')).raw).to.equal(false);
      expect((await post('/raw')).raw).to.equal(false);
    });
    it('supports additional authored raw mounts beside upload mounts', async () => {
      await fixture(['/default/rdmp/raw', '/default/rdmp/hook/callback']);
      expect((await post('/default/rdmp/hook/callback')).raw).to.equal(true);
      expect((await post('/default/rdmp/raw')).raw).to.equal(true);
      expect((await post('/hook/callback')).raw).to.equal(false);
      expect((await post('/default/rdmp/hook/other')).raw).to.equal(false);
    });
    it('reads exclusions from application inputs without global configuration', async () => {
      await fixture(['/default/rdmp/hook/callback']);
      expect(await post('/default/rdmp/hook/callback')).to.deep.equal({ raw: true, value: '{"value":"kept"}' });
    });
    it('delegates non-matching requests to the owned Express parser', async () => {
      await fixture(['/default/rdmp/hook/callback']);
      expect(await post('/default/rdmp/hook/other')).to.deep.equal({ raw: false, value: { value: 'kept' } });
    });
  });
});
