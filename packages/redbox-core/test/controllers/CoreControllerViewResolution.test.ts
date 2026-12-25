let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import * as sinon from 'sinon';

const testRequire = createRequire(__filename);

describe('CoreController hook view resolution', function () {
  let appPath: string;
  let controller: { sendView(req: Sails.Req, res: Sails.Res, view: string, locals?: object): void };
  let originalSails: unknown;

  function writeJson(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
  }

  function writeFile(filePath: string, content = ''): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }

  function createHook(packageName = 'redbox-hook-client'): string {
    const hookRoot = path.join(appPath, 'node_modules', packageName);
    writeJson(path.join(hookRoot, 'package.json'), {
      name: packageName,
      main: 'index.js',
      sails: { isHook: true },
    });
    writeFile(path.join(hookRoot, 'index.js'), 'module.exports = {};');
    return hookRoot;
  }

  function createReq() {
    return {
      options: {
        locals: {
          branding: 'brand',
          portal: 'portal',
        },
      },
    };
  }

  function createRes() {
    return {
      locals: {},
      notFound: sinon.stub(),
      statusCode: 200,
      status: sinon.stub().callsFake(function (this: { statusCode: number }, status: number) {
        this.statusCode = status;
        return this;
      }),
      type: sinon.stub().returnsThis(),
      send: sinon.stub(),
      view: sinon.stub(),
    };
  }

  beforeEach(function () {
    const { Controllers } = testRequire('../../src/CoreController') as typeof import('../../src/CoreController');
    const { createSinonStubLogger } = testRequire('../logger.test') as typeof import('../logger.test');
    class TestController extends Controllers.Core.Controller {}

    originalSails = (global as { sails?: unknown }).sails;
    originalUnderscore = (global as { _?: unknown })._;
    appPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-core-controller-')));
    writeJson(path.join(appPath, 'package.json'), {
      dependencies: {
        'redbox-hook-client': '1.0.0',
      },
    });
    (global as { sails?: unknown }).sails = {
      config: {
        appPath,
        ng2: {
          use_bundled: false,
          apps: {},
        },
      },
      log: createSinonStubLogger(sinon),
    };
    (global as { _?: unknown })._ = testRequire('lodash');
    controller = new TestController();
  });

  let originalUnderscore: unknown;

  afterEach(function () {
    fs.rmSync(appPath, { recursive: true, force: true });
    (global as { sails?: unknown }).sails = originalSails;
    (global as { _?: unknown })._ = originalUnderscore;
    sinon.restore();
  });

  it('resolves hook views without copying them into app views', function () {
    const hookRoot = createHook();
    const hookView = path.join(hookRoot, 'views', 'default', 'default', 'homepage.ejs');
    writeFile(hookView, 'hook homepage');

    const req = createReq();
    const res = createRes();
    controller.sendView(req as unknown as Sails.Req, res as unknown as Sails.Res, 'homepage');

    expect(res.notFound.called).to.equal(false);
    expect(res.view.firstCall.args[0]).to.equal(hookView.slice(0, -'.ejs'.length));
    expect(res.view.firstCall.args[1].templateDirectoryLocation).to.equal(`${path.dirname(hookView)}${path.sep}`);
    expect(res.view.firstCall.args[1].__dirname).to.equal(hookView);
  });

  it('uses a hook view ahead of a core view for the same candidate path', function () {
    const hookRoot = createHook();
    const coreView = path.join(appPath, 'views', 'default', 'default', 'homepage.ejs');
    const hookView = path.join(hookRoot, 'views', 'default', 'default', 'homepage.ejs');
    writeFile(coreView, 'core homepage');
    writeFile(hookView, 'hook homepage');

    const res = createRes();
    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, 'homepage');

    expect(res.view.firstCall.args[0]).to.equal(hookView.slice(0, -'.ejs'.length));
    expect(res.view.firstCall.args[1].templateDirectoryLocation).to.equal(`${path.dirname(hookView)}${path.sep}`);
  });

  it('uses a core brand-specific view before a hook default/default view', function () {
    const hookRoot = createHook();
    const coreView = path.join(appPath, 'views', 'brand', 'portal', 'homepage.ejs');
    const hookView = path.join(hookRoot, 'views', 'default', 'default', 'homepage.ejs');
    writeFile(coreView, 'core branded homepage');
    writeFile(hookView, 'hook default homepage');

    const res = createRes();
    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, 'homepage');

    expect(res.view.firstCall.args[0]).to.equal('brand/portal/homepage');
    expect(res.view.firstCall.args[1].templateDirectoryLocation).to.equal(`${path.dirname(coreView)}${path.sep}`);
  });

  it('allows a hook view to use a core layout', function () {
    const hookRoot = createHook();
    const hookView = path.join(hookRoot, 'views', 'default', 'default', 'homepage.ejs');
    const coreLayout = path.join(appPath, 'views', 'default', 'default', 'layout.ejs');
    writeFile(hookView, 'hook homepage');
    writeFile(coreLayout, '<%- body %>');

    const res = createRes();
    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, 'homepage');

    const locals = res.view.firstCall.args[1];
    expect(locals.layout).to.equal(false);
    expect(path.resolve(path.dirname(hookView), locals._layoutFile)).to.equal(coreLayout);
    expect(locals.layoutDirectoryLocation).to.equal(`${path.dirname(coreLayout)}${path.sep}`);
  });

  it('adds core mirror directories so hook layouts can include core-level files', function () {
    const hookRoot = createHook();
    const hookView = path.join(hookRoot, 'views', 'default', 'default', 'homepage.ejs');
    const hookLayout = path.join(hookRoot, 'views', 'default', 'default', 'layout.ejs');
    writeFile(hookView, 'hook homepage');
    writeFile(hookLayout, '<% include("../../functions") %><%- body %>');
    writeFile(path.join(appPath, 'views', 'functions.ejs'), '<% /* core helpers */ %>');

    const res = createRes();
    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, 'homepage');

    const locals = res.view.firstCall.args[1];
    expect(path.resolve(path.dirname(hookView), locals._layoutFile)).to.equal(hookLayout);
    expect(locals.views).to.include(path.join(appPath, 'views', 'default', 'default'));
  });

  it('exposes the actual core layout directory so hook partials can resolve from core layouts', function () {
    const hookRoot = createHook();
    const coreView = path.join(appPath, 'views', 'default', 'default', 'researcher', 'home.ejs');
    const coreLayout = path.join(appPath, 'views', 'default', 'default', 'layout.ejs');
    writeFile(coreView, 'core homepage');
    writeFile(coreLayout, '<%- superPartial("/layout/footer.ejs", branding, portal, true) %>');
    writeFile(path.join(hookRoot, 'views', 'default', 'default', 'layout', 'footer.ejs'), 'hook footer');

    const res = createRes();
    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, 'researcher/home');

    expect(res.view.firstCall.args[1].templateDirectoryLocation).to.equal(`${path.dirname(coreView)}${path.sep}`);
    expect(res.view.firstCall.args[1].layoutDirectoryLocation).to.equal(`${path.dirname(coreLayout)}${path.sep}`);
    expect(res.view.firstCall.args[1].layoutDirectoryLocation).not.to.equal(
      res.view.firstCall.args[1].templateDirectoryLocation
    );
  });

  it('binds fresh Sails locals before rendering login, nested partials, navigation and dashboard', function () {
    const ejs = testRequire('ejs') as typeof import('ejs');
    const root = path.resolve(__dirname, '../../../../views');
    const globals = globalThis as unknown as Record<string, unknown>;
    const keys = ['BrandingService', 'CacheService', 'TranslationService', 'superPartial', 'displayValue', 'hasRole', 'hasAdminRole'];
    const saved = keys.map(key => Object.getOwnPropertyDescriptor(globals, key));
    const brand = {
      getRootContext: () => '/mount',
      getBrandAndPortalPath: (req: Sails.Req) => '/mount/' + req.params.branding + '/rdmp',
      getBrandNameFromReq: (req: Sails.Req) => req.params.branding,
      getBrand: (name: string) => ({ name }),
      hasActiveCustomTypeface: () => false,
    };
    try {
      for (const key of keys.slice(3)) delete globals[key];
      globals.BrandingService = brand;
      globals.CacheService = { getNgAppFileHash: (app: string) => '-' + app };
      globals.TranslationService = { t: (key: string) => 'fallback-' + key };
      Object.assign(sails.config, { static_assets: { logoName: 'logo.png' } });
      writeFile(path.join(appPath, 'views/default/default/user/login.ejs'));
      const capture = (name: string, translated: boolean) => {
        const forged = { base: '/untrusted' };
        const req = {
          params: { branding: name, portal: 'rdmp' }, session: { branding: name },
          path: '/mount/' + name + '/rdmp/home', param: (key: string) => key === 'name' ? name : undefined,
          query: { page: forged }, body: { page: forged }, isAuthenticated: () => true,
          ...(translated ? { options: { locals: { page: forged, TranslationService: { t: (key: string) => name + '-' + key } } } } : {}),
        };
        const res = createRes();
        controller.sendView(req as unknown as Sails.Req, res as unknown as Sails.Res, 'user/login', { page: forged });
        const locals = res.view.firstCall.args[1];
        expect(locals.page).not.to.equal(forged);
        expect(locals.page.param('name')).to.equal(name);
        return { ...locals, req, branding: name, portal: 'rdmp' };
      };
      const first = capture('alpha', true);
      const second = capture('beta', false);
      expect(first.page).not.to.equal(second.page);
      expect(first.page.base).to.equal('/mount/alpha/rdmp');
      expect(second.page.base).to.equal('/mount/beta/rdmp');
      expect(first.page.t('key')).to.equal('alpha-key');
      expect(second.page.t('key')).to.equal('fallback-key');
      expect(first.page.reportBrand.name).to.equal('alpha');
      const render = (name: string): string => {
        const filename = path.join(root, 'default/default', name);
        return ejs.render(fs.readFileSync(filename, 'utf8'), {
          ...first, partial: render, ViewUtilsService: { resolvePartialPath: (value: string) => value },
          menu: { items: [{ label: '<team>', href: '/team' }], showSearch: true },
          titleLabel: 'My dashboard', recordType: 'rdmp', packageType: 'rdmp',
        }, { filename });
      };
      expect(globals.superPartial).to.equal(undefined);
      const login = render('user/login.ejs');
      expect(login).to.include('/mount/user/begin_oidc').and.include('/mount/angular/local-auth/browser/main-local-auth.js');
      expect(globals.superPartial).to.equal(undefined);
      const partial = first.superPartial as (name: string, branding: string, portal: string, layout: boolean) => string;
      const menu = partial('/layout/menu.ejs', 'alpha', 'rdmp', true);
      expect(menu).to.include('&lt;team&gt;').and.include('/mount/alpha/rdmp/record/search');
      expect(partial('/layout/logo.ejs', 'alpha', 'rdmp', true)).to.include('/mount/alpha/rdmp/images/logo');
      expect(render('../rdmp/dashboard.ejs')).to.include('/mount/angular/dashboard/browser/main-dashboard.js');
    } finally {
      keys.forEach((key, i) => {
        const descriptor = saved[i];
        if (descriptor) Object.defineProperty(globals, key, descriptor);
        else delete globals[key];
      });
    }
  });

  it('guards optional branding locals in the core layout head extension point', function () {
    const viewsRoot = path.resolve(__dirname, '../../../../views');
    const layout = fs.readFileSync(path.join(viewsRoot, 'default/default/layout.ejs'), 'utf8');
    const functions = fs.readFileSync(path.join(viewsRoot, 'functions.ejs'), 'utf8');

    expect(layout).to.include(
      "typeof branding !== 'undefined' && branding != null ? branding : (typeof pageClientConfiguration !== 'undefined' ? page.brand.name : BrandingService.getBrandNameFromReq(req))"
    );
    expect(layout).to.include(
      "typeof portal !== 'undefined' && portal != null ? portal : (typeof pageClientConfiguration !== 'undefined' ? page.portal : BrandingService.getPortalFromReq(req))"
    );
    expect(functions).to.include("typeof templateDirectoryLocation !== 'undefined'");
    expect(functions).to.include('sails.config.appPath + "/views/default/default"');
  });

  it('renders a root error view with the hook layout', function () {
    const hookRoot = createHook();
    const coreErrorView = path.join(appPath, 'views', '404.ejs');
    const hookLayout = path.join(hookRoot, 'views', 'default', 'default', 'layout.ejs');
    writeFile(coreErrorView, 'not found');
    writeFile(hookLayout, '<%- body %>');

    const res = createRes();
    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, '404');

    expect(res.notFound.called).to.equal(false);
    expect(res.view.firstCall.args[0]).to.equal('404');
    expect(path.resolve(path.dirname(coreErrorView), res.view.firstCall.args[1]._layoutFile)).to.equal(hookLayout);
  });

  it('recovers branding and portal from an unmatched branded URL', function () {
    const hookRoot = createHook();
    const coreErrorView = path.join(appPath, 'views', '404.ejs');
    const hookLayout = path.join(hookRoot, 'views', 'brand', 'portal', 'layout', 'layout.ejs');
    writeFile(coreErrorView, 'not found');
    writeFile(hookLayout, '<%- body %>');

    const req = {
      originalUrl: '/brand/portal/page-that-does-not-exist',
      options: { locals: {} },
    };
    const res = createRes();
    controller.sendView(req as unknown as Sails.Req, res as unknown as Sails.Res, '404');

    const locals = res.view.firstCall.args[1];
    expect(locals.branding).to.equal('brand');
    expect(locals.portal).to.equal('portal');
    expect(path.resolve(path.dirname(coreErrorView), locals._layoutFile)).to.equal(hookLayout);
  });

  it('terminates with a 404 when the requested view and 404 template are unavailable', function () {
    const res = createRes();

    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, 'missing-view');

    expect(res.notFound.called).to.equal(false);
    expect(res.status.calledOnceWithExactly(404)).to.equal(true);
    expect(res.type.calledOnceWithExactly('text/plain')).to.equal(true);
    expect(res.send.calledOnceWithExactly('404 Not Found')).to.equal(true);
  });

  it('preserves an assigned error status when the error view is unavailable', function () {
    const res = createRes();
    res.statusCode = 500;

    controller.sendView(createReq() as unknown as Sails.Req, res as unknown as Sails.Res, '500');

    expect(res.notFound.called).to.equal(false);
    expect(res.status.calledOnceWithExactly(500)).to.equal(true);
    expect(res.send.calledOnceWithExactly('500 Internal Server Error')).to.equal(true);
  });
});
