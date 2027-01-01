import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { escapeHtmlText } from '@researchdatabox/sails-ng-common';
import {
  buildCompanionSendTokenConfig,
  buildCompanionSendTokenHtml,
} from '../../src/http/integrations/companion/companionSendToken.js';
import { isImmutableAssetPath, applyPageHeaders } from '../../src/pages/headers.js';
import { PageArtifacts } from '../../src/pages/Artifacts.js';
import { serveStaticAsset } from '../../src/http/fastify/assets.js';
import fastify from 'fastify';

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

  describe('declared static routing path protection', () => {
    let directory: string;
    let artifacts: PageArtifacts;
    beforeEach(async () => {
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-static-path-'));
      await fs.mkdir(path.join(directory, 'default/rdmp_portal-1/assets'), { recursive: true });
      await fs.writeFile(path.join(directory, 'default/rdmp_portal-1/assets/app.js'), 'safe');
      artifacts = new PageArtifacts([directory], [directory]);
    });
    afterEach(async () => fs.rm(directory, { recursive: true, force: true }));
    async function request(url: string) {
      const app = fastify();
      app.get('/*', async (req, reply) => {
        await serveStaticAsset(
          req,
          reply,
          artifacts,
          '',
          { publicUrl: 'http://example.invalid', noCache: [] },
          async () => {}
        );
        if (!reply.sent) reply.code(404).send();
      });
      try {
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode).to.equal(200);
        return response.body;
      } finally {
        await app.close();
      }
    }
    it('accepts simple branding and portal segments', async () => {
      expect(await request('/default/rdmp_portal-1/assets/app.js')).to.equal('safe');
    });
    it('rejects malicious branding and portal segments', async () => {
      for (const name of ['../default', '%2e%2e', 'default<script>', ''])
        expect(artifacts.find(artifacts.assets, `${name}/rdmp/assets/app.js`)).to.equal(undefined);
    });
    it('excludes query data from resource paths and rejects traversal', async () => {
      expect(await request('/default/rdmp_portal-1/assets/app.js?cache=1')).to.equal('safe');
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
      expect(isImmutableAssetPath('/default/default/angular/form/browser/main-CK6TCAPR.js')).to.equal(true);
      expect(isImmutableAssetPath('/default/default/angular/form/browser/styles-CK6TCAPR.css')).to.equal(true);
      for (const name of [
        '/default/default/js/index.bundle.js',
        '/default/default/js/jquery.min.js',
        '/default/default/images/logo.png',
        '/api/main-CK6TCAPR.js',
        '/js/main-CK6TCAPR.js',
        '/angular/form/browser/main-12345678.js',
        '/angular/form/browser/main-abcdefgh.js',
        '/angular/form/browser/vendor-CK6TCAPR.js',
        '/angular/form/browser/index.html',
        '/images/photograph.png',
      ])
        expect(isImmutableAssetPath(name)).to.equal(false);
    });
  });

  describe('owned cache-control response headers', () => {
    async function headers(
      pathname: string,
      session: { cookie?: { maxAge?: number } } | false = { cookie: { maxAge: 600000 } },
      noCache: string[] = [],
      publicUrl = 'https://portal.example.edu',
      forwarded: Record<string, string> = {}
    ) {
      const app = fastify();
      app.get('/*', async (req, reply) => {
        applyPageHeaders(
          { path: req.url.split('?')[0] },
          {
            set: (name: string | Record<string, string>, value?: string) =>
              typeof name === 'string' ? reply.header(name, value!) : reply.headers(name),
            removeHeader: name => reply.removeHeader(name),
          },
          { sessionMaxAgeMs: session ? session.cookie?.maxAge : undefined, noCache, publicUrl },
          true
        );
        return reply.send();
      });
      try {
        return await app.inject({ method: 'GET', url: pathname, headers: forwarded });
      } finally {
        await app.close();
      }
    }
    it('preserves immutable caching for fingerprinted Angular artifacts', async () => {
      const response = await headers('/default/default/angular/form/browser/main-CK6TCAPR.js');
      expect(response.headers['cache-control']).to.equal('public, max-age=31536000, immutable');
      expect(response.headers.pragma).to.equal(undefined);
      expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
    });
    it('respects explicit no-store even for fingerprinted assets', async () => {
      const response = await headers('/angular/form/browser/main-CK6TCAPR.js?v=1', false, ['main-CK6TCAPR.js']);
      expect(response.headers['cache-control']).to.equal('no-cache, no-store');
      expect(response.headers.pragma).to.equal('no-cache');
    });
    it('keeps dynamic locales private and revalidates root static files', async () => {
      expect((await headers('/default/rdmp/locales/en.json')).headers['cache-control']).to.equal(
        'max-age=600, private'
      );
      for (const url of [
        '/locales/en.json',
        '/favicon.ico',
        '/robots.txt',
        '/site.webmanifest',
        '/styles/app.css',
        '/fonts/body.woff2',
        '/images/example.png',
      ]) {
        expect((await headers(url)).headers['cache-control'], url).to.equal('no-cache');
      }
    });
    it('revalidates unversioned bundles', async () => {
      const response = await headers('/default/default/js/index.bundle.js');
      expect(response.headers['cache-control']).to.equal('no-cache');
      expect(response.headers.expires).to.equal(new Date(0).toUTCString());
      expect(response.headers.pragma).to.equal('no-cache');
      expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
    });
    it('omits the HTTPS-only opener policy on a configured HTTP origin despite forwarded protocol headers', async () => {
      const response = await headers('/default/default/js/index.bundle.js', false, [], 'http://redboxportal:1500', {
        'X-Forwarded-Proto': 'https',
      });
      expect(response.headers['cross-origin-opener-policy']).to.equal(undefined);
      expect(response.headers['cache-control']).to.equal('no-cache');
    });
    it('retains the opener policy for a configured HTTPS origin despite forwarded HTTP headers', async () => {
      const response = await headers('/default/default/js/index.bundle.js', undefined, [], undefined, {
        'X-Forwarded-Proto': 'http',
      });
      expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
    });
    for (const { description, session, expected } of [
      { description: 'zero-age fallback', session: { cookie: { maxAge: 0 } }, expected: 'no-cache, no-store' },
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
});

describe('Angular production assets', () => {
  const output = process.env.REDBOX_ANGULAR_BROWSER_OUTPUT;
  (output ? it : it.skip)('serves emitted bundles with the deployment cache policy', async function () {
    this.timeout(60000);
    const browser = path.resolve(output!);
    const root = path.resolve(browser, '../../..');
    const prefix = path.relative(root, browser).split(path.sep).join('/');
    expect(prefix).to.match(/^angular\/[A-Za-z0-9_-]+\/browser$/);
    const files = (await fs.readdir(browser)).filter(file => /\.(js|css)$/.test(file));
    const index = await fs.readFile(path.join(browser, 'index.html'), 'utf8');
    expect(files.some(file => /^main-[A-Z2-7]{8}\.js$/.test(file) && index.includes(file))).to.equal(true);
    const app = fastify();
    const artifacts = new PageArtifacts([root], [root]);
    app.get('/*', async (request, reply) => {
      reply.header('Set-Cookie', 'session=private');
      await serveStaticAsset(request, reply, artifacts, '/portal', {}, async () => {});
      if (!reply.sent) reply.code(404).send();
    });
    try {
      for (const file of [...files, 'index.html']) {
        const url = '/portal/' + prefix + '/' + file;
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode, url).to.equal(200);
        expect(response.rawPayload, url).to.deep.equal(await fs.readFile(path.join(browser, file)));
        const immutable = /^(?:(?:main|polyfills|scripts|chunk)-[A-Z2-7]{8}\.js|styles-[A-Z2-7]{8}\.css)$/.test(file);
        expect(response.headers['cache-control'], url).to.equal(
          immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
        );
        expect(response.headers['set-cookie'], url).to.equal(immutable ? undefined : 'session=private');
      }
    } finally {
      await app.close();
    }
  });
});
