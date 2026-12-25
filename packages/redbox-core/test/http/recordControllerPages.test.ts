import { DeletedRecordReader } from '../../src/records/DeletedRecordReader';
import { deliverForm } from '../../src/forms/FormDelivery';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { UserModel } from '../../src/model/storage/UserModel';
import * as sinon from 'sinon';
import { adminDashboard } from '../../src/config/adminDashboard.config';
import { httpRecordPagesFixture } from '../helpers/httpRecordPagesFixture';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';

let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});

describe('Dashboard context and browser record disclosure', () => {
  const base = '/default/portal';
  let f: Awaited<ReturnType<typeof httpRecordPagesFixture>>;
  let config: sinon.SinonStub, context: sinon.SinonStub, definition: sinon.SinonStub;
  let dashboard: Record<string, unknown>;
  beforeEach(async () => {
    config = sinon.stub().resolves(adminDashboard.party);
    context = sinon.stub().resolves({});
    definition = sinon.stub();
    f = await httpRecordPagesFixture(pages => {
      Object.assign(pages.dashboards, {
        getRecordTypeDashboardConfig: config, getDashboardTypeDefinition: definition,
      });
      pages.dashboardContext = context;
      // The fixture portal has no dashboard. Resolve the real RDMP template for that view only.
      const view = pages.artifacts.view.bind(pages.artifacts);
      pages.artifacts.view = (name, brand, portal) => view(name, brand, name === 'dashboard' ? 'rdmp' : portal);
      const render = pages.artifacts.render.bind(pages.artifacts);
      pages.artifacts.render = (file, locals) => {
        if ('dashboardType' in locals && locals.recordType) dashboard = locals;
        return render(file, locals);
      };
    });
  });
  afterEach(async () => {
    await f?.close();
    sinon.restore();
  });
  async function render(path: string) {
    dashboard = {};
    const result = await f.request(base + path, { headers: { Accept: 'text/html' } });
    expect(result.status).to.equal(200);
    expect(dashboard).to.have.property('recordType');
    return dashboard;
  }
  for (const showAdd of [true, false]) for (const showImport of [true, false]) {
    it('preserves independent party actions Add=' + showAdd + ', Import=' + showImport, async () => {
      config.resolves({ ...adminDashboard.party, showAdd, showImport });
      const locals = await render('/admin/parties');
      expect(locals).to.include({ recordType: 'party', packageType: 'party', adminDashboard: true, showAdminSideBar: true });
      expect(locals.adminDashboardOptions).to.include({ showAdd, showImport });
    });
  }
  for (const type of ['party', 'activity', 'funding', 'customLookup', 'rdmp']) {
    for (const admin of [true, false]) {
      it('selects ' + type + ' presentation for admin=' + admin, async () => {
        const options = type === 'customLookup' ? { adminDashboard: true } : Reflect.get(adminDashboard, type);
        config.resolves(options);
        if (!admin) f.authenticate.resolves(f.actor);
        const locals = await render('/dashboard/' + type);
        expect(locals.recordType).to.equal(type);
        if (admin && type !== 'rdmp') {
          expect(locals).to.include({ adminDashboard: true, showAdminSideBar: true, packageType: type });
          expect(locals.adminDashboardOptions).to.deep.equal(options);
        } else expect(locals.adminDashboard).to.equal(undefined);
      });
    }
  }
  it('honors disabled admin presentation through either party route', async () => {
    config.resolves({ ...adminDashboard.party, adminDashboard: false });
    const ordinary = await render('/dashboard/party');
    const parties = await render('/admin/parties');
    for (const key of ['recordType', 'dashboardType', 'packageType', 'adminDashboard', 'adminDashboardOptions', 'showAdminSideBar'])
      expect(parties[key]).to.deep.equal(ordinary[key]);
    expect(parties.adminDashboard).not.to.equal(true);
  });
  for (const [recordType, dashboardType, packageType, target] of [
    ...['activity', 'funding', 'customLookup'].map(type => [type, 'workspace', 'custom-package', '']),
    ['party', 'workspace', 'party', 'existing-locations'], ['party', 'standard', 'party', 'existing-locations'],
    ['party', 'standard', 'other-package', ''],
  ]) {
    it('keeps explicit parameters for ' + [recordType, dashboardType, packageType].join('/'), async () => {
      context.resolves({ recordTypeFilterBy: target });
      const query = new URLSearchParams({ dashboardType, packageType, titleLabel: 'Explicit title' });
      const locals = await render('/dashboard/' + recordType + '?' + query);
      expect(locals).to.include({ recordType, dashboardType, packageType, titleLabel: 'Explicit title' });
      expect(locals.adminDashboard).not.to.equal(true);
      expect(locals.adminDashboardOptions).to.equal(undefined);
    });
  }
  for (const saved of ['', 'party', 'existing-locations']) {
    it('uses saved context instead of the conflicting definition for filter=' + saved, async () => {
      context.resolves({ recordTypeFilterBy: saved });
      definition.resolves({ name: 'standard', formatRules: { recordTypeFilterBy: saved === 'existing-locations' ? '' : 'existing-locations' } });
      const locals = await render('/dashboard/party?dashboardType=standard');
      expect(locals.adminDashboard === true).to.equal(saved !== 'existing-locations');
      expect(locals.adminDashboardOptions).to.deep.equal(saved === 'existing-locations' ? undefined : adminDashboard.party);
      sinon.assert.calledOnceWithExactly(context, sinon.match({ id: f.brand.id, name: f.brand.name }), 'standard');
      sinon.assert.notCalled(definition);
    });
  }

  for (const identity of ['anonymous', 'roleless']) {
    for (const [editable, edit] of [[true, true], [true, false], [false, false]]) {
      for (const version of ['1.0', '2.0']) {
        it('separates HTTP admission from form delivery for ' + [identity, editable, edit, version].join('/'), async () => {
          const anonymous = identity === 'anonymous';
          f.authenticate.resolves(anonymous ? false : { ...f.actor, roles: [] });
          const result = await f.request(base + '/record/form/auto/oid-1?edit=' + edit + '&apiVersion=' + version
            + '&roles[]=Admin&hasEditAccess=true&runtimeContext[record][type]=spoofed');
          expect(result.status).to.equal(anonymous ? 401 : 403);
          expect(result.text).not.to.include(f.record.metadata.title);
          sinon.assert.notCalled(f.loadRecord);
          sinon.assert.notCalled(f.forms.getForm);
          sinon.assert.notCalled(f.forms.buildClientFormConfig);

          // Exercise the underlying presentation contract separately from the authenticated route.
          const user = anonymous ? undefined : Object.assign(new UserModel(), f.actor, { roles: [] });
          const brand = Object.assign(new BrandingModel(), f.brand);
          f.delivery.canEdit.resolves(editable);
          const deliver = () => deliverForm(f.delivery, {
            brand, user, oid: f.record.redboxOid, recordType: 'auto', edit, portal: 'portal', contextVariables: () => ({}),
          });
          const delivered = await deliver();
          expect(delivered.data).to.deep.equal(f.form.configuration);
          expect(f.forms.buildClientFormConfig.firstCall.args[1]).to.equal(edit ? 'edit' : 'view');
          sinon.assert.calledOnce(f.delivery.canEdit);
          expect(f.delivery.canView.callCount).to.equal(edit ? 0 : 1);
          const expected = { user: { roles: [] },
            record: { type: 'rdmp', hasEditAccess: editable, ...(edit ? {} : { metadata: {} }) } };
          expect(delivered.meta.recordType).to.equal('rdmp');
          expect(delivered.meta.runtimeContext).to.deep.equal(expected);
          delivered.meta.runtimeContext.user.roles.push('Injected');
          Object.assign(delivered.meta.runtimeContext.record, { hasEditAccess: !editable });
          expect((await deliver()).meta.runtimeContext).to.deep.equal(expected);
          expect(user?.roles ?? []).to.deep.equal([]);
        });
      }
    }
  }

  for (const names of [['Researcher'], ['Admin', 'Librarians']]) {
    for (const [editable, edit] of [[true, true], [true, false], [false, false]]) {
      for (const version of ['1.0', '2.0']) {
        it('reports stored access ' + [names, editable, edit, version].join('/'), async () => {
          const roles = names.map(name => ({ id: name, brandId: f.brand.id, name }));
          f.authenticate.resolves({ ...f.actor, roles });
          f.delivery.canEdit.resolves(editable);
          const url = base + '/record/form/spoofed/oid-1?edit=' + edit + '&apiVersion=' + version
            + '&roles[]=Admin&recordType=spoofed&hasEditAccess=' + !editable + '&runtimeContext[record][type]=spoofed';
          const result = await f.request(url);
          expect(result.status).to.equal(200);
          expect(f.forms.buildClientFormConfig.firstCall.args[1]).to.equal(edit ? 'edit' : 'view');
          sinon.assert.calledOnce(f.delivery.canEdit);
          expect(f.delivery.canView.callCount).to.equal(edit ? 0 : 1);
          if (version === '1.0') {
            expect(result.body).to.deep.equal(f.form.configuration);
            return;
          }
          const expected = { user: { roles: names },
            record: { type: 'rdmp', hasEditAccess: editable, ...(edit ? {} : { metadata: {} }) } };
          expect(result.body.meta.recordType).to.equal('rdmp');
          expect(result.body.meta.runtimeContext).to.deep.equal(expected);
          result.body.meta.runtimeContext.user.roles.push('Injected');
          result.body.meta.runtimeContext.record.hasEditAccess = !editable;
          expect((await f.request(url)).body.meta.runtimeContext).to.deep.equal(expected);
          expect(roles.map(role => role.name)).to.deep.equal(names);
        });
      }
    }
  }
});

