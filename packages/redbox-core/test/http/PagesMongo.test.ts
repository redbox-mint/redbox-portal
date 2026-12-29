import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { pageFixture } from './pageFixture';
import { pageRoutes } from '../../src/http/express/pages';

describe('owned EJS pages on Mongo Express', function () {
  this.timeout(45000);
  let f: Awaited<ReturnType<typeof pageFixture>>;
  let fixtureCsp: import('../../src/pages/csp').CspConfig;
  let failErrorArtifact = false;
  let syncEnabled = false;
  let dashboardFilter: string | undefined;
  let dashboardLocals: Record<string, unknown> = {};
  before(async () => {
    f = await pageFixture({
      pageBindings: pages => {
        // Keep the disabled-policy test local to this server, away from shared defaults.
        fixtureCsp = { ...pages.csp };
        Object.assign(pages, { csp: fixtureCsp } satisfies Pick<typeof pages, 'csp'>);
        const settings = pages.settings;
        pages.settings = async brand => ({
          ...await settings(brand),
          figsharePublishing: { administrationEnabled: syncEnabled },
        });
        const resolveDashboard = pages.dashboardContext;
        pages.dashboardContext = (brand, mode) => dashboardFilter
          ? Promise.resolve({ recordTypeFilterBy: dashboardFilter })
          : resolveDashboard(brand, mode);
        const dashboard = pages.dashboards.getRecordTypeDashboardConfig.bind(pages.dashboards);
        pages.dashboards.getRecordTypeDashboardConfig = async (brand, type) => {
          const config = await dashboard(brand, type);
          return dashboardFilter && type === 'party'
            ? { ...config, adminDashboard: true, showAdminSideBar: true, titleKey: 'party-title' }
            : config;
        };
        const load = pages.loadRecord;
        pages.loadRecord = oid =>
          oid === 'provider-failure' ? Promise.reject(new Error('private backend details')) : load(oid);
        const render = pages.artifacts.render.bind(pages.artifacts);
        pages.artifacts.render = (file, locals) => {
          if (locals.recordType === 'party' && 'dashboardType' in locals) dashboardLocals = locals;
          if (failErrorArtifact && path.basename(file) === '500.ejs') throw new Error('error artifact failed');
          return render(file, locals);
        };
      },
    });
  });
  after(async () => {
    await f?.close();
  });
  const get = (url: string, headers: Record<string, string> = {}) =>
    fetch(f.url + url, { headers, redirect: 'manual' });
  async function loginAdmin() {
    const password = crypto.randomUUID();
    const user = await f.identities.create('user', {
      username: crypto.randomUUID(),
      type: 'local',
      name: crypto.randomUUID(),
      email: crypto.randomUUID() + '@example.invalid',
      password,
      roles: [f.role.id],
    });
    const login = await fetch(f.url + '/__test/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: user.username, password }),
    });
    assert.equal(login.status, 200);
    await login.json();
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    return { Cookie: cookie };
  }
  it('redirects every protected page anonymously and denies foreign brands and wrong roles', async () => {
    for (const route of pageRoutes) {
      const url = route.path.replace('/:branding/:portal', '/default/rdmp').replace(/:[A-Za-z]+/g, 'sample');
      const response = await get(url);
      if (route.access !== 'public') {
        assert.equal(response.status, 302, url);
        assert.equal(response.headers.get('location'), '/portal/default/rdmp/user/login', url);
      }
      assert.equal((await get(url.replace('/default/', '/other/'), f.headers)).status, 403, url);
    }
    const user = await f.identities.create('user', {
      username: 'reader',
      type: 'local',
      name: 'Reader',
      email: 'reader@example.invalid',
      password: 'reader-password',
      roles: [f.reader.id],
    });
    const login = await fetch(f.url + '/__test/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: user.username, password: 'reader-password' }),
    });
    await login.json();
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    for (const route of pageRoutes.filter(route => route.path.includes('/admin'))) {
      const url = route.path.replace('/:branding/:portal', '/default/rdmp').replace(/:[A-Za-z]+/g, 'sample');
      assert.equal((await get(url, { Cookie: cookie })).status, 403, url);
    }
    assert.equal((await get('/default/rdmp/record/dataRecord/edit', { Cookie: cookie })).status, 403);
  });

  it('limits sync administration to enabled authenticated browser sessions', async () => {
    const { Cookie: cookie } = await loginAdmin();
    const url = '/default/rdmp/admin/integrations/figshare/sync';
    assert.equal((await get(url, { Cookie: cookie })).status, 404);
    try {
      syncEnabled = true;
      assert.equal((await get(url, f.headers)).status, 404);
      const response = await get(url, { Cookie: cookie });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control')!, /no-store/);
    } finally {
      syncEnabled = false;
    }
  });

  it('respects the requested party package and effective dashboard filter', async () => {
    const url = '/default/rdmp/admin/parties';
    try {
      dashboardFilter = 'party';
      assert.equal((await get(url, f.headers)).status, 200);
      assert.equal(dashboardLocals.recordType, 'party');
      assert.equal(dashboardLocals.adminDashboard, true);
      assert.equal(dashboardLocals.showAdminSideBar, true);
      assert.equal(dashboardLocals.adminDashboardTitleKey, 'party-title');
      assert.equal((await get(url + '?packageType=other', f.headers)).status, 200);
      assert.equal(dashboardLocals.packageType, 'other');
      assert.equal(dashboardLocals.adminDashboard, undefined);
      dashboardFilter = 'other';
      assert.equal((await get(url, f.headers)).status, 200);
      assert.equal(dashboardLocals.adminDashboard, undefined);
    } finally {
      dashboardFilter = undefined;
    }
  });
  it('renders public login and persisted create/edit pages with per-request CSP and canonical links', async () => {
    const login = await get('/default/rdmp/user/login');
    assert.equal(login.status, 200, await login.clone().text());
    assert.match(await login.text(), /local-auth/);
    const create = await get('/default/rdmp/record/dataRecord/edit', f.headers);
    assert.equal(create.status, 200, await create.clone().text());
    assert.match(await create.text(), /<redbox-form/);
    const result = await fetch(f.url + '/default/rdmp/api/records/metadata/dataRecord', {
      method: 'POST',
      headers: { ...f.headers, 'Content-Type': 'application/json', 'X-ReDBox-Api-Version': '2.0' },
      body: JSON.stringify({ metadata: { title: 'Persisted page' } }),
    });
    assert.equal(result.status, 201, await result.clone().text());
    const oid = (await result.json()).data.oid;
    const originalView = await get('/default/rdmp/record/view-orig/' + oid, f.headers);
    assert.equal(originalView.status, 200);
    assert.match(await originalView.text(), /Persisted page \| Portal/);
    const edit = await get('/default/rdmp/record/edit/' + oid, f.headers);
    assert.equal(edit.status, 200, await edit.clone().text());
    assert.match(await edit.text(), /Persisted page \| Portal/);
    assert.match(edit.headers.get('content-security-policy')!, /nonce-/);
    assert.notEqual(edit.headers.get('content-security-policy'), create.headers.get('content-security-policy'));
    const french = await get('/default/rdmp/home?lng=fr&x=safe', { 'X-Forwarded-Host': 'untrusted.invalid' });
    assert.match(await french.text(), /Portail/);
    assert.match(french.headers.get('cache-control')!, /no-store/);
  });
  it('applies the reference framing policy only to the embedded document and matches script nonces', async () => {
    for (const suffix of ['api-docs', 'api-docs/reference', 'api-docs/reference/', 'data-grids']) {
      const response = await get('/default/rdmp/admin/' + suffix, f.headers);
      assert.equal(response.status, 200);
      const policy = response.headers.get('content-security-policy')!;
      const nonce = policy.match(/script-src[^;]*'nonce-([^']+)'/)?.[1];
      assert(nonce);
      assert((await response.text()).includes('nonce="' + nonce + '"'));
      if (suffix.startsWith('api-docs/reference')) {
        assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
        assert.match(policy, /frame-ancestors 'self'/);
        assert.doesNotMatch(policy, /style-src[^;]*nonce-/);
      } else {
        assert.match(policy, /style-src[^;]*nonce-/);
        assert.doesNotMatch(policy, /frame-ancestors 'self'/);
      }
    }
  });
  it('keeps reference-only framing when CSP is disabled', async () => {
    const original = fixtureCsp.enabled;
    try {
      fixtureCsp.enabled = false;
      for (const suffix of ['api-docs', 'api-docs/reference', 'api-docs/reference/', 'data-grids']) {
        const response = await get('/default/rdmp/admin/' + suffix, f.headers);
        assert.equal(response.status, 200);
        assert.equal(response.headers.has('content-security-policy'), false);
        assert.equal(response.headers.has('content-security-policy-report-only'), false);
        assert.equal(response.headers.get('x-frame-options') === 'SAMEORIGIN', suffix.startsWith('api-docs/reference'));
      }
    } finally {
      fixtureCsp.enabled = original;
    }
  });
  it('keeps the deployment prefix for the active overview, logo and language query', async () => {
    const response = await get('/default/rdmp/admin?keep=yes', f.headers);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /rb-admin-sidebar-home[^>]*aria-current="page"/);
    assert.match(html, /rb-admin-site-logo/);
    assert(html.includes('/portal/default/rdmp/admin?keep=yes&amp;lng='));
  });
  it('renders each installed page shell and preserves missing resources and redirect outcomes', async () => {
    const admin = await loginAdmin();
    let emailPages = 0;
    for (const route of pageRoutes.filter(
      route => !route.path.includes(':oid') && route.action !== 'renderDashboardView'
    )) {
      const url = route.path
        .replace('/:branding/:portal', '/default/rdmp')
        .replace(':recordType', 'dataRecord')
        .replace(':name', 'example')
        .replace(':appConfigId', 'menu');
      const email = route.controller === 'EmailTemplateAdminController';
      if (email) {
        assert.equal((await get(url, f.headers)).status, 403);
        emailPages++;
        if (emailPages === 1) {
          // Login establishes identity. Rendering a branded page establishes session scope.
          assert.equal((await get(url, admin)).status, 403);
          const landing = await get('/default/rdmp/admin?keep=yes', admin);
          assert.equal(landing.status, 200);
          await landing.text();
        }
      }
      const response = await get(url, email ? admin : f.headers);
      const expected = route.action === 'figshareSyncIndex' ? 404 : route.action === 'redirectLegacyConsolidatedDashboard' ? 302 : 200;
      assert.equal(response.status, expected, url + ' ' + (await response.clone().text()));
      if (expected === 200) assert.match(response.headers.get('content-type')!, /html/);
      if (route.path.includes('/admin/') && expected === 200) {
        assert.match(response.headers.get('cache-control')!, /no-store/);
      }
    }
    assert.ok(emailPages > 0);
    assert.equal((await get('/default/rdmp/admin/appconfig/edit/absent', f.headers)).status, 404);
    assert.equal((await get('/default/rdmp/dashboard-view/absent', f.headers)).status, 404);
    assert.equal((await get('/default/rdmp/record/edit/absent', f.headers)).status, 404);
    const failed = await get('/default/rdmp/record/view/provider-failure', f.headers);
    assert.equal(failed.status, 500);
    assert.doesNotMatch(await failed.text(), /private backend details/);
    assert.equal((await get('/default/rdmp/dashboard-view/example', f.headers)).status, 200);
    assert.equal((await get('/default/rdmp/home?lng[]=en', f.headers)).status, 400);
    assert.equal((await get('/')).headers.get('location'), '/portal/default/rdmp/home');
  });
  it('retains deployment paths and private cache headers through a real trusted proxy', async () => {
    const proxy = createServer((req, res) => {
      const origin = new URL(f.url);
      const target = URL.parse(req.url ?? '/', origin);
      if (!target) {
        res.writeHead(400).end();
        return;
      }
      if (target.origin !== origin.origin || target.username || target.password) {
        res.writeHead(400).end();
        return;
      }
      const upstream = request(
        origin,
        {
          method: req.method,
          path: target.pathname + target.search,
          headers: { ...req.headers, host: origin.host, 'x-forwarded-host': 'institution.example.invalid', 'x-forwarded-proto': 'https' },
        },
        response => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        }
      );
      upstream.on('error', error => res.destroy(error));
      req.pipe(upstream);
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    try {
      const address = proxy.address();
      assert(address && typeof address !== 'string');
      const url = 'http://127.0.0.1:' + address.port;
      const invalid = await new Promise<number | undefined>((resolve, reject) => {
        request(url, { path: '//invalid.example/' }, response => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject).end();
      });
      assert.equal(invalid, 400);
      const page = await fetch(url + '/portal/default/rdmp/user/login');
      assert.equal(page.status, 200);
      const body = await page.text();
      assert.match(body, /src="\/portal\/default\/rdmp\/js\/index.bundle.js"/);
      assert.match(body, /href="\/portal\/user\/begin_oidc"|local-auth/);
      assert.match(page.headers.get('cache-control')!, /no-store/);
      assert.equal((await fetch(url + '/portal/default/rdmp/styles/theme.css')).status, 200);
    } finally {
      await new Promise<void>(resolve => proxy.close(() => resolve()));
    }
  });
  it('renders themed HTML errors for missing pages, denied records and backend failures', async () => {
    const missing = await get('/default/rdmp/unknown-page', { Accept: 'text/html' });
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type')!, /html/);
    assert.match(await missing.text(), /Page Not Found!/);
    assert.match(missing.headers.get('cache-control')!, /no-store/);
    const known = await get('/default/rdmp/record/edit/absent', { ...f.headers, Accept: 'text/html' });
    assert.equal(known.status, 404);
    assert.match(await known.text(), /Page Not Found!/);
    const created = await fetch(f.url + '/default/rdmp/api/records/metadata/dataRecord', {
      method: 'POST',
      headers: { ...f.headers, 'Content-Type': 'application/json', 'X-ReDBox-Api-Version': '2.0' },
      body: JSON.stringify({ metadata: { title: 'Private error page record' } }),
    });
    assert.equal(created.status, 201);
    const oid = (await created.json()).data.oid;
    await f.identities.create('user', {
      username: 'error-reader',
      type: 'local',
      name: 'Error reader',
      email: 'error-reader@example.invalid',
      password: 'reader-password',
      roles: [f.reader.id],
    });
    const login = await fetch(f.url + '/__test/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'error-reader', password: 'reader-password' }),
    });
    await login.json();
    const denied = await get('/default/rdmp/record/view/' + oid, {
      Cookie: login.headers.get('set-cookie')!.split(';')[0],
      Accept: 'text/html',
    });
    assert.equal(denied.status, 403);
    const deniedHtml = await denied.text();
    assert.match(deniedHtml, /error-403-heading/);
    assert.match(deniedHtml, /href="\/portal\/default\/rdmp\/home"/);
    assert.doesNotMatch(deniedHtml, /Private error page record/);
    const failed = await get('/default/rdmp/record/view/provider-failure', { ...f.headers, Accept: 'text/html' });
    assert.equal(failed.status, 500);
    const html = await failed.text();
    assert.match(html, /error-500-heading/);
    assert.doesNotMatch(html, /private backend details/);
    assert.match(failed.headers.get('content-security-policy')!, /nonce-/);
    const json = await get('/default/rdmp/record/view/provider-failure', { ...f.headers, Accept: 'application/json' });
    assert.equal(json.status, 500);
    assert.equal(await json.text(), '');
  });
  it('terminates an error response safely when the error artifact also fails', async () => {
    failErrorArtifact = true;
    try {
      const failed = await get('/default/rdmp/record/view/provider-failure', { ...f.headers, Accept: 'text/html' });
      assert.equal(failed.status, 500);
      assert.match(failed.headers.get('content-type')!, /text\/plain/);
      assert.equal(await failed.text(), '500 Internal Server Error');
    } finally {
      failErrorArtifact = false;
    }
  });
  it('requires the owning session CSRF token for legacy any-method page routes', async () => {
    const csrf = await get('/csrfToken');
    const cookie = csrf.headers.get('set-cookie')!.split(';')[0];
    const { _csrf } = await csrf.json();
    const headers = { Cookie: cookie };
    const url = f.url + '/default/rdmp/home';
    assert.equal((await fetch(url, { method: 'POST', headers })).status, 403);
    assert.equal(
      (await fetch(url, { method: 'POST', headers: { ...headers, 'X-CSRF-Token': 'invalid' } })).status,
      403
    );
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'X-CSRF-Token': _csrf } })).status, 200);
  });

  it('serves branded assets, cache validators, MIME types, HEAD, and denies private paths', async () => {
    const css = await get('/default/rdmp/styles/theme.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type')!, /text\/css/);
    assert.match(css.headers.get('cache-control')!, /max-age=300/);
    assert.equal(
      (await get('/default/rdmp/styles/theme.css', { 'If-None-Match': css.headers.get('etag')! })).status,
      304
    );
    const js = await get('/default/rdmp/js/index.bundle.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type')!, /javascript/);
    const bundle = path.join(__dirname, '../fixtures/page-assets/default/default/js/index.bundle.js');
    assert.deepEqual(Buffer.from(await js.arrayBuffer()), await readFile(bundle));
    const head = await fetch(f.url + '/default/rdmp/js/index.bundle.js', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    for (const suffix of [
      '/.env',
      '/default/rdmp/.secret',
      '/angular/%2eprivate',
      '/default/rdmp/js/%2e%2e/%2e%2e/.env',
    ])
      assert.equal((await get(suffix)).status, 404, suffix);
    assert.equal((await get('/fonts/branding/unknown/' + 'a'.repeat(64) + '.woff2')).status, 404);
  });
  it('delivers persisted brand logo, favicon, immutable font and single-use preview bytes', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>'
    );
    const initial = await f.pageBranding.getAdminState('default');
    const image = { branding: 'default', portal: 'rdmp', fileBuffer: svg, contentType: 'image/svg+xml' };
    const logo = await f.logos.putLogo({ ...image, expectedDraftRevision: initial.draft.revision });
    assert.equal(logo.state.draft.revision, initial.draft.revision + 1);
    const favicon = await f.logos.putFavicon({ ...image, expectedDraftRevision: logo.state.draft.revision });
    assert.equal(favicon.state.draft.revision, logo.state.draft.revision + 1);
    assert.deepEqual(favicon.state.active.images, initial.active.images);
    const published = await f.pageBranding.publish('default', 'rdmp', f.user, {
      expectedVersion: favicon.state.active.version,
      expectedDraftRevision: favicon.state.draft.revision,
    });
    assert.equal(published.state.active.images.logo?.storageKey, logo.storageKey);
    assert.equal(published.state.active.images.favicon?.storageKey, favicon.storageKey);
    for (const name of ['logo', 'favicon']) {
      const response = await get('/default/rdmp/images/' + name);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type')!, /image\/svg/);
      const bytes = Buffer.from(await response.clone().arrayBuffer());
      assert.equal(createHash('sha256').update(bytes).digest('hex'), name === 'logo' ? logo.hash : favicon.hash);
      assert.match(await response.text(), /<svg/);
      assert.equal(
        (await get('/default/rdmp/images/' + name, { 'If-None-Match': response.headers.get('etag')! })).status,
        304
      );
    }
    const face = await f.typeface.inspectAndStoreFace({
      brandingId: f.brand.id,
      slot: 'regular',
      bytes: await readFile(path.resolve(__dirname, '../../../../test/resources/fonts/test-font-regular.woff2')),
    });
    const font = await get('/fonts/branding/default/' + face.sha256 + '.woff2');
    assert.equal(font.status, 200);
    assert.match(font.headers.get('content-type')!, /font\/woff2/);
    assert.match(font.headers.get('cache-control')!, /immutable/);
    assert.equal((await get('/fonts/branding/other/' + face.sha256 + '.woff2')).status, 404);
    const row = await f.branding.getBrand({ id: f.brand.id });
    const preview = await f.pageBranding.preview('default', 'rdmp', row!.draftRevision ?? 0);
    const response = await get('/default/rdmp/preview/' + preview.token + '.css');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control')!, /no-store/);
    assert.equal((await get('/default/rdmp/preview/' + preview.token + '.css')).status, 404);
  });
  it('delivers safe client settings and authorized compiled expressions without a view hook', async () => {
    const response = await get('/dynamic/apiClientConfig');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).baseUrl, new URL(f.url).origin);
    assert.equal((await get('/dynamic/unknown')).status, 404);
    const expressions = await get('/default/rdmp/dynamicAsset/formCompiledItems/dataRecord?edit=true', f.headers);
    assert.equal(expressions.status, 200, await expressions.clone().text());
    assert.match(expressions.headers.get('content-type')!, /javascript/);
    assert.match(await expressions.text(), /export function evaluate/);
    const post = await fetch(f.url + '/default/rdmp/home', { method: 'POST' });
    assert.equal(post.status, 403);
  });
});
