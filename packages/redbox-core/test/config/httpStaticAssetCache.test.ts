import express from 'express';
import { rateLimit } from 'express-rate-limit';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PageArtifacts } from '../../src/pages/Artifacts';
import { mountStaticPageArtifacts } from '../../src/http/express/pageAssets';
import { pageResponseHeaders, isImmutableAssetPath } from '../../src/http/express/pageHeaders';
import { mountPageRoot } from '../../src/http/express/pages';
const request = require('supertest');
let expect: Chai.ExpectStatic;

// Angular production build examples; see angular.json's application builder and
// outputHashing: all (build-angular 20.3.41 / esbuild 0.28.1). The names below
// were emitted by ng build @researchdatabox/local-auth --configuration production.
// These are a naming convention, not content verification.
const bundles = [
  '/angular/local-auth/browser/main-IJTXDIZ5.js',
  '/angular/local-auth/browser/polyfills-5CFQRCPP.js',
  '/angular/local-auth/browser/chunk-WEQAUKNS.js',
  '/angular/local-auth/browser/styles-5INURTSO.css',
  '/fonts/google/titillium-web-400-latin-f93ddc83566b.woff2',
];
const unversioned = [
  '/default/rdmp/images/checklist.png',
  '/js/redbox-progress.js',
  '/styles/bootstrap.css',
  '/locales/en/translation-core.json',
  '/android-chrome-192x192.png',
  '/favicon.ico',
  '/robots.txt',
  '/angular/local-auth/browser/main.js',
  '/angular/local-auth/browser/main-abcdefgh.js',
  '/angular/local-auth/browser/main-ijtxdiz5.js',
  '/angular/local-auth/browser/main-a1b2c3d4.js',
  '/angular/local-auth/browser/main-IJTXDIZ5.js.map',
  '/angular/local-auth/browser/main-ABC12345.js',
  '/angular/local-auth/browser/main-ABC234567.js',
  '/angular/local-auth/browser/checklist.js',
  '/images/main-IJTXDIZ5.js',
  '/js/main-IJTXDIZ5.js',
];

