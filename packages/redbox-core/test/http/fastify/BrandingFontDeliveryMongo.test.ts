import { getReferenceRepositories } from '../../../src/persistence/reference/runtime.js';
import { sourceDirectory } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { session } from './mutationDifferentialSupport.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';
import { getBrandingRepository } from '../../../src/persistence/branding/runtime.js';
import { isImmutableAssetPath } from '../../../src/pages/headers.js';
import { brandingOperationRoutes } from '../../../src/http/integrationRoutes.js';
import { getCacheEntryRepository } from '../../../src/persistence/cache/runtime.js';
import { csp } from '../../../src/config/csp.config.js';

/** Preserve the production assertions formerly mixed into the legacy font
 * adapter unit suite. Requests now traverse the installed native composition. */
describe('Branding public font delivery and layouts (native production)', function () {
  this.timeout(120000);
  let f: Awaited<ReturnType<typeof referenceProductionFixture>>;
  let faceSha: string;
  const fontBytes = () =>
    readFileSync(
      path.resolve(sourceDirectory(import.meta.dirname), '../../../../../test/resources/fonts/test-font-regular.woff2')
    );
  const target = (sha = faceSha, branding = 'default') => `${f.url}/fonts/branding/${branding}/${sha}.woff2`;
  const get = (url: string, init: RequestInit = {}) =>
    fetch(url, {
      ...init,
      redirect: 'manual',
      headers: { Accept: 'application/json', ...init.headers },
    });
  beforeEach(async () => {
    f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: brandingOperationRoutes,
      pages: {},
      rootContext: '',
    });
    await getBrandingRepository(f.owner).reviseBrand(f.brand.id, {
      css: 'body { color: red; }',
      hash: 'publication-hash',
    });
    faceSha = createHash('sha256').update(fontBytes()).digest('hex');
    await f.data.disks
      .get()
      .primaryDisk()
      .put(f.data.reference.typeface.get().storageKey(f.brand.id, faceSha), fontBytes());
  });
  afterEach(async () => {
    sinon.restore();
    await f?.close();
  });
  it('serves public font bytes with immutable same-origin headers', async () => {
    const response = await get(target());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'font/woff2');
    assert.equal(response.headers.get('etag'), `"${faceSha}"`);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('content-length'), String(fontBytes().length));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fontBytes());
  });
  it('answers HEAD with headers and no body, and 304 on matching ETag', async () => {
    const head = await get(target(), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('etag'), `"${faceSha}"`);
    const cached = await get(target(), { headers: { 'If-None-Match': `"${faceSha}"` } });
    assert.equal(cached.status, 304);
    assert.equal(await cached.text(), '');
  });
  it('returns 404 without substitution for bad hash, unknown brand, absent, and corrupt objects', async () => {
    const assertMissingFont = async (url: string) => {
      const response = await get(url, { headers: { 'If-None-Match': `"${faceSha}"` } });
      assert.equal(response.status, 404);
      // The portal applies its static 404 policy after the font handler rejects the asset.
      assert.equal(response.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
      assert.equal(response.headers.get('pragma'), 'no-cache');
      assert.equal(response.headers.get('expires'), '0');
      assert.notEqual(response.headers.get('content-type'), 'font/woff2');
      assert.equal(response.headers.get('etag'), null);
      assert(!(await response.text()).includes('woff2'));
    };
    for (const url of [target('not-a-hash'), target(faceSha, 'nope'), target('a'.repeat(64))]) {
      await assertMissingFont(url);
    }
    await f.data.disks
      .get()
      .primaryDisk()
      .put(f.data.reference.typeface.get().storageKey(f.brand.id, faceSha), Buffer.from('tampered'));
    await assertMissingFont(target());
  });
  it('evicts least recently used font bytes when the cache exceeds 16 MiB', async () => {
    const hashes: string[] = [];
    for (let i = 0; i < 9; i++) {
      const bytes = Buffer.concat([fontBytes(), Buffer.alloc(2 * 1024 * 1024 - 58 - fontBytes().length)]);
      bytes[bytes.length - 1] = i;
      const hash = createHash('sha256').update(bytes).digest('hex');
      hashes.push(hash);
      await f.data.disks.get().primaryDisk().put(f.data.reference.typeface.get().storageKey(f.brand.id, hash), bytes);
    }
    const reads = sinon.spy(f.data.reference.typeface.get(), 'readFace');
    const serve = async (i: number) => {
      const r = await get(target(hashes[i]));
      assert.equal(r.status, 200);
      await r.arrayBuffer();
    };
    for (let i = 0; i < 8; i++) await serve(i);
    assert.equal(reads.callCount, 8);
    await serve(0);
    assert.equal(reads.callCount, 8);
    await serve(8);
    await serve(0);
    assert.equal(reads.callCount, 9);
    await serve(1);
    assert.equal(reads.callCount, 10);
  });
  it('derives the theme ETag without rewriting publication state', async () => {
    const repository = getBrandingRepository(f.owner),
      before = await repository.getBrand({ name: 'default' });
    const response = await get(f.url + '/default/rdmp/styles/theme.css', {
      headers: { Authorization: 'Bearer pilot-api-token' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('etag')!, /^W\/".+"$/);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
    await response.text();
    assert.deepEqual(await repository.getBrand({ name: 'default' }), before);
  });
  it('serves immutable theme CSS when the request pins the current publication hash', async () => {
    for (const [version, expected] of [
      ['publication-hash', 'public, max-age=31536000, immutable'],
      ['outdated-hash', 'public, max-age=300, must-revalidate'],
    ]) {
      const response = await get(f.url + '/default/rdmp/styles/theme.css?v=' + version, {
        headers: { Authorization: 'Bearer pilot-api-token' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), expected);
      await response.text();
    }
  });
  for (const [title, body, status] of [
    ['creates public preview tokens bound to the current draft revision', { expectedDraftRevision: 0 }, 200],
    ['keeps legacy preview requests bound to the current draft revision', undefined, 200],
    ['rejects preview token creation on a stale draft revision with 409', { expectedDraftRevision: 99 }, 409],
  ] as const)
    it(title, async () => {
      const credentials = await session(f);
      const response = await get(f.url + '/default/rdmp/preview', {
        method: 'POST',
        headers: {
          ...credentials,
          Origin: referenceOrigin,
          Authorization: 'Bearer pilot-api-token',
          'X-Redbox-Api-Version': '2.0',
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(response.status, status);
      const result = (await response.json()) as { data: { token: string } };
      const repository = getCacheEntryRepository(f.owner);
      if (status === 200) {
        assert.match(result.data.token, /^[0-9a-f]{32}$/);
        const entry = await repository.findByName('branding-preview:' + result.data.token);
        assert(entry);
        assert.equal((entry.data as { revision: number }).revision, 0);
      } else assert(JSON.stringify(result).includes('branding-conflict'));
    });
  it('leaves caching to verified font delivery and allows same-origin font CSP', () => {
    assert(!isImmutableAssetPath(`/fonts/branding/default/${'a'.repeat(64)}.woff2`));
    assert(csp.directives['font-src']!.includes("'self'"));
  });
});

describe('Admin pages and branding image drafts', function () {
  this.timeout(120000);
  it('renders the shared admin shell under a root context with local fonts and isolated reference and preview documents', async () => {
    const assets = path.resolve(sourceDirectory(import.meta.dirname), '../../../../../assets');
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: brandingOperationRoutes,
      pages: { assetRoots: [assets] },
    });
    try {
      for (const name of ['party', 'activity', 'funding']) {
        await getReferenceRepositories(f.owner).recordTypes.createDefinition({
          name,
          branding: f.brand.id,
          packageType: name,
          searchable: true,
        });
      }
      const auth = await session(f);
      const get = async (target: string) => {
        const response = await fetch(f.url + '/default/rdmp' + target, { headers: auth, redirect: 'manual' });
        const html = await response.text();
        assert.equal(response.status, 200, target + ': ' + html.slice(0, 180));
        return html;
      };
      const email = await get('/admin/email-templates');
      for (const marker of [
        'id="rb-admin-main"',
        'data-admin-filter',
        'data-admin-toggle',
        '/portal/default/rdmp/app/email-templates',
        'name="rb-client-config"',
        'name="rb-csrf-token"',
        'email-templates-root',
        'ngCspNonce=',
        '/portal/default/rdmp/styles/default-fonts.css',
      ])
        assert(email.includes(marker), marker);
      assert.doesNotMatch(email, /(?:^|[^a-z0-9-])fonts\.googleapis\.com(?![a-z0-9-])/i);
      assert(!email.includes('/admin/mcp"'));
      assert.equal((await fetch(f.url + '/default/rdmp/admin/mcp', { headers: auth })).status, 404);
      for (const feature of ['ai-models', 'ai-profiles']) {
        const disabled = await get('/admin/' + feature);
        assert(disabled.includes('id="rb-admin-main"'));
        assert(disabled.includes('ai-models-disabled-title'));
        assert(!disabled.includes('/angular/admin-' + feature + '/'));
      }
      const docs = await get('/admin/api-docs');
      assert(docs.includes('src="/portal/default/rdmp/admin/api-docs/reference"'));
      const reference = await get('/admin/api-docs/reference');
      assert(reference.includes('/portal/default/default/js/admin-api-docs-load.js'));
      assert(!reference.includes('id="rb-admin-main"'));
      for (const target of [
        '/admin',
        '/admin/form-config',
        '/admin/data-grids',
        '/admin/siem',
        '/admin/branding',
        '/admin/parties',
        '/admin/roles',
        '/admin/users',
        '/admin/reports',
      ]) {
        assert((await get(target)).includes('id="rb-admin-main"'), target);
      }
      for (const name of ['party', 'activity', 'funding']) {
        const dashboard = await get('/dashboard/' + name);
        assert(dashboard.includes('class="rb-admin-page-header"'), name);
        assert(dashboard.includes('adminDashboard="true"'));
        assert(dashboard.includes('recordType="' + name + '" packageType="' + name + '"'));
        assert.equal(dashboard.includes('returnTo=parties'), name === 'party');
        assert.equal(dashboard.includes('?import=csv'), name === 'party');
      }
      const importing = await get('/admin/parties?import=csv');
      assert(importing.includes('adminImportComponent="party-csv-import"'));
      assert(!importing.includes('returnTo=parties'));
      for (const target of ['/admin/parties?packageType=other', '/dashboard/party?dashboardType=custom']) {
        const ordinary = await get(target);
        assert(!ordinary.includes('adminDashboard="true"'), target);
        assert(!ordinary.includes('returnTo=parties'));
      }
      const css = await get('/styles/default-fonts.css');
      const font = /url\(\.\.\/(fonts\/google\/[\w-]+\.woff2)\)/.exec(css);
      assert(font);
      const data = await fetch(f.url + '/default/rdmp/' + font[1]);
      assert.equal(data.status, 200);
      assert.equal(data.headers.get('content-type'), 'font/woff2');
      assert.equal(
        Buffer.from(await data.arrayBuffer())
          .subarray(0, 4)
          .toString(),
        'wOF2'
      );
    } finally {
      await f.close();
    }
  });

  it('defers complete styles only on AI admin pages when the versioned initial stylesheet is available', async () => {
    const assets = await mkdtemp(path.join(tmpdir(), 'redbox-admin-css-'));
    const styles = path.join(assets, 'default/default/styles');
    const file = 'admin-initial.012345abcdef.min.css';
    await mkdir(styles, { recursive: true });
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: brandingOperationRoutes,
      pages: { assetRoots: [assets] },
    });
    try {
      const auth = await session(f);
      const page = async (name: string) => {
        const response = await fetch(f.url + '/default/rdmp/admin/' + name, { headers: auth });
        assert.equal(response.status, 200);
        return response.text();
      };
      for (const invalid of ['style.min.css', 'admin-initial.min.css', 'admin-initial.latest.min.css']) {
        await writeFile(path.join(styles, invalid), 'body{}');
        assert.equal(isImmutableAssetPath('/default/default/styles/' + invalid), false);
      }
      const full = '<link rel="stylesheet" href="/portal/default/rdmp/styles/style.min.css">';
      assert((await page('ai-models')).includes(full));
      await writeFile(path.join(styles, file), '.rb-admin{display:block}');
      const url = '/default/default/styles/' + file;
      const css = await fetch(f.url + url);
      assert.equal(css.status, 200);
      assert.equal(css.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(await css.text(), '.rb-admin{display:block}');
      for (const name of ['ai-models', 'ai-profiles']) {
        const body = await page(name);
        assert(body.includes('href="/portal' + url + '"'));
        assert(body.includes('id="rb-portal-extra-styles" rel="stylesheet" media="print"'));
        assert(body.includes('<noscript>' + full + '</noscript>'));
        assert.match(body, /<script nonce="[^"]+">\s*\(function \(\) \{\s*const styles = document.getElementById/);
        assert(body.includes('if (styles.sheet) activate();'));
      }
      const other = await page('users');
      assert(other.includes(full));
      assert(!other.includes(file));
    } finally {
      await f.close();
      await rm(assets, { recursive: true, force: true });
    }
  });

  it('sends one response per API and browser image upload while multipart cleanup settles', async () => {
    const { brandingUploadRoutes } = await import('../../../src/http/uploadRoutes.js');
    const warnings: unknown[] = [];
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: brandingUploadRoutes,
      log: {
        ...nothingLogger,
        warn: (message: unknown) => {
          warnings.push(message);
        },
      },
    });
    try {
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS/8AAAAASUVORK5CYII=',
        'base64'
      );
      const sha256 = createHash('sha256').update(image).digest('hex');
      const browser = { ...(await session(f)), Origin: referenceOrigin };
      const upload = async (channel: 'api' | 'app', revision: number, expected: number) => {
        const body = new FormData();
        body.set('expectedDraftRevision', String(revision));
        body.set('logo', new Blob([image], { type: 'image/png' }), 'logo.png');
        const response = await fetch(f.url + '/default/rdmp/' + channel + '/branding/logo', {
          method: 'POST',
          headers: channel === 'api' ? { Authorization: 'Bearer pilot-api-token' } : browser,
          body,
        });
        const text = await response.text();
        assert.equal(response.status, expected, text.slice(0, 160));
        return JSON.parse(text);
      };
      assert.deepEqual(await upload('api', 0, 200), { hash: sha256 });
      assert.equal((await upload('app', 1, 200)).draft.images.logo.sha256, sha256);
      await upload('app', 0, 409);
    } finally {
      await f.close();
    }
    assert(!warnings.some(message => String(message).includes('HTTP_DUPLICATE_SEND')));
  });

  it('keeps drafts private, publishes and restores immutable images, and retains previews after reset', async () => {
    const { brandingUploadRoutes } = await import('../../../src/http/uploadRoutes.js');
    const assets = path.resolve(sourceDirectory(import.meta.dirname), '../../../../../assets');
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [...brandingOperationRoutes, ...brandingUploadRoutes],
      pages: { assetRoots: [assets] },
    });
    try {
      const auth = await session(f);
      const base = f.url + '/default/rdmp';
      const url = base + '/app/branding';
      const headers = { ...auth, Origin: referenceOrigin };
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS/8AAAAASUVORK5CYII=',
        'base64'
      );
      const readImage = async (target: string) => {
        const response = await fetch(target, { headers, redirect: 'manual' });
        const data = Buffer.from(await response.arrayBuffer());
        assert.equal(response.status, 200, target + ' ' + data.toString().slice(0, 120));
        return data;
      };
      const upload = async (kind: 'logo' | 'favicon', rev: number | string, status = 200) => {
        const body = new FormData();
        body.set('expectedDraftRevision', String(rev));
        body.set(kind, new Blob([image], { type: 'image/png' }), 'upload.png');
        const response = await fetch(url + '/' + kind, { method: 'POST', headers, body });
        const text = await response.text();
        assert.equal(response.status, status, text.slice(0, 160));
        return JSON.parse(text);
      };
      const live = await readImage(base + '/images/logo');
      assert.deepEqual(await readImage(url + '/draft/images/logo?default=true'), live);
      await upload('logo', '', 400);
      const initial = await upload('logo', 0);
      assert.equal(initial.draft.dirty.logo, true);
      assert.deepEqual(await readImage(base + '/images/logo'), live);
      assert.deepEqual(await readImage(url + '/draft/images/logo'), image);
      await upload('logo', 0, 409);
      const branding = f.data.reference.branding.get();
      const preview = await branding.preview('default', 'rdmp', 1);
      assert(preview.images.logo?.startsWith('/portal/'));
      const previewUrl = new URL(preview.images.logo!, f.url).toString();
      assert.deepEqual(await readImage(previewUrl), image);
      const first = await branding.publish('default', 'rdmp', {}, { expectedVersion: 0, expectedDraftRevision: 1 });
      assert.deepEqual(first.state.versions[0].images, first.state.active.images);
      assert.deepEqual(await readImage(base + '/images/logo'), image);
      await upload('favicon', 2);
      await branding.publish('default', 'rdmp', {}, { expectedVersion: 1, expectedDraftRevision: 3 });
      const restored = await branding.restore({
        branding: 'default',
        versionId: first.state.versions[0].id,
        expectedVersion: 2,
        expectedDraftRevision: 4,
      });
      assert.deepEqual(restored.state.active.images, first.state.active.images);
      await upload('favicon', 5);
      const reset = (csrf: string, revision: number) =>
        fetch(url + '/draft/reset', {
          method: 'POST',
          headers: { ...headers, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedVersion: 3, expectedDraftRevision: revision }),
        });
      assert.equal((await reset('invalid', 6)).status, 403);
      assert.equal((await reset(auth['X-CSRF-Token'], 1)).status, 409);
      const response = await reset(auth['X-CSRF-Token'], 6);
      const text = await response.text();
      assert.equal(response.status, 200, text.slice(0, 160));
      assert(Object.values(JSON.parse(text).draft.dirty).every(value => value === false));
      assert.deepEqual(await readImage(previewUrl), image);
    } finally {
      await f.close();
    }
  });
});
