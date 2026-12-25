import { request as httpRequest } from 'node:http';
import { stat } from 'node:fs/promises';
import { ApplicationRuntime } from '../../src/application';
import { ExpressHost } from '../../src/http/express';
import express from 'express';
import { mountStaticPageArtifacts } from '../../src/http/express/pageAssets';
import { pageResponseHeaders, type PageHeaderInput } from '../../src/http/express/pageHeaders';
import { PathRules } from '../../src/authorization/PathRules';
import assert from 'node:assert/strict';
import ejs from 'ejs';
import { readFile } from 'node:fs/promises';
import { isImmutableAssetPath } from '../../src/http/express/pageHeaders';
import { ownedHttpDeclarations } from '../../src/http/express/apiManifest';
import { portalOwnedHttpRoutes } from '../../src/http/express/ownedRoutes';
import { registerCoreApiRoutes } from '../../src/api-routes/route-registry';
import { testAuthorizedEmailRoute, testIntegrationConnectionRoute } from '../../src/api-routes/groups/appconfig';
import { updateFigshareSourceRoute } from '../../src/api-routes/groups/figshare-source-update';
import { pageRoutes } from '../../src/http/express/pages';
import { expect } from 'chai';
import { mkdtemp, mkdir, writeFile, symlink, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PageArtifacts } from '../../src/pages/Artifacts';
import { execFileSync } from 'node:child_process';
import { pageCsp } from '../../src/pages/csp';
import { csp } from '../../src/config/csp.config';
import { pageLocals } from '../../src/pages/locals';
import { loadPortalConfiguration } from '../../src/configuration';

