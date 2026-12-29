import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Services as FormServices } from '../../src/services/FormsService';
import { RelatedObjectDataInlineFormConfigVisitor } from '../../src/visitor/related-object-data-inline.visitor';
import { createSinonStubLogger } from '../logger.test';

import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountDynamicPageAssets } from '../../src/http/express/pageAssets';
import { userFromActor } from '../../src/http/express/actors';

describe('Compiled forms through Express', () => {
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let user: ReturnType<typeof userFromActor>;
  let forms: any, configuration: any, records: any, root: any;
  let resolve: sinon.SinonSpy;
  let render: sinon.SinonStub, view: sinon.SinonStub;

  beforeEach(async () => {
    render = sinon.stub().returns('compiled');
    view = sinon.stub().returns('template');
    f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => { Object.assign(req, { session: {} }); next(); });
      mountDynamicPageAssets(router, {
        ...input, policyConfiguration: { '*': true },
        artifacts: { view, render }, config: { reusableFormDefinitions: {} },
        get forms() { return forms; },
        loadRecord: (oid: string) => records.getMeta(oid),
        templates: { buildClientMapping: (inputs: any[]) => inputs.map(({ key }) => ({ key, value: 'compiled' })) },
      } as any);
    });
    const actor = { ...f.actor, roles: f.actor.roles.map(role => ({ ...role, name: 'Admin' })) };
    f.authenticate.resolves(actor);
    user = userFromActor(actor);
    f.getRulesFromPath.returns([{}]);
    const brand = f.brand;
    configuration = { name: 'legacy', componentDefinitions: [{ name: 'title',
      model: { class: 'SimpleInputModel' }, component: { class: 'SimpleInputComponent' } }] };
    root = { redboxOid: 'P', metaMetadata: { type: 'related-plan', brandId: brand.id }, metadata: {
      title: 'Plan', primaryActivity: 'A', activities: [{ oid: 'A' }, { oid: 'B' }],
    } };
    records = { getMeta: sinon.stub().resolves(root), hasViewAccess: sinon.stub().resolves(true),
      hasEditAccess: sinon.stub().resolves(true), resolveRelatedMetadata: sinon.stub().rejects(new Error('Must not resolve sources')) };

    root.authorization = { view: [f.actor.username] };
    forms = new FormServices.Forms({
      log: createSinonStubLogger(sinon), config: { appmode: {} }, records,
      defaultBrand: () => brand, translate: (key: string) => key,
      vocabulary: { defaultBrand: () => brand.name, getEntries: sinon.stub().throws() },
      recordTypes: { get: sinon.stub().returns(of({ relatedTo:
        require('../../../redbox-hook-dev/src/config/recordtype').recordtype['related-plan'].relatedTo })) },

    } as any);
    sinon.stub(forms, 'getForm').callsFake(async () => ({ configuration }));
    resolve = sinon.spy(RelatedObjectDataInlineFormConfigVisitor.prototype, 'resolve');

  });
  afterEach(async () => { sinon.restore(); await f.close(); });

  async function request(status: number) {
    const path = '/' + f.brand.name + '/' + f.input.portals[0] + '/dynamicAsset/formCompiledItems/' +
      root.metaMetadata.type + '/' + root.redboxOid;
    const response = await fetch(f.url + path, { redirect: 'manual' });
    const text = await response.text();
    assert.equal(response.status, status);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    if (status === 200) {
      assert.equal(text, 'compiled');
      sinon.assert.calledOnceWithExactly(view, 'dynamicScriptAsset', f.brand.name, f.input.portals[0]);
      sinon.assert.calledOnce(render);
      assert.equal(render.firstCall.args[0], 'template');
    }
  }

  it('redirects anonymous requests before reading a record', async () => {
    f.authenticate.resolves(false);
    await request(302);
    sinon.assert.notCalled(records.getMeta);
    sinon.assert.notCalled(view);
    sinon.assert.notCalled(render);
  });

  it('enforces path rules before reading a record', async () => {
    f.canRead.returns(false);
    await request(403);
    sinon.assert.calledOnce(f.canRead);
    sinon.assert.notCalled(records.getMeta);
    sinon.assert.notCalled(render);
  });
  it('rejects a caller denied access to the stored root before constructing templates', async () => {

    root.authorization.view = [];
    await request(403);
    sinon.assert.calledOnceWithExactly(records.getMeta, root.redboxOid);
    sinon.assert.notCalled(forms.getForm);
    sinon.assert.notCalled(view);
    sinon.assert.notCalled(render);
  });
  it('keeps legacy compiled output identical with the trusted endpoint context', async () => {
    const before = await forms.extractRawTemplates(configuration, 'view', ['Admin'], root.metadata, {});

    await request(200);
    assert.deepEqual(render.firstCall.args[1], { entries: before.map((entry: any) => ({
      key: entry.key.join('__'), value: 'compiled' })) });
    sinon.assert.notCalled(resolve);
    sinon.assert.notCalled(records.resolveRelatedMetadata);
  });
  it('emits hydrated view target templates using the trusted caller context', async () => {
    configuration = require('../../../redbox-hook-dev/src/form-config/related-plan-1.0-draft').default;
    const current = { status: 'resolved', records: [{ redboxOid: 'A', metadata: {
      title: 'Current activity', startDate: '2026-01-01', endDate: '2028-12-31',
    } }], issues: [] };
    records.resolveRelatedMetadata.resolves({ primaryActivity: current, activities: current });

    await request(200);
    sinon.assert.calledOnce(records.resolveRelatedMetadata);
    const brand = forms.getForm.firstCall.args[0];
    assert.equal(brand.id, f.brand.id);
    const req = { user };
    assert.deepEqual(records.resolveRelatedMetadata.firstCall.args[1], { brand, user: req.user, audience: 'browser' });
    const entries = render.firstCall.args[1].entries;
    const client = await forms.buildClientFormConfig(configuration, 'view', ['Admin'], root.metadata, {},
      undefined, undefined, { brand, user: req.user, record: root });
    for (const name of ['activityTitle', 'activityDates', 'activitySummaries']) {
      const index = client.componentDefinitions.findIndex((field: any) => field.name === name);
      assert.equal(client.componentDefinitions[index].component.class, 'ContentComponent');
      assert.ok(entries.some((entry: any) => entry.key === `componentDefinitions__${index}__component__config__template`), name);
    }
    sinon.assert.calledOnce(records.getMeta);
  });
});
