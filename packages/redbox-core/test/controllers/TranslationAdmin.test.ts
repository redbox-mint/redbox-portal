import { expect } from 'chai';
import * as sinon from 'sinon';
import { Controllers } from '../../src/controllers/TranslationController';
import { adminTranslationApiRoutes } from '../../src/api-routes/groups/admin-translation';
import { auth } from '../../src/config/auth.config';

describe('Translation admin endpoints', () => {
  let controller: Controllers.Translation;
  let req: any;
  let res: any;
  let service: any;
  beforeEach(() => {
    service = { updateDisplayName: sinon.stub().resolves({ locale: 'en', namespace: 'translation', displayName: 'English' }) };
    Object.assign(global, {
      BrandingService: { getBrand: sinon.stub().returns({ id: 'brand-1' }) },
      RolesService: { getAdminFromBrand: sinon.stub().returns({ id: 'admin-brand-1' }) },
      UsersService: { hasRole: sinon.stub().returns(true) },
      I18nEntriesService: service,
    });
    controller = new Controllers.Translation();
    req = { user: {}, params: { branding: 'default', locale: 'en', namespace: 'translation' }, body: { displayName: ' English ' } };
    req.query = {};
    res = Object.fromEntries(['json', 'badRequest', 'notFound', 'forbidden', 'serverError', 'status', 'set'].map(k => [k, sinon.stub()]));
    res.status.returns(res);
  });
  afterEach(() => { for (const key of ['BrandingService', 'RolesService', 'UsersService', 'I18nEntriesService']) delete (global as any)[key]; sinon.restore(); });
  it('renames metadata for the route brand without accepting bundle data', async () => {
    await controller.updateDisplayName(req, res);
    expect(service.updateDisplayName.firstCall.args).to.deep.equal([{ id: 'brand-1' }, 'en', 'translation', 'English']);
    expect(res.json.calledOnce).to.equal(true);
    req.body.data = { label: 'unexpected' };
    await controller.updateDisplayName(req, res);
    expect(res.badRequest.calledOnce).to.equal(true);
    expect(service.updateDisplayName.calledOnce).to.equal(true);
  });
  for (const name of ['', 'x'.repeat(101), '<script>', 'hello\nworld', 1, null]) {
    it(`rejects invalid display name ${JSON.stringify(name)}`, async () => {
      req.body.displayName = name;
      await controller.updateDisplayName(req, res);
      expect(res.badRequest.calledOnce).to.equal(true);
      expect(service.updateDisplayName.called).to.equal(false);
    });
  }
  it('rejects unsafe locale paths', async () => {
    req.params.locale = '../en';
    await controller.updateDisplayName(req, res);
    expect(res.badRequest.calledOnce).to.equal(true);
  });
  it('returns 404 for a missing brand-scoped bundle', async () => {
    service.updateDisplayName.resolves(null);
    await controller.updateDisplayName(req, res);
    expect(res.notFound.calledOnce).to.equal(true);
  });
  it('denies anonymous users and users without this brand Admin role', async () => {
    (global as any).UsersService.hasRole.returns(false);
    await controller.updateDisplayName(req, res);
    req.user = undefined;
    await controller.updateDisplayName(req, res);
    expect(res.forbidden.callCount).to.equal(2);
    expect(service.updateDisplayName.called).to.equal(false);
  });
  it('denies anonymous and foreign-brand writes even when path rules permit them', async () => {
    Object.assign(global, { UsersService: { hasRole: () => false } });
    for (const user of [undefined, { roles: [{ id: 'other-admin' }] }]) {
      req.user = user;
      await controller.setEntryApp(req, res);
      await controller.setBundleApp(req, res);
    }
    expect(res.forbidden.callCount).to.equal(4);
    expect(res.serverError.called).to.equal(false);
  });
  it('loads provenance/counts and reverts only for the route brand', async () => {
    service.editorEntries = sinon.stub().resolves([{ key: 'label', value: 'Custom', provenance: 'override' }]);
    service.languageSummaries = sinon.stub().resolves([{ code: 'en', translated: 1, total: 2 }]);
    service.revertEntry = sinon.stub().resolves({ key: 'label', value: 'Default' });
    await controller.editorEntries(req, res);
    expect(service.editorEntries.firstCall.args).to.deep.equal([{ id: 'brand-1' }, 'en', 'translation']);
    await controller.languageSummaries(req, res);
    expect(service.languageSummaries.firstCall.args).to.deep.equal([{ id: 'brand-1' }]);
    req.body = { key: 'label' };
    await controller.revertEntry(req, res);
    expect(service.revertEntry.firstCall.args).to.deep.equal([{ id: 'brand-1' }, 'en', 'translation', 'label']);
    service.revertEntry.resolves(null);
    await controller.revertEntry(req, res);
    expect(res.notFound.calledOnce).to.equal(true);
  });
  it('denies non-Admins on every provenance route', async () => {
    (global as any).UsersService.hasRole.returns(false);
    for (const action of ['editorEntries', 'languageSummaries', 'revertEntry']) await controller[action](req, res);
    expect(res.forbidden.callCount).to.equal(3);
  });

  it('keeps preview read-only and requires its token for apply', async () => {
    const preview = { previewToken: 'a'.repeat(64), counts: { added: 1 } };
    service.previewImport = sinon.stub().resolves(preview);
    service.applyImport = sinon.stub().resolves({ applied: 1 });
    req.body = { json: '{"key":"value"}' };
    await controller.previewImport(req, res);
    expect(service.previewImport.firstCall.args).to.deep.equal([{ id: 'brand-1' }, 'en', 'translation', req.body.json, false]);
    expect(service.applyImport.called).to.equal(false);
    await controller.applyImport(req, res);
    expect(res.badRequest.calledOnce).to.equal(true);
    req.body.previewToken = preview.previewToken;
    await controller.applyImport(req, res);
    expect(service.applyImport.firstCall.args.slice(0, 3)).to.deep.equal([{ id: 'brand-1' }, 'en', 'translation']);
  });
  it('returns size/stale errors safely and rejects non-boolean unknown options', async () => {
    service.previewImport = sinon.stub();
    req.body = { json: 'x'.repeat(2 * 1024 * 1024 + 1) };
    await controller.previewImport(req, res);
    expect(res.status.calledWith(413)).to.equal(true);
    req.body = { json: '{}', keepUnknown: 'true' };
    await controller.previewImport(req, res);
    expect(res.badRequest.calledOnce).to.equal(true);
    service.applyImport = sinon.stub().rejects(Object.assign(new Error('Preview is stale; preview again'), { status: 409 }));
    req.body = { json: '{}', keepUnknown: false, previewToken: 'a'.repeat(64) };
    await controller.applyImport(req, res);
    expect(res.status.calledWith(409)).to.equal(true);
  });
  it('exports JSON with a safe download filename', async () => {
    service.exportBundle = sinon.stub().resolves({ label: 'Parent', 'label.help': 'Help' });
    await controller.exportBundle(req, res);
    expect(service.exportBundle.firstCall.args).to.deep.equal([{ id: 'brand-1' }, 'en', 'translation', false]);
    expect(res.set.calledWith('Content-Disposition', 'attachment; filename="translations-en-translation.json"')).to.equal(true);
    expect(res.json.firstCall.args[0]).to.deep.equal({ label: 'Parent', 'label.help': 'Help' });
  });
  it('denies every import/export action to users without the route brand Admin role', async () => {
    (global as any).UsersService.hasRole.returns(false);
    for (const action of ['previewImport', 'applyImport', 'exportBundle']) await controller[action](req, res);
    expect(res.forbidden.callCount).to.equal(3);
  });

  it('registers contract routes with CSRF and brand Admin protection', () => {
    for (const route of adminTranslationApiRoutes) {
      expect(route.csrf).to.equal(true);
      expect(route.extensions['x-redbox-roles']).to.deep.equal(['Admin']);
    }
    expect(auth.rules.some(r => r.path === '/:branding/:portal/admin/translation(/*)' && r.role === 'Admin')).to.equal(true);
  });
});