describe('Installed page artifacts', () => {
  it('renders the localized 403 reason from page locals without writing to the session', async () => {
    const root = path.resolve(__dirname, '../../../..');
    const views = path.join(root, 'views');
    const pages = new PageArtifacts([views], [path.join(root, 'assets')]);
    const messages = JSON.parse(await readFile(path.join(root, 'language-defaults/en/translation.json'), 'utf8'));
    const reason = { message: 'error-auth', detailedMessage: 'authorized-email-denied' };
    const session = Object.freeze({});
    const render = (data: unknown, state: object = session) => pages.render(path.join(views, '403.ejs'), {
      data, req: { session: state },
      TranslationService: { t: (key: string) => messages[key] ?? key },
      BrandingService: { getBrandAndPortalPath: () => '/default/rdmp' },
    });
    try {
      await pages.initialize();
      const html = render(reason);
      assert.match(html, /issue with your user credentials/);
      assert.match(html, /Email is not authorized to login/);
      assert.doesNotMatch(render(undefined), /Email is not authorized to login/);
      assert.doesNotMatch(render({ ...reason, detailedMessage: 'Other failure' }), /Email is not authorized to login/);
      assert.match(render(undefined, { data: reason }), /Email is not authorized to login/);
    } finally {
      await pages.close();
    }
  });

  const sessionSecret = 'fixture-configuration-secret-at-least-32-characters';
  const load = (config: Record<string, unknown>) =>
    loadPortalConfiguration({
      env: { REDBOX_SESSION_SECRET: sessionSecret },
      extensions: {
        providers: [
          {
            name: 'institution',
            root: __dirname,
            declaration: { apiVersion: 1, config },
          },
        ],
      },
    });

  function view(name: string) {
    return readFile(path.resolve(__dirname, '../../../../views', name + '.ejs'), 'utf8');
  }

  it('merges explicitly public client overrides last and excludes general server secrets', async () => {
    const template = await view('apiClientConfig');
    const config = await load({
      api: {
        additionalClientConfig: {
          maxSearchRowsPerPage: 17,
          institution: { enabled: true },
          i18NextOpts: { debug: false },
        },
      },
      redbox: { apiKey: 'private-test-marker' },
      brandingConfigurationDefaults: { auth: { local: { default: { adminPw: 'admin-test-marker' } } } },
      i18n: { editor: { allowedClasses: { p: ['class-a'] } } },
    });
    const before = JSON.stringify(config);
    for (const lang of ['en', 'de']) {
      const output = ejs.render(template, {
        ...pageLocals({
          root: '', origin: config.server.publicUrl, brand: { name: 'institution' }, portal: 'rdmp',
          settings: {}, config: { ...config, startupMinute: 123 }, typeface: null, faviconUrl: '',
          t: key => key, param: () => undefined, bundleHash: () => '', hasRole: () => false,
        }, { lang }),
      });
      const client = JSON.parse(output);
      assert.equal(client.lang, lang);
      assert.equal(client.maxSearchRowsPerPage, 17);
      assert.deepEqual(client.institution, { enabled: true });
      assert.equal(client.i18NextOpts.debug, false);
      assert.deepEqual(client.i18NextOpts.supportedLngs, [lang]);
      assert.deepEqual(client.i18NextOpts.preload, [lang]);
      assert.deepEqual(client.translationEditor, { allowedClasses: { p: ['class-a'] } });
      assert(!('backend' in client.i18NextOpts));
      for (const key of ['redboxSession', 'brandingConfigurationDefaults', 'redbox', 'server'])
        assert(!(key in client));
      for (const marker of [sessionSecret, 'private-test-marker', 'admin-test-marker'])
        assert(!output.includes(marker));
      assert.equal(JSON.stringify(config), before);
    }
  });

  it('retains the Angular development bundle switch used by workspace pages', async () => {
    const template = await view('default/default/listWorkspaces');
    for (const angularDev of [true, false]) {
      const config = await load({ angularDev });
      const html = ejs.render(template, {
        page: {
          config: { ...config, startupMinute: 123 }, root: '/research',
          typeface: { regularUrl: '/research/font.woff2' }, t: (key: string) => key,
        },
        req: {},
        data: { branding: 'default', portal: 'rdmp' },
        contentSecurityPolicyNonce: 'workspace-nonce',
      });
      assert(html.includes('ngCspNonce="workspace-nonce"'));
      assert(html.includes('/research/angular/workspace_list/main.bundle.js?ts=123'));
      assert.equal(html.includes('vendor.bundle.js'), angularDev);
      assert.equal(html.includes('styles.bundle.js'), angularDev);
      assert.equal(html.includes('styles.bundle.css'), !angularDev);
    }
  });

  it('resolves hook precedence, cross-package includes and bundle hashes without exposing private files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sr-pages-'));
    try {
      const [hook, core, assets] = ['hook', 'core', 'assets'].map(name => path.join(dir, name));
      await Promise.all([hook, core, assets].map(root => mkdir(root)));
      await mkdir(path.join(core, 'default/default'), { recursive: true });
      await mkdir(path.join(hook, 'default/default'), { recursive: true });
      await writeFile(path.join(core, 'default/default/footer.ejs'), '<footer><%= text %></footer>');
      await writeFile(
        path.join(hook, 'default/default/layout.ejs'),
        '<article><%- body %><%- include("footer") %></article>'
      );
      await mkdir(path.join(assets, 'angular/form/browser'), { recursive: true });
      await writeFile(path.join(assets, 'angular/form/browser/main-ABCD.js'), '');
      const files = new PageArtifacts([hook, core], [assets]);
      await files.initialize();
      expect(
        files.render(files.view('layout', 'institution', 'rdmp')!, { body: '<h1>Hello</h1>', text: '<safe>' })
      ).to.equal('<article><h1>Hello</h1><footer>&lt;safe&gt;</footer></article>');
      expect(files.bundleHash('form', 'main', '-')).to.equal('-ABCD');
      await files.close();
      await symlink('/etc/passwd', path.join(assets, 'outside'));
      for (const name of ['../passwd', '.env', 'x/.private', 'outside', 'a\\b', '/etc/passwd'])
        expect(files.find([assets], name), name).to.equal(undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('packages pages independently of the source checkout and resolves them from another working directory', async () => {
    const root = path.resolve(__dirname, '../../../..');
    const dir = await mkdtemp(path.join(tmpdir(), 'sr-installed-pages-'));
    try {
      const views = path.join(dir, 'source-views'),
        assets = path.join(dir, 'source-assets'),
        installed = path.join(dir, 'installed');
      await mkdir(views);
      await mkdir(assets);
      await writeFile(path.join(views, 'page.ejs'), '<%- include("nested/partial") %>');
      await mkdir(path.join(views, 'nested'));
      await writeFile(path.join(views, 'nested/partial.ejs'), '<b><%= value %></b>');
      await writeFile(path.join(assets, 'public.css'), 'body{}');
      await writeFile(path.join(assets, '.private'), 'private');
      await symlink('/etc/passwd', path.join(assets, 'outside'));
      execFileSync(
        process.execPath,
        [path.join(root, 'packages/redbox-core/scripts/package-pages.cjs'), views, assets, installed],
        { cwd: dir }
      );
      await rm(views, { recursive: true });
      await rm(assets, { recursive: true });
      const child = execFileSync(
        process.execPath,
        [
          '-e',
          `
        const assert=require('node:assert/strict');
        const {PageArtifacts}=require(process.argv[1]);
        (async()=>{const pages=PageArtifacts.installed(process.argv[2]);await pages.initialize();
          assert.equal(pages.render(pages.view('page','default','rdmp'),{value:'installed'}),'<b>installed</b>');
          assert(pages.find(pages.assets,'public.css'));assert.equal(pages.find(pages.assets,'outside'),undefined);
          assert.equal(pages.find(pages.assets,'.private'),undefined);await pages.close();
          assert.equal(global.sails,undefined);assert(!Object.keys(require.cache).some(file=>file.includes('/node_modules/sails/')));
          console.log('installed-page-proof');})().catch(error=>{console.error(error);process.exitCode=1});
      `,
          path.join(root, 'packages/redbox-core/dist/pages/Artifacts.js'),
          installed,
        ],
        { cwd: dir, encoding: 'utf8' }
      );
      expect(child).to.include('installed-page-proof');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('renders the copied production layout and keeps CSP nonces request scoped', async () => {
    const root = path.resolve(__dirname, '../../../..');
    const dir = await mkdtemp(path.join(tmpdir(), 'sr-packed-pages-'));
    try {
      await cp(path.join(root, 'views'), path.join(dir, 'views'), { recursive: true });
      await mkdir(path.join(dir, 'assets'));
      const files = new PageArtifacts([path.join(dir, 'views')], [path.join(dir, 'assets')]);
      await files.initialize();
      const locals: Record<string, any> = {
        body: '<h1>Persisted title</h1>',
        branding: 'default',
        portal: 'rdmp',
        title: 'Example',
        lang: 'en',
        _csrf: 'token',
        menu: { items: [] },
        req: { path: '/', isAuthenticated: () => false, query: {}, originalUrl: '/institution/default/rdmp/home', session: {} },
      };
      Object.assign(
        locals,
        pageLocals(
          {
            root: '/institution',
            origin: 'http://localhost',
            brand: { name: 'default' },
            portal: 'rdmp',
            typeface: null,
            faviconUrl: '/favicon',
            settings: {},
            config: {},
            t: key => key,
            param: () => '',
            bundleHash: () => '',
            hasRole: () => false,
          },
          locals
        )
      );
      locals.superPartial = (name: string) =>
        files.render(files.view(name.replace(/^\//, ''), 'default', 'rdmp')!, locals);
      const policy = pageCsp({
        configuration: csp,
        pathname: '/home',
        appUrl: 'http://localhost',
        environment: 'development',
      })!;
      locals.contentSecurityPolicyNonce = policy.nonce;
      const html = files.render(files.view('layout', 'default', 'rdmp')!, locals);
      expect(html)
        .to.include('<h1>Persisted title</h1>')
        .and.include('href="/institution"')
        .and.include('nonce="' + policy.nonce + '"');
      expect(policy.headerValue)
        .to.include("'nonce-" + policy.nonce + "'")
        .and.not.include('upgrade-insecure-requests');
      expect(
        pageCsp({ configuration: csp, pathname: '/home', appUrl: 'https://localhost', environment: 'production' })!
          .nonce
      ).not.to.equal(policy.nonce);

      for (const prefix of ['', '/portal']) {
        const publicBase = prefix + '/default/rdmp';
        const brand = { id: 'scope', name: 'default' };
        const role = { id: 'reader' };
        const rules = new PathRules(async () => [
          { path: '/default/rdmp/api/report-config', role, branding: brand, can_read: true },
          { path: '/default/rdmp/admin/named-query', role, branding: brand, can_read: false },
          { path: '/default/rdmp/api/named-query', role, branding: brand, can_update: true },
        ]);
        await rules.loadRules();
        for (const enabled of [false, true]) {
          const settings = {
            auth: { aaf: enabled ? { loginUrl: 'https://id.example.invalid/?a=1&b=2' } : {} },
            systemMessage: { enabled, title: 'Scoped title', message: 'Scoped notice' },
            webAnalytics: { enabled, provider: 'googleAnalytics', trackingId: 'TEST-ID' },
          };
          const scoped = pageLocals({
            root: prefix, origin: 'https://example.invalid', brand, portal: 'rdmp', settings,
            config: enabled ? { static_assets: { logoName: 'brand&logo.png' } } : {},
            pathRules: rules, typeface: null, faviconUrl: '', t: key => key, param: () => undefined,
            bundleHash: () => '', hasRole: () => false,
          }, locals);
          const user = { username: 'fixture', roles: [role] };
          assert(scoped.NamedQueryEditorService.canCreate(brand, 'rdmp', user));
          assert(!scoped.NamedQueryEditorService.canCreate(brand, 'rdmp', { ...user, roles: [] }));
          const canRead = (path: string) => {
            const matched = scoped.PathRulesService!.getRulesFromPath(publicBase + path, brand);
            assert(matched);
            return scoped.PathRulesService!.canRead(matched, user.roles, brand.name);
          };
          assert(canRead('/api/report-config'));
          assert(!canRead('/admin/named-query'));
          assert.deepEqual(scoped.page.settingsFor('other', 'rdmp'), {});
          assert.deepEqual(scoped.page.settingsFor(brand.name, 'other'), {});
          assert.equal(scoped.page.settingsFor(brand.name, 'rdmp'), settings);
          const request = {
            ...locals.req, path: publicBase + '/admin', originalUrl: publicBase + '/admin?keep=yes',
            protocol: 'https', get: () => 'example.invalid', session: { branding: brand.name, portal: 'rdmp' },
          };
          const localsConfig = scoped.page.config;
          const context: Record<string, any> = {
            ...locals, ...scoped, req: request, adminSidebar: { sections: [], footerLinks: [] },
            availableLanguages: enabled ? [{ code: 'en' }, { code: 'fr' }] : [{ code: 'en' }],
          };
          assert.equal(scoped.page.config, localsConfig);
          const render = (name: string) => files.render(files.view(name.replace(/^\//, ''), 'default', 'rdmp')!, context);
          context.partial = render;
          context.superPartial = render;
          const login = render('user/login');
          assert(login.includes(enabled ? "href='https://id.example.invalid/?a=1&amp;b=2'" : "href='#'"));
          assert(!('sails' in scoped));
          for (const layout of ['layout.ejs', 'default/default/record/layout.ejs']) {
            const shell = files.render(path.join(dir, 'views', layout), { ...context, theme: brand.name });
            assert(shell.includes('https://example.invalid' + prefix + '/styles/style.min.css'));
            assert(shell.includes('https://example.invalid' + publicBase + '/styles/theme.css'));
            assert(shell.includes(enabled ? 'images/brand&amp;logo.png' : 'images/logo.svg'));
          }
          assert.deepEqual(login.match(/href=['"][^'"]*\/user\/begin_oidc['"]/g), ["href='" + prefix + "/user/begin_oidc'"]);
          assert.deepEqual(login.match(/src=['"][^'"]*\/images\/Openid_connect_logo\.png['"]/g), ["src='" + prefix + "/images/Openid_connect_logo.png'"]);
          assert.ok(login.includes("src='" + prefix + "/images/aaf_service_223x54.png'"));
          assert.match(login, /<local-auth(?:\s|>)/);
          assert(login.includes(prefix + '/angular/local-auth/browser/main.js'));
          context.menu = { items: [{ label: '<reader>', href: publicBase + '/researcher/home' }], showSearch: true };
          assert(!render('layout/menu').includes('/record/search'));
          context.req = { ...request, isAuthenticated: () => true };
          assert(render('layout/menu').includes(publicBase + '/record/search'));
          assert(render('layout/menu').includes('&lt;reader&gt;'));
          context.req = request;
          Object.assign(context, { titleLabel: 'Plans', recordType: 'rdmp', packageType: 'rdmp' });
          assert(render('dashboard').includes(prefix + '/angular/dashboard/browser/main.js'));
          const sidebar = render('admin/layout/sidebar');
          assert.match(sidebar, /rb-admin-sidebar-home[^>]*aria-current="page"/);
          assert(render('layout/logo').includes('rb-admin-site-logo'));
          for (const error of ['403', '500']) {
            context.body = render(error);
            const result = render('layout');
            assert(result.includes(context.body));
            assert.equal(result.includes('Scoped notice'), enabled);
            assert.equal(result.includes('TEST-ID'), enabled);
            assert.equal(result.includes(publicBase + '/admin?keep=yes&amp;lng=fr'), enabled);
          }
        }
      }
      await files.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Shared record editor and branding templates', () => {
  const root = path.resolve(__dirname, '../../../..');
  const views = path.join(root, 'views');
  const assets = path.join(root, 'assets');
  const base = '/context/default/default';
  const req = { query: { returnTo: 'parties' }, path: base + '/admin/parties' };
  it('Express preserves the party link, loading image, client order and versioned editor assets', async () => {
    const pages = new PageArtifacts([views], [assets]);
    const filename = path.join(views, 'default/default/record/edit.ejs');
    const editor = {
      req, recordType: 'party', oid: 'test', formName: 'edit', rdmp: '', lang: 'en',
      branding: 'default', portal: 'default', contentSecurityPolicyNonce: 'editor-nonce',
    };
    const bundleHash = (_app: string, prefix: string) => '-' + prefix + '12345678';
    const locals = pageLocals({
      root: '/context', origin: 'https://example.invalid', brand: { name: 'default' }, portal: 'default',
      settings: {}, config: {}, typeface: null, faviconUrl: '', param: () => undefined, hasRole: () => false,
      t: key => key, bundleHash,
    }, editor);
    try {
      await pages.initialize();
      const render = async (returnTo: string) => {
        const input = { ...editor, ...locals, req: { ...req, query: { returnTo } } };
        return pages.render(filename, input);
      };
      const html = await render('parties');
      assert(html.includes(base + '/admin/parties'));
      assert(!(await render('other')).includes(base + '/admin/parties'));
      assert(html.includes('/context/images/loading.svg'));
      assert(html.includes('data-redbox-root="/context"'));
      assert(html.includes('ngCspNonce="editor-nonce"'));
      assert.equal(html.match(/nonce="editor-nonce"/g)?.length, 2);
      const script = html.indexOf(base + '/js/');
      assert(script >= 0 && script < html.indexOf('12345678.js'));
      assert(html.includes('12345678.css'));
    } finally { await pages.close(); }
  });
  it('Express inlines only the default logo and keeps custom logo delivery', async () => {
    const pages = new PageArtifacts([views], [assets]);
    const filename = path.join(views, 'default/default/layout/logo.ejs');
    try {
      await pages.initialize();
      const render = async (custom: boolean) => {
        const brand = { name: 'default', logo: custom ? { hash: 'custom' } : undefined };
        const server = { req, adminInitialStyles: true, lang: 'en' };
        const locals = pageLocals({
          root: '/context', origin: 'https://example.invalid', brand, portal: 'default', settings: {}, config: {},
          typeface: null, faviconUrl: '', param: () => undefined, hasRole: () => false, t: key => key, bundleHash: () => '',
        }, server);
        const input = { ...server, ...locals };
        return pages.render(filename, input);
      };
      const inline = await render(false);
      assert.match(inline, /<svg/);
      assert.match(inline, /rb-default-logo-/);
      const custom = await render(true);
      assert.doesNotMatch(custom, /<svg/);
      assert(custom.includes(base + '/'));
    } finally { await pages.close(); }
  });

  it('recognises the current admin stylesheet and the complete administration page inventory', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'page-styles-'));
    try {
      const name = 'admin-initial.abcdef012345.min.css';
      await mkdir(path.join(folder, 'default/default/styles'), { recursive: true });
      await writeFile(path.join(folder, 'default/default/styles', name), '');
      assert.equal(new PageArtifacts([views], [folder]).adminStylesheet(), name);
      assert(isImmutableAssetPath('/default/default/styles/' + name));
      assert(!isImmutableAssetPath('/default/default/styles/admin-initial.min.css'));
      assert.equal(pageRoutes.length, 41);
      for (const suffix of ['parties', 'integrations/figshare/sync', 'api-docs/reference', 'ai-models', 'ai-profiles', 'email-templates', 'data-grids']) {
        const routes = pageRoutes.filter(route => route.path.endsWith('/admin/' + suffix));
        assert.equal(routes.length, 1);
        assert.equal(routes[0].method, 'get');
      }
    } finally { await rm(folder, { recursive: true, force: true }); }
  });
});

describe('Current route ownership', () => {
  it('expands each declared method once and retains the configured mount', () => {
    const routes = portalOwnedHttpRoutes({ server: { rootContext: '/context' }, companion: { enabled: true, route: '/uploads' } });
    const keys = routes.map(route => route.method + ' ' + route.path);
    assert.equal(new Set(keys).size, keys.length);
    for (const page of pageRoutes) {
      const matching = routes.filter(route => route.path.endsWith(page.path));
      assert(matching.length > 0, page.action);
    }
  });

  it('uses current contract declarations for configuration and vocabulary writes', () => {
    const active = registerCoreApiRoutes();
    for (const expected of [testIntegrationConnectionRoute, testAuthorizedEmailRoute, updateFigshareSourceRoute]) {
      const matches = active.filter(route => route.controller === expected.controller && route.action === expected.action);
      assert.equal(matches.length, 1);
      assert.equal(matches[0].method, expected.method);
      assert.equal(matches[0].path, expected.path);
      assert.equal(matches[0].csrf, true);
      const owners = ownedHttpDeclarations.filter(route => route.method === expected.method && route.path === expected.path);
      assert.equal(owners.length, 1);
      assert.equal(owners[0].controller, expected.controller);
      assert.equal(owners[0].action, expected.action);
      assert('csrf' in owners[0]);
      assert.equal(owners[0].csrf, true);
      assert.equal(expected.csrf, true);
    }
  });
});

describe('Static page artifact delivery', () => {
  const request = require('supertest');
  const stable = '/tenant/site/index.bundle.js';
  const stylesheet = '/tenant/site/styles.css';
  const hashed = '/angular/demo/browser/main-ABCDEFG2.js';
  const epoch = new Date(0).toUTCString();

  async function withAssets(check: (files: PageArtifacts, root: string, lower: string) => Promise<void>) {
    const dir = await mkdtemp(path.join(tmpdir(), 'page-delivery-'));
    try {
      const root = path.join(dir, 'override');
      const lower = path.join(dir, 'installed');
      for (const base of [root, lower]) {
        await mkdir(path.join(base, 'angular/demo/browser'), { recursive: true });
      }
      await mkdir(path.join(lower, 'default/default'), { recursive: true });
      await writeFile(path.join(lower, 'default/default/index.bundle.js'), 'first');
      await writeFile(path.join(lower, 'default/default/styles.css'), 'body {}');
      await writeFile(path.join(lower, 'angular/demo/browser/main-ABCDEFG2.js'), 'hashed');
      const files = new PageArtifacts([lower], [root, lower]);
      try {
        await check(files, root, lower);
      } finally {
        await files.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  function mounted(files: PageArtifacts, input: PageHeaderInput, prefix = '/') {
    const server = express();
    const router = express.Router();
    router.use(pageResponseHeaders(input));
    router.use((_req, res, next) => {
      res.cookie('early', 'one');
      const writeHead = res.writeHead;
      res.writeHead = function (...args: Parameters<typeof writeHead>) {
        res.cookie('deferred', 'two');
        return Reflect.apply(writeHead, res, args);
      } as typeof writeHead;
      next();
    });
    mountStaticPageArtifacts(router, files, input);
    router.get('/ordinary', (_req, res) => { res.status(200).end(); });
    router.use((_req, res) => { res.status(404).end(); });
    server.use(prefix, router);
    return request(server);
  }

  function revalidates(headers: { 'cache-control': string; expires: string; pragma: string; 'x-content-type-options': string; 'set-cookie': string[] }, excluded = false) {
    assert.equal(headers['cache-control'], excluded ? 'no-cache, no-store' : 'no-cache');
    assert.equal(headers.expires, epoch);
    assert.equal(headers.pragma, 'no-cache');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['set-cookie'].length, 2);
    assert.match(headers['set-cookie'][0], /^early=/);
    assert.match(headers['set-cookie'][1], /^deferred=/);
  }

  it('revalidates stable branded scripts and styles for GET and HEAD at either mount', async () => {
    await withAssets(async files => {
      for (const prefix of ['', '/portal']) {
        for (const sessionMaxAgeMs of [undefined, 60000]) {
          const client = mounted(files, { sessionMaxAgeMs, publicUrl: 'https://example.invalid' }, prefix || '/');
          for (const url of [stable, stylesheet]) {
            const get = await client.get(prefix + url).expect(200);
            revalidates(get.headers);
            assert.equal(get.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
            const head = await client.head(prefix + url).expect(200);
            revalidates(head.headers);
            assert.equal(head.headers.etag, get.headers.etag);
            assert.equal(head.text, undefined);
          }
        }
      }
    });
  });

  it('returns 304 only while the installed bytes at the stable URL are unchanged', async () => {
    await withAssets(async (files, _root, lower) => {
      const client = mounted(files, { publicUrl: 'http://example.invalid' });
      const first = await client.get(stable).expect(200);
      assert.equal(first.text, 'first');
      assert(first.headers.etag);
      assert.equal(first.headers['cross-origin-opener-policy'], undefined);
      const conditional = () => client.get(stable).set('If-None-Match', first.headers.etag);
      const same = await conditional().expect(304);
      assert.equal(same.headers['cache-control'], 'no-cache');
      await writeFile(path.join(lower, 'default/default/index.bundle.js'), 'replacement');
      const changed = await conditional().expect(200);
      revalidates(changed.headers);
      assert.equal(changed.text, 'replacement');
      assert.notEqual(changed.headers.etag, first.headers.etag);
    });
  });

  it('keeps immutable GET and HEAD public without early or deferred cookies', async () => {
    await withAssets(async files => {
      const client = mounted(files, {}, '/portal');
      for (const method of ['get', 'head']) {
        const result = await client[method]('/portal' + hashed).expect(200);
        assert.equal(result.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert(Date.parse(result.headers.expires) > Date.now());
        assert.equal(result.headers.pragma, undefined);
        assert.equal(result.headers['set-cookie'], undefined);
        assert.equal(result.headers['x-content-type-options'], 'nosniff');
      }
    });
  });

  it('prioritizes explicit exclusions over immutable names even at nonpositive session ages', async () => {
    await withAssets(async files => {
      for (const sessionMaxAgeMs of [undefined, 0, -1]) {
        const client = mounted(files, { sessionMaxAgeMs, noCache: ['.js'] });
        for (const url of [stable, hashed]) {
          revalidates((await client.get(url).expect(200)).headers, true);
          revalidates((await client.head(url).expect(200)).headers, true);
        }
      }
    });
  });

    it('prevents negative caching of missing bundles while retaining dynamic page policies', async () => {
    await withAssets(async files => {
      const client = mounted(files, { sessionMaxAgeMs: 60000, noCache: ['/private'] });
      const missing = hashed.replace('ABCDEFG2', 'ABCDEFG3');
        for (const method of ['get', 'head'] as const) {
          for (const name of [missing, '/styles/unavailable.css']) {
            const response = await client[method](name + '?version=1').expect(404);
            assert.equal(response.headers['cache-control'], 'no-cache, no-store, must-revalidate');
            assert.equal(response.headers.pragma, 'no-cache');
            assert.equal(response.headers.expires, '0');
            assert.equal(response.headers['set-cookie'].length, 2);
          }
        }
      for (const response of [
        await client.post(hashed).expect(404),
        await client.get('/ordinary').expect(200)
      ]) {
        assert.equal(response.headers['cache-control'], 'max-age=60, private');
        assert.equal(response.headers['set-cookie'].length, 2);
      }
      const excluded = await client.get('/private').expect(404);
      assert.equal(excluded.headers['cache-control'], 'no-cache, no-store');
      assert.equal(excluded.headers.expires, epoch);
    });
  });

  it('resolves only deliverable bundle kinds across ordered roots and sibling candidates', async () => {
    await withAssets(async (files, root, lower) => {
      const upper = path.join(root, 'angular/demo/browser');
      const base = path.join(lower, 'angular/demo/browser');
      await writeFile(path.join(upper, 'main-A.css'), 'wrong');
      await mkdir(path.join(upper, 'main-B.js'));
      const outside = path.join(path.dirname(root), 'outside.js');
      await writeFile(outside, 'outside');
      await symlink(outside, path.join(upper, 'main-C.js'));
      assert.equal(files.bundleHash('demo', 'main'), 'ABCDEFG2');
      await writeFile(path.join(upper, 'main-Z.js'), 'override');
      assert.equal(files.bundleHash('demo', 'main', '-', '.js'), '-Z.js');
      await writeFile(path.join(upper, 'styles-A.js'), 'wrong');
      await writeFile(path.join(base, 'styles-B.css'), 'styles');
      assert.equal(files.bundleHash('demo', 'styles'), 'B');
      for (const prefix of ['polyfills', 'scripts', 'chunk']) {
        await writeFile(path.join(upper, prefix + '-A.css'), 'wrong');
        assert.equal(files.bundleHash('demo', prefix), '');
        await writeFile(path.join(base, prefix + '-B.js'), 'valid');
        assert.equal(files.bundleHash('demo', prefix), 'B');
      }
      await writeFile(path.join(upper, 'custom-X.css'), 'other');
      assert.equal(files.bundleHash('demo', 'custom'), 'X');
      assert.equal(files.bundleHash('demo', 'absent', '[', ']', true), '[]');
      assert.equal(files.bundleHash('demo', 'absent', '[', ']'), '');
    });
  });

    for (const rootContext of ['', '/tenant/portal']) {
      it(`protects unhandled bundle misses without overriding extension delivery at ${rootContext || '/'}`, async () => {
        await withAssets(async files => {
          const missing = hashed.replace('ABCDEFG2', 'ABCDEFG3');
          const host = new ExpressHost(new ApplicationRuntime({ config: {}, log: { warn() {} } }), {
            hostname: '127.0.0.1',
            port: 0,
            rootContext,
            prepare: async router => {
              router.use(pageResponseHeaders({ sessionMaxAgeMs: 600000 }));
              mountStaticPageArtifacts(router, files);
              router.get(missing, (req, res, next) => {
                if (req.query.extension !== 'yes') return next();
                res.send('extension');
              });
            },
          });
          try {
            await host.initialize();
            await host.activate();
            const url = `http://127.0.0.1:${host.address()!.port}${rootContext}${missing}`;
            for (const method of ['GET', 'HEAD']) {
              const response = await fetch(url + '?version=1', { method, headers: { Connection: 'close' } });
              const body = await response.text();
              assert.equal(response.status, 404);
              assert.equal(response.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
                assert.equal(response.headers.get('pragma'), 'no-cache');
                assert.equal(response.headers.get('expires'), '0');
              if (method === 'HEAD') assert.equal(body, '');
            }
            const extension = await fetch(url + '?extension=yes', { headers: { Connection: 'close' } });
            assert.equal(await extension.text(), 'extension');
            assert.equal(extension.status, 200);
            assert.equal(extension.headers.get('cache-control'), 'max-age=600, private');
          } finally {
            await host.stop();
          }
        });
      });
    }

  it('revalidates resolved files on ExpressHost without enabling automatic JSON tags', async () => {
    await withAssets(async (files, _root, lower) => {
      const application = new ApplicationRuntime({ config: {}, log: { warn() {} } });
      const host = new ExpressHost(application, {
        hostname: '127.0.0.1',
        port: 0,
        prepare: async router => {
          router.get('/ordinary', (_req, res) => { res.json({ ok: true }); });
          router.use((req, res, next) => {
            if (req.path === stylesheet) res.set('ETag', '"owner"');
            next();
          });
          mountStaticPageArtifacts(router, files, {});
        }
      });
      try {
        await host.initialize();
        await host.activate();
        const address = host.address();
        assert(address);
        const read = (method: 'GET' | 'HEAD', url: string, headers: Record<string, string> = {}) =>
          new Promise<{ status: number | undefined; headers: import('node:http').IncomingHttpHeaders; body: string }>(
            (resolve, reject) => {
              const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path: url, method, headers, agent: false }, res => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.once('error', reject);
                res.once('end', () => resolve({
                  status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString()
                }));
              });
              req.once('error', reject);
              req.end();
            }
          );
        const file = path.join(lower, 'default/default/index.bundle.js');
        const expected = async () => {
          const info = await stat(file);
          return `W/"${info.size.toString(16)}-${info.mtime.getTime().toString(16)}"`;
        };
        const tag = await expected();
        const first = await read('GET', stable);
        assert.equal(first.status, 200);
        assert.equal(first.body, 'first');
        assert.equal(first.headers.etag, tag);
        const head = await read('HEAD', stable);
        assert.equal(head.status, 200);
        assert.equal(head.headers.etag, tag);
        assert.equal(head.body, '');
        const modified = first.headers['last-modified'];
        assert(modified);
        for (const method of ['GET', 'HEAD'] as const) {
          const match = await read(method, stable, { 'If-None-Match': tag });
          assert.equal(match.status, 304);
          assert.equal(match.headers.etag, tag);
          assert.equal(match.body, '');
          const dated = await read(method, stable, { 'If-Modified-Since': modified });
          assert.equal(dated.status, 304);
          assert.equal(dated.body, '');
        }
        const stale = await read('GET', stable, { 'If-None-Match': '"stale"' });
        assert.equal(stale.status, 200);
        assert.equal(stale.body, 'first');
        assert.equal(stale.headers.etag, tag);
        await writeFile(file, 'different length');
        const changed = await read('GET', stable, { 'If-None-Match': tag });
        assert.equal(changed.status, 200);
        assert.equal(changed.body, 'different length');
        assert.notEqual(changed.headers.etag, tag);
        assert.equal(changed.headers.etag, await expected());
        const owned = await read('GET', stylesheet);
        assert.equal(owned.status, 200);
        assert.equal(owned.headers.etag, '"owner"');
        const ordinary = await read('GET', '/ordinary');
        assert.equal(ordinary.status, 200);
        assert.deepEqual(JSON.parse(ordinary.body), { ok: true });
        assert.equal(ordinary.headers.etag, undefined);
      } finally {
        await host.stop();
      }
    });
  });
});