describe('Deleted browser records', () => {
  it('refuses empty record and brand identifiers in the reader before either storage method', async () => {
    const storage = { getTombstone: sinon.stub(), getDeletedRecordMeta: sinon.stub() };
    const reader = new DeletedRecordReader(storage);
    const brand = Object.assign(new BrandingModel(), { id: 'brand-1' });
    expect(await reader.getDeletedRecordMeta('', brand)).to.equal(null);
    expect(await reader.getDeletedRecordMeta(' ', brand)).to.equal(null);
    expect(await reader.getDeletedRecordMeta('deleted-oid', new BrandingModel())).to.equal(null);
    sinon.assert.notCalled(storage.getTombstone);
    sinon.assert.notCalled(storage.getDeletedRecordMeta);
  });

  for (const version of ['1.0', '2.0']) {
    it('keeps deleted-specific detail for a dispatched blank identifier on ' + version, async () => {
      const f = await httpRecordReadsFixture();
      try {
        const result = await f.request('/default/portal/record/delete/%20?apiVersion=' + version);
        expect(result.status).to.equal(404);
        expect(version === '1.0' ? result.body.message : result.body.errors[0].detail).to.equal('Deleted record not found.');
        sinon.assert.calledOnce(f.authenticate);
        sinon.assert.notCalled(f.storage.getTombstone);
        sinon.assert.notCalled(f.storage.getDeletedRecordMeta);
        sinon.assert.notCalled(f.forms.getFormByName);
      } finally {
        await f.close();
        sinon.restore();
      }
    });
  }

  for (const absent of ['oid', 'brand', 'brand-id']) {
    it('rejects before deleted-record dispatch without ' + absent, async () => {
      const f = await httpRecordReadsFixture();
      try {
        if (absent !== 'oid') f.getBrand.resolves(absent === 'brand' ? undefined : {});
        const result = await f.request('/default/portal/record/delete' + (absent === 'oid' ? '' : '/deleted-oid'));
        expect(result.status).to.equal(404);
        // No route matches a missing oid. A missing brand fails in brandingAndPortal.
        if (absent === 'oid') {
          sinon.assert.notCalled(f.getBrand);
          expect(result.text).to.include('Cannot GET /default/portal/record/delete');
        } else {
          sinon.assert.calledOnceWithExactly(f.getBrand, { name: 'default' }, true);
          expect(result.text).to.equal('');
        }
        sinon.assert.notCalled(f.authenticate);
        for (const read of Object.values(f.storage)) sinon.assert.notCalled(read);
        sinon.assert.notCalled(f.forms.getFormByName);
        sinon.assert.notCalled(f.forms.buildClientFormConfig);
        expect(result.text).not.to.include('private-deleted-value');
        expect(result.text).not.to.include('deleted-oid');
        expect(result.text).not.to.include('metadata');
      } finally {
        await f.close();
        sinon.restore();
      }
    });
  }
  for (const version of ['1.0', '2.0']) for (const denied of [true, false]) {
    it('preserves the deleted record error on ' + version + ', denied=' + denied, async () => {
      const f = await httpRecordReadsFixture();
      try {
        const oid = 'deleted-oid';
        f.storage.getTombstone.resolves(denied ? {
          redboxOid: oid, revision: 3, deletedRecordMetadata: {
            redboxOid: oid, metaMetadata: { brandId: f.brand.id }, authorization: {}, metadata: { title: 'private-deleted-value' },
          },
        } : null);
        const result = await f.request('/default/portal/record/delete/' + oid + '?apiVersion=' + version);
        expect(result.status).to.equal(denied ? 403 : 404);
        expect(version === '1.0' ? result.body.message : result.body.errors[0].detail).to.equal(
          denied ? 'Access to this deleted record is denied.' : 'Deleted record not found.');
        expect(result.text).not.to.include('private-deleted-value');
        sinon.assert.notCalled(f.forms.getFormByName);
      } finally {
        await f.close();
        sinon.restore();
      }
    });
  }
});
