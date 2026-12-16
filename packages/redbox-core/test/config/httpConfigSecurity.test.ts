import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import * as path from 'path';
import { escapeHtmlText } from '@researchdatabox/sails-ng-common';
import {
  buildCompanionSendTokenConfig,
  buildCompanionSendTokenHtml,
  http,
  isImmutableAssetPath,
  resolvePublicAssetPath,
  shouldSkipBodyParser,
  sanitizeStaticResourcePath,
  sanitizeStaticSegment
} from '../../src/config/http.config';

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
    it('should accept simple branding and portal segments', function () {
      expect(sanitizeStaticSegment('default')).to.equal('default');
      expect(sanitizeStaticSegment('rdmp_portal-1')).to.equal('rdmp_portal-1');
    });

    it('should reject malicious branding or portal segments', function () {
      expect(sanitizeStaticSegment('../default')).to.equal(null);
      expect(sanitizeStaticSegment('%2e%2e')).to.equal(null);
      expect(sanitizeStaticSegment('default<script>')).to.equal(null);
      expect(sanitizeStaticSegment('')).to.equal(null);
    });

    it('should sanitize resource paths and reject traversal', function () {
      expect(sanitizeStaticResourcePath('assets/app.js?cache=1')).to.equal('assets/app.js');
      expect(sanitizeStaticResourcePath('../secrets.txt')).to.equal(null);
      expect(sanitizeStaticResourcePath('%2e%2e/secrets.txt')).to.equal(null);
      expect(sanitizeStaticResourcePath('/absolute/path')).to.equal(null);
      expect(sanitizeStaticResourcePath('assets/%2e%2e/secrets.txt')).to.equal(null);
    });

    it('should resolve asset paths only under the public directory', function () {
      const publicBase = path.resolve('/tmp/redbox/.tmp/public');

      expect(resolvePublicAssetPath(publicBase, 'default', 'rdmp', 'assets/app.js')).to.equal(
        path.join(publicBase, 'default', 'rdmp', 'assets/app.js')
      );
      expect(resolvePublicAssetPath(publicBase, 'default', '..', '..', 'secrets.txt')).to.equal(null);
    });

    it('should only mark fingerprinted static asset paths as immutable', function () {
      expect(isImmutableAssetPath('/default/default/angular/form/browser/main-IJTXDIZ5.js')).to.equal(true);
      expect(isImmutableAssetPath('/default/default/angular/form/browser/styles-5INURTSO.css')).to.equal(true);
      expect(isImmutableAssetPath('/default/default/js/index.bundle.js')).to.equal(false);
      expect(isImmutableAssetPath('/default/default/js/jquery.min.js')).to.equal(false);
      expect(isImmutableAssetPath('/default/default/images/logo.png')).to.equal(false);
    });
  });

  describe('cache-control middleware', function () {
    let originalSessionConfig: unknown;
    let originalCustomConfig: unknown;

    beforeEach(function () {
      originalSessionConfig = (global as any).sails.config.session;
      originalCustomConfig = (global as any).sails.config.custom;
      (global as any).sails.config.session = { cookie: { maxAge: 600000 } };
      (global as any).sails.config.custom = { cacheControl: { noCache: [] } };
    });

    afterEach(function () {
      (global as any).sails.config.session = originalSessionConfig;
      (global as any).sails.config.custom = originalCustomConfig;
    });

    function runCacheControl(pathname: string): Record<string, string> {
      const headers: Record<string, string> = {};
      const req = { path: pathname } as any;
      const res = {
        set(name: string, value: string) {
          headers[name] = value;
          return this;
        },
        setHeader(name: string, value: number | string | readonly string[]) {
          headers[name] = Array.isArray(value) ? value.join(',') : String(value);
          return this;
        },
        removeHeader(name: string) {
          delete headers[name];
        }
      } as any;

      http.middleware.cacheControl?.(req, res, () => undefined);
      return headers;
    }

    it('should keep immutable caching for fingerprinted Angular bundles', function () {
      const headers = runCacheControl('/default/default/angular/form/browser/main-IJTXDIZ5.js');

      expect(headers['Cache-Control']).to.equal('public, max-age=31536000, immutable');
      expect(headers['Pragma']).to.equal(undefined);
      expect(headers['Cross-Origin-Opener-Policy']).to.equal('same-origin-allow-popups');
    });

    it('should fall back to non-immutable caching for unversioned js bundles', function () {
      const headers = runCacheControl('/default/default/js/index.bundle.js');

      expect(headers['Cache-Control']).to.equal('no-cache');
      expect(headers['Pragma']).to.equal('no-cache');
      expect(headers['Cross-Origin-Opener-Policy']).to.equal('same-origin-allow-popups');
    });

    for (const { description, session, expectedCacheControl } of [
      {
        description: 'honor configured no-cache paths with a zero-age session',
        session: { cookie: { maxAge: 0 } },
        expectedCacheControl: 'no-cache, no-store',
      },
      {
        description: 'honor configured no-cache paths with a positive cookie age',
        session: { cookie: { maxAge: 600000 } },
        expectedCacheControl: 'no-cache, no-store',
      },
      {
        description: 'honor configured no-cache paths when the cookie age is unset',
        session: { cookie: {} },
        expectedCacheControl: 'no-cache, no-store',
      },
      {
        description: 'honor configured no-cache paths when the cookie config is unset',
        session: {},
        expectedCacheControl: 'no-cache, no-store',
      },
      {
        description: 'honor configured no-cache paths when sessions are disabled',
        session: false,
        expectedCacheControl: 'no-cache, no-store',
      },
    ]) {
      it(`should ${description}`, function () {
        (global as any).sails.config.session = session;
        (global as any).sails.config.custom.cacheControl.noCache = ['/js/index.bundle.js'];

        const headers = runCacheControl('/default/default/js/index.bundle.js');

        expect(headers['Cache-Control']).to.equal(expectedCacheControl);
      });
    }
  });

  describe('body parser skip path helpers', function () {
    it('defers malformed JSON to validation only on registered Figshare administration POST paths', async () => {
      const previous = sails.config.http;
      const app = express();
      app.use(http.middleware.myBodyParser as express.RequestHandler);
      app.use((req, res) => res.json({ discarded: req.body === undefined }));
      app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(400).json({ parserError: true });
      });
      try {
        sails.config.http = { ...previous, rootContext: 'portal/root' };
        for (const prefix of ['', '/portal/root']) {
          const target = prefix + '/brand/portal/api/figshare-admin/records/oid/';
          const request = (path: string) => supertest(app).post(path).type('json').send('{');
          await request(target + 'apply').expect(200, { discarded: true });
          await request(target + 'unregistered').expect(400, { parserError: true });
          await request(target.replace('figshare-admin', 'other') + 'apply').expect(400, { parserError: true });
        }
      } finally { sails.config.http = previous; }
    });

    it('keeps unrelated form and multipart routes containing the email substring on Skipper', async () => {
      const previous = sails.config.http;
      const app = express();
      app.use(http.middleware.myBodyParser as any);
      app.use((req, res) => res.json({ body: req.body ?? null, multipart: typeof (req as any).file === 'function' }));
      try {
        for (const root of ['', '/portal/root']) {
          sails.config.http = { ...previous, rootContext: root };
          const unrelated = `${root}/app/email-templates/recordmeta/rdmp`;
          const form = await supertest(app).post(unrelated).type('form').send({ title: 'Hello' }).expect(200);
          assert.deepEqual(form.body.body, { title: 'Hello' });
          const multipart = await supertest(app).post(unrelated).field('title', 'Multipart').expect(200);
          assert.deepEqual(multipart.body.body, { title: 'Multipart' });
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
      } finally { sails.config.http = previous; }
    });
    it('preserves explicit configured parser skips for admin and multipart paths', async () => {
      const previous = sails.config.custom;
      try {
        sails.config.custom = { ...previous, bodyParser: { skipPaths: {
          admin: '/:branding/:portal/app/email-templates/templates/:id/draft',
          upload: '/:branding/:portal/record/:oid/attach',
        } } };
        const app = express();
        app.use(http.middleware.myBodyParser as any);
        app.use((req, res) => res.json({ parsed: req.body !== undefined }));
        for (const path of ['/a/p/app/email-templates/templates/notice/draft', '/app/email-templates/record/oid/attach']) {
          const result = await supertest(app).post(path).send({ hello: 'world' }).expect(200);
          assert.equal(result.body.parsed, false);
        }
      } finally { sails.config.custom = previous; }
    });
    it('should only match branded routes when the configured pattern includes branding and portal placeholders', function () {
      expect(shouldSkipBodyParser('/default/rdmp/record/oid-1/attach', ['/:branding/:portal/record/:oid/attach'])).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/record/oid-1/attach/file-1', ['/:branding/:portal/record/:oid/attach/:attachId'])).to.equal(true);
      expect(shouldSkipBodyParser('/DEFAULT/RDMP/record/oid-1/attach', ['/:branding/:portal/record/:oid/attach'])).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/record/oid-1/attach?foo=bar', ['/:branding/:portal/record/:oid/attach'])).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/record/oid-1/attach/', ['/:branding/:portal/record/:oid/attach'])).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/record/oid-1/attach////', ['/:branding/:portal/record/:oid/attach'])).to.equal(true);
      expect(shouldSkipBodyParser('/user/login_oidc', ['/user/login_oidc'])).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/user/login_oidc', ['/user/login_oidc'])).to.equal(false);
      expect(shouldSkipBodyParser('/default/rdmp/user/login_oidc', ['/:branding/:portal/user/login_oidc'])).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/user/login', ['/user/login_oidc'])).to.equal(false);
    });

    it('should support hook-provided skip paths alongside the defaults', function () {
      const configuredSkipPaths = Object.values({
        attachmentUpload: '/:branding/:portal/record/:oid/attach',
        openIdConnectLogin: '/user/login_oidc',
        hookCallback: '/:branding/:portal/hook/callback'
      });

      expect(shouldSkipBodyParser('/default/rdmp/hook/callback', configuredSkipPaths)).to.equal(true);
      expect(shouldSkipBodyParser('/default/rdmp/record/oid-1/attach', configuredSkipPaths)).to.equal(true);
      expect(shouldSkipBodyParser('/hook/callback', configuredSkipPaths)).to.equal(false);
      expect(shouldSkipBodyParser('/default/rdmp/hook/other', configuredSkipPaths)).to.equal(false);
    });

    it('should let middleware read configured skip paths from sails.config.custom', function () {
      const originalCustomConfig = (global as any).sails.config.custom;
      (global as any).sails.config.custom = {
        cacheControl: { noCache: [] },
        bodyParser: {
          skipPaths: {
            attachmentUpload: '/:branding/:portal/record/:oid/attach',
            openIdConnectLogin: '/user/login_oidc',
            hookCallback: '/:branding/:portal/hook/callback'
          }
        }
      };

      let nextCalls = 0;
      try {
        http.middleware.myBodyParser?.(
          { originalUrl: '/default/rdmp/hook/callback', url: '/default/rdmp/hook/callback' } as any,
          {} as any,
          () => {
            nextCalls += 1;
          }
        );
      } finally {
        (global as any).sails.config.custom = originalCustomConfig;
      }

      expect(nextCalls).to.equal(1);
    });

    it('should delegate non-matching requests to skipper instead of calling next directly', function () {
      const originalCustomConfig = (global as any).sails.config.custom;
      const httpConfigModulePath = require.resolve('../../src/config/http.config');
      const skipperModulePath = require.resolve('skipper');
      const originalHttpModule = require.cache[httpConfigModulePath];
      const originalSkipperModule = require.cache[skipperModulePath];
      const originalSkipperExports = originalSkipperModule?.exports;

      let nextCalls = 0;
      let skipperCalls = 0;

      try {
        (global as any).sails.config.custom = {
          cacheControl: { noCache: [] },
          bodyParser: {
            skipPaths: {
              attachmentUpload: '/:branding/:portal/record/:oid/attach',
              openIdConnectLogin: '/user/login_oidc',
              hookCallback: '/:branding/:portal/hook/callback'
            }
          }
        };

        if (originalSkipperModule) {
          originalSkipperModule.exports = function () {
            return function () {
              skipperCalls += 1;
            };
          };
        }

        delete require.cache[httpConfigModulePath];
        const reloadedHttp = require('../../src/config/http.config').http;

        reloadedHttp.middleware.myBodyParser?.(
          { originalUrl: '/default/rdmp/hook/other', url: '/default/rdmp/hook/other' } as any,
          {} as any,
          () => {
            nextCalls += 1;
          }
        );
      } finally {
        (global as any).sails.config.custom = originalCustomConfig;
        if (originalSkipperModule) {
          originalSkipperModule.exports = originalSkipperExports;
        }
        if (originalHttpModule) {
          require.cache[httpConfigModulePath] = originalHttpModule;
        } else {
          delete require.cache[httpConfigModulePath];
        }
      }

      expect(skipperCalls).to.equal(1);
      expect(nextCalls).to.equal(0);
    });
  });
});