describe('static asset cache policy over HTTP', function () {
  let sessionMaxAgeMs: number | undefined;
  let noCache: string[];
  let deliveries: number;
  let appPath: string;
  let publicDir: string;
  let hookDir: string;

  function write(root: string, url: string, bytes: string): void {
    const target = path.join(root, url);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }

  function app(rootContext = '', missingResponse?: 'json' | 'html' | 'fallback' | 'views-disabled'): express.Express {

    const server = express();
    const router = express.Router();
    const input = { sessionMaxAgeMs, noCache: noCache.map(name =>
      rootContext && name.startsWith(rootContext + '/') ? name.slice(rootContext.length) : name) };
    router.use(pageResponseHeaders(input));
    // CodeQL js/missing-rate-limiting flagged the real branded router filesystem
    // lookups here (PR #5095, alert #154). Retain this modeled boundary and its
    // 429 test rather than suppressing analysis or replacing production routing.
    // This limiter belongs only to the standalone HTTP fixture.
    // Each deployment instance needs at most two requests (GET and revalidation).
    // Root dependencies include Express 4 types; this fixture uses core Express 5.
    router.use(rateLimit({ windowMs: 60000, limit: 3 }) as unknown as express.RequestHandler);
    router.use((_req, res, next) => {
      res.cookie('cache-test', 'session');
      next();
    });

    const redirect = express.Router();
    mountPageRoot(redirect, rootContext, '/login');
    router.use('/angular/local-auth/browser/main-REDIRECT.js', redirect);
    const files = new PageArtifacts([appPath], [publicDir, hookDir]);
    const find = files.find.bind(files);
    files.find = (roots, name) => {
      const file = find(roots, name);
      if (file) deliveries++;
      return file;
    };
    mountStaticPageArtifacts(router, files, input);
    if (missingResponse) {
      router.use((_req, res) => {
        // Observe the policy left by the actual page and static middleware.
        res.status(404);
        if (missingResponse === 'html') res.type('html').sendFile(path.join(appPath, '/views/default/default/404.ejs'));
        else if (missingResponse === 'fallback') res.type('text').send('404 Not Found');
        else res.json("missing bundle");
      });
    }
    server.use(rootContext || '/', router);
    return server;
  }

  before(async function () {
    ({ expect } = await import('chai'));
  });

  beforeEach(function () {

    noCache = [];
    deliveries = 0;
    sessionMaxAgeMs = 600000;
    appPath = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-cache-5029-'));
    publicDir = path.join(appPath, '.tmp/public');
    hookDir = path.join(appPath, 'node_modules/redbox-hook-cache/assets');

    for (const dir of [publicDir, hookDir]) fs.mkdirSync(dir, { recursive: true });
  });

  afterEach(function () {
    fs.rmSync(appPath, { recursive: true, force: true });
  });

  it('limits immutable eligibility to production bundles and versioned default fonts', function () {
    for (const url of bundles) {
      expect(isImmutableAssetPath(url), url).to.equal(true);
      expect(isImmutableAssetPath(`/default/rdmp${url}?v=anything`), url).to.equal(true);
    }
    for (const url of [...unversioned, '/default/default/fonts/google/titillium-web-400-latin.woff2', '/uploads/fonts/titillium-web-400-latin-f93ddc83566b.woff2', '/default/default/fonts/google/titillium-web-400-latin-f93ddc83566b.ttf']) {
      expect(isImmutableAssetPath(url), url).to.equal(false);
    }
  });

  for (const rootContext of ['', '/redbox']) {
    for (const assetRoot of ['core', 'hook']) {
      it(`revalidates stable URLs across two deployments (${assetRoot}, context '${rootContext}')`, async function () {
        const root = assetRoot === 'core' ? publicDir : hookDir;
        for (const url of unversioned) {
          write(root, url, '"deployment one"');
          const first = await request(app(rootContext)).get(`${rootContext}${url}?v=1`).expect(200);
          expect(first.headers['cache-control'], url).to.equal('no-cache');
          expect(first.headers.expires, url).to.equal(new Date(0).toUTCString());
          expect(first.headers.etag, url).to.be.a('string');
          await request(app(rootContext)).get(`${rootContext}${url}?v=1`)
            .set('If-None-Match', first.headers.etag).expect(304);

          // A second server instance serves a new deployment at the SAME URL.
          // Different lengths avoid filesystem timestamp granularity affecting ETags.
          write(root, url, '"deployment two with changed bytes"');
          const second = await request(app(rootContext)).get(`${rootContext}${url}?v=1`)
            .set('If-None-Match', first.headers.etag).expect(200);
          expect(second.headers['cache-control'], url).to.equal('no-cache');
          expect(second.headers.etag, url).not.to.equal(first.headers.etag);
          expect((second.text ?? second.body.toString()), url).to.equal('"deployment two with changed bytes"');
        }
      });

      it(`retains immutable headers after file serving (${assetRoot}, context '${rootContext}')`, async function () {
        for (const url of bundles.flatMap(url => [url, `/default/rdmp${url}`])) {
          write(assetRoot === 'core' ? publicDir : hookDir, url, 'fingerprinted bundle');
          const response = await request(app(rootContext)).get(`${rootContext}${url}?v=1`).expect(200);
          expect(response.headers['cache-control'], url).to.equal('public, max-age=31536000, immutable');
          expect(response.headers.pragma, url).to.equal(undefined);
          expect(Date.parse(response.headers.expires)).to.be.greaterThan(Date.now() + 31535000000);
        }
      });
    }
  }

  for (const rootContext of ['', '/redbox', '/service/redbox']) {
    for (const assetRoot of ['core', 'hook']) {
      it(`honors configured no-store for fingerprinted bundles (${assetRoot}, context '${rootContext}')`, async function () {
        const url = bundles[0];
        write(assetRoot === 'core' ? publicDir : hookDir, url, 'explicitly private bundle');
        // Match the original request path, including a configured root context.
        noCache = [`${rootContext}${url}`];
        const response = await request(app(rootContext)).get(`${rootContext}${url}?v=2`).expect(200);
        expect(response.headers['cache-control']).to.equal('no-cache, no-store');
        expect(response.headers.expires).to.equal(new Date(0).toUTCString());
        expect(response.headers.pragma).to.equal('no-cache');
        expect(response.headers['set-cookie']).to.include('cache-test=session; Path=/');
      });
    }

    for (const mode of ['json', 'html', 'fallback', 'views-disabled'] as const) {
      it(`does not cache a missing bundle and serves it when available (${mode}, context '${rootContext}')`, async function () {
        if (mode === 'html') {
          write(appPath, '/views/default/default/404.ejs', '<h1>Missing bundle</h1>');
        }
        const server = app(rootContext, mode);
        const url = `${rootContext}${bundles[0]}?deploy=2`;
        const missing = await request(server).get(url).expect(404);

        expect(missing.text).to.equal(mode === 'html' ? '<h1>Missing bundle</h1>'
          : mode === 'fallback' ? '404 Not Found' : '"missing bundle"');

        write(publicDir, bundles[0], 'newly available bundle');
        const available = await request(server).get(url).expect(200);
        expect(available.text).to.equal('newly available bundle');
        expect(available.headers['cache-control']).to.equal('public, max-age=31536000, immutable');
        expect(available.headers.pragma).to.equal(undefined);
        expect(available.headers['set-cookie']).to.equal(undefined);
        expect(Date.parse(available.headers.expires)).to.be.greaterThan(Date.now() + 31535000000);
        // Keep the legacy error-cache contract visible after verifying recovery.
        expect(missing.headers['cache-control']).to.equal('no-cache, no-store, must-revalidate');
        expect(missing.headers.pragma).to.equal('no-cache');
        expect(missing.headers.expires).to.equal('0');
      });
    }
  }

  // Opt in after a real production build; no copied filename/hash fixtures.
  (process.env.REDBOX_ANGULAR_BROWSER_OUTPUT ? it : it.skip)('serves actual production build output with immutable bundle headers', async function () {
    const output = path.resolve(process.env.REDBOX_ANGULAR_BROWSER_OUTPUT!);
    const index = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    const entrypoints = Array.from(index.matchAll(/(?:src|href)="([^"/]+\.(?:js|css))"/g), match => match[1]);
    expect(entrypoints.length, 'production index entrypoints').to.be.greaterThan(0);
    const emittedBundles = fs.readdirSync(output).filter(file => ['.js', '.css'].includes(path.extname(file)));
    expect(emittedBundles, 'include entrypoints and lazy/shared chunks').to.include.members(entrypoints);
    for (const file of emittedBundles) {
      const bytes = fs.readFileSync(path.join(output, file));
      const url = `/angular/local-auth/browser/${file}`;
      write(publicDir, url, bytes.toString());
      const response = await request(app('/redbox')).get(`/redbox${url}`).expect(200);
      expect(response.headers['cache-control'], file).to.equal('public, max-age=31536000, immutable');
      expect(response.text, file).to.equal(bytes.toString());
    }
  });

  it('preserves revalidation through branded core fallback and ignores session lifetime for assets', async function () {
    write(publicDir, '/default/default/images/checklist.png', 'fallback');
    for (const maxAge of [0, undefined, 600000]) {
      sessionMaxAgeMs = maxAge;
      const response = await request(app()).get('/brand/rdmp/images/checklist.png?deploy=2').expect(200);
      expect(response.headers['cache-control']).to.equal('no-cache');
    }
  });

  for (const assetRoot of ['core', 'hook']) {
    for (const fallback of ['default/rdmp', 'default/default']) {
      it(`revalidates branded fallback (${assetRoot}, ${fallback}, nested context)`, async function () {
        write(assetRoot === 'core' ? publicDir : hookDir, `/${fallback}/images/checklist.png`, 'fallback bytes');
        const url = '/service/redbox/brand/rdmp/images/checklist.png?deploy=2';
        const first = await request(app('/service/redbox')).get(url).expect(200);
        expect(first.headers['cache-control']).to.equal('no-cache');
        expect(first.body.toString()).to.equal('fallback bytes');
        await request(app('/service/redbox')).get(url).set('If-None-Match', first.headers.etag).expect(304);
      });
    }
  }

  it('supports explicit no-store policy for custom core static directories without treating extensions as static', async function () {
    write(publicDir, '/downloads/help.pdf', 'custom static file');
    noCache = ['/downloads/help.pdf'];
    const response = await request(app('/redbox')).get('/redbox/downloads/help.pdf').expect(200);
    expect(response.headers['cache-control']).to.equal('no-cache, no-store');
    expect(response.body.toString()).to.equal('custom static file');
  });

  it('rejects excess requests before the fixture performs branded filesystem lookups', async function () {
    write(publicDir, '/default/default/images/checklist.png', 'fallback');
    {
      const server = app();
      for (let i = 0; i < 3; i++) {
        await request(server).get('/brand/rdmp/images/checklist.png').expect(200);
      }
      expect(deliveries).to.equal(3);
      await request(server).get('/brand/rdmp/images/checklist.png').expect(429);
      expect(deliveries).to.equal(3);

    }
  });

  it('preserves explicitly configured no-store headers for stable assets', async function () {
    write(publicDir, '/js/redbox-progress.js', 'private asset');
    noCache = ['/js/redbox-progress.js'];
    const response = await request(app()).get('/js/redbox-progress.js').expect(200);
    expect(response.headers['cache-control']).to.equal('no-cache, no-store');
  });

  it('recognizes the configured root context before it is removed by routing', async function () {
    write(publicDir, bundles[0], 'bundle');
    const server = express();

    const router = express.Router();
    mountStaticPageArtifacts(router, new PageArtifacts([appPath], [publicDir]));
    server.use('/redbox', router);
    const response = await request(server).get(`/redbox${bundles[0]}?v=2`).expect(200);
    expect(response.headers['cache-control']).to.equal('public, max-age=31536000, immutable');
  });

  it('lets redirect headers override immutable caching', async function () {
    const response = await request(app()).get('/angular/local-auth/browser/main-REDIRECT.js').expect(302);
    expect(response.headers['cache-control']).to.equal('no-store, no-cache, must-revalidate');
    expect(response.headers.expires).to.equal('0');
  });

  it('retains the existing private cache policy for dynamic routes', async function () {
    const server = app();
    // TranslationController and custom controller routes must not be classified
    // as static just because their URLs have a filename extension.
    for (const url of ['/default/rdmp/record', '/default/rdmp/locales/en/translation.json', '/reports/latest.csv']) {
      server.get(url, (_req, res) => res.send('dynamic response'));
      const response = await request(server).get(url).expect(200);
      expect(response.headers['cache-control'], url).to.equal('max-age=600, private');
    }
  });
});
