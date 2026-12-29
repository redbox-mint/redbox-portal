import { FormRowSave, formRowSigner, loadedFormRowProofs } from '../../src/utilities/FormSaveMetadata';
import { GenerationError } from '../../src/model/generation';
import { routeFormContractName, isRouteFormFingerprint } from '../../src/RecordRouteForm';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { httpRecordPagesFixture } from '../helpers/httpRecordPagesFixture';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});
describe('Owned record browser form delivery', function () {
  let f: Awaited<ReturnType<typeof httpRecordPagesFixture>>;
  const base = '/default/portal';
  beforeEach(async () => {
    f = await httpRecordPagesFixture();
  });
  afterEach(async () => {
    await f?.close();
    sinon.restore();
  });
  for (const version of ['1.0', '2.0'])
    for (const edit of ['true', 'false']) {
      const query = `?apiVersion=${version}&edit=${edit}`;
      it(`returns missing form record404 (${version},edit=${edit})`, async function () {
        f.loadRecord.resolves(undefined);
        const response = await f.request(base + '/record/form/auto/deleted-oid' + query);
        expect(response.status).to.equal(404);
        expect(version === '1.0' ? response.body.message : response.body.errors[0].code).to.equal('missing-record');
        expect(f.delivery.canView.called).to.equal(false);
        expect(f.delivery.canEdit.called).to.equal(false);
      });
      it(`rechecks disappearing records after ${edit === 'true' ? 'edit' : 'view'} page (${version})`, async function () {
        f.loadRecord.onSecondCall().resolves(undefined);
        const page = await f.request(base + '/record/' + (edit === 'true' ? 'edit' : 'view') + '/oid-1', {
          headers: { Accept: 'text/html' },
        });
        expect(page.status).to.equal(200);
        const response = await f.request(base + '/record/form/auto/oid-1' + query);
        expect(response.status).to.equal(404);
        expect(version === '1.0' ? response.body.message : response.body.errors[0].code).to.equal('missing-record');
        expect(f.loadRecord.calledTwice).to.equal(true);
        expect(f.forms.getForm.called).to.equal(false);
        expect(f.delivery.canEdit.called).to.equal(false);
        expect(f.delivery.canView.called).to.equal(false);
      });
      for (const lookup of ['record', 'form'])
        it(`keeps ${lookup} code500 as an operational failure (${version},edit=${edit})`, async function () {
          const failure = { error: { code: 500 }, message: 'Storage unavailable PRIVATE' };
          if (lookup === 'record') f.loadRecord.rejects(failure);
          else f.forms.getForm.rejects(failure);
          const response = await f.request(base + '/record/form/auto/oid-1' + query);
          expect(response.status).to.equal(500);
          expect(response.text).not.to.include('missing-record');
          expect(response.text).not.to.include('PRIVATE');
          expect(f.forms.discoverValidationOperations.called).to.equal(false);
        });
      it(`retains existing form permission error (${version},edit=${edit})`, async function () {
        const permission = edit === 'true' ? f.delivery.canEdit : f.delivery.canView;
        permission.resolves(false);
        const response = await f.request(base + '/record/form/auto/oid-1' + query);
        expect(response.status).to.equal(version === '1.0' ? 500 : 403);
        expect(version === '1.0' ? response.body.message : response.body.errors[0].code).to.equal(
          'view-error-no-permissions'
        );
        expect(permission.calledOnce).to.equal(true);
        expect(f.forms.getForm.called).to.equal(false);
      });
    }
  it('returns a stable W04 fingerprint for a create based on its starting workflow', async function () {
    const response = await f.request(base + '/record/form/rdmp?edit=true&apiVersion=2.0');
    expect(response.status).to.equal(200);
    expect(response.body.meta).to.include({ formFingerprint: 'form-fingerprint-1', recordType: 'rdmp', oid: null });
    const args = f.delivery.fingerprint.firstCall.args;
    expect(args[0]).to.deep.equal({
      metaMetadata: { brandId: 'brand-1', type: 'rdmp', form: 'saved-form' },
      workflow: { stage: 'draft' },
    });
    expect(args[1]).to.deep.equal({ name: 'rdmp' });
    expect(args[2]).to.equal(f.form);
  });
  it('fingerprints the authoritative delivered form independently of target intent', async function () {
    f.delivery.fingerprint.resolves('form-fingerprint-2');
    const response = await f.request(
      base + '/record/form/rdmp/oid-1?edit=true&targetStep=published&formName=saved-form&apiVersion=2.0'
    );
    expect(response.status).to.equal(200);
    const args = f.delivery.fingerprint.firstCall.args;
    expect(args[0]).to.equal(f.record);
    expect(args[1]).to.deep.equal({ name: 'rdmp' });
    expect(args[2]).to.equal(f.form);
    expect(response.body.meta).to.include({
      formFingerprint: 'form-fingerprint-2',
      revision: 3,
      entityTag: formatRecordEntityTag('oid-1', 3),
    });
    expect(response.headers.get('ETag')).to.equal(formatRecordEntityTag('oid-1', 3));
    expect(f.forms.discoverValidationOperations.firstCall.args[0].targetStep).to.equal('published');
  });
  it('rejects caller-selected form drift before form loading or fingerprinting', async function () {
    const response = await f.request(
      base + '/record/form/rdmp/oid-1?edit=true&formName=client-selected&apiVersion=2.0'
    );
    expect(response.status).to.equal(409);
    expect(response.body).to.deep.equal({ errors: [{ code: 'form-definition-changed' }], meta: {} });
    expect(f.forms.getForm.called).to.equal(false);
    expect(f.delivery.fingerprint.called).to.equal(false);
  });
  it('rejects missing form configuration before operation discovery', async function () {
    f.forms.getFormByStartingWorkflowStep.returns(of({ name: 'saved-form', configuration: null }));
    const response = await f.request(base + '/record/form/rdmp?edit=true&formName=saved-form');
    expect(response.status).to.equal(500);
    expect(response.body.message).to.equal(
      'Form configuration not found for form saved-form, record type rdmp, oid null'
    );
    expect(f.forms.buildClientFormConfig.called).to.equal(false);
    expect(f.forms.discoverValidationOperations.called).to.equal(false);
  });

  it('uses the stored type, scoped roles, portal and requested row projection', async () => {
    const response = await f.request(base + '/record/form/auto/oid-1?edit=true&rowEdits=true&apiVersion=2.0');
    expect(response.status).to.equal(200);
    const meta = response.body.meta;
    expect(meta.recordType).to.equal('rdmp');
    expect(meta.generationEnabled).to.equal(false);
    expect(meta.runtimeContext.record).to.deep.equal({ type: 'rdmp', hasEditAccess: true });
    expect(meta.runtimeContext.user.roles).to.deep.equal(f.forms.buildClientFormConfig.firstCall.args[2]);
    expect(f.forms.buildClientFormConfig.firstCall.args[7].portal).to.equal('portal');
    expect(meta.editableRowPaths).to.deep.equal([]);
    expect(meta.rowProofs).to.deep.equal({});
    const view = await f.request(base + '/record/form/auto/oid-1?apiVersion=2.0');
    expect(view.body.meta.runtimeContext.record).to.have.property('metadata');
    expect(view.body.meta).not.to.have.property('rowProofs');
  });

  it('offers empty-action history only for eligible records under the same actor', async () => {
    const resolveActions = sinon.stub().resolves([]);
    const resolveTargetSession = sinon.stub();
    const resolveCreateLaunches = sinon.stub();
    f.generation.service = { resolveActions, resolveTargetSession, resolveCreateLaunches };
    const url = base + '/record/form/auto/oid-1?apiVersion=2.0';
    const ordinary = await f.request(url + '&edit=false');
    expect(ordinary.status).to.equal(200);
    expect(ordinary.body.meta.generationEnabled).to.equal(true);
    expect(ordinary.body.meta.runtimeActions).to.deep.equal([]);
    const restored = { ...f.record, lifecycleOperationId: 'restore-operation' };
    f.loadRecord.resolves(restored);
    const view = await f.request(url + '&edit=false');
    expect(view.status).to.equal(200);
    expect(view.body.meta.generationEnabled).to.equal(false);
    expect(view.body.meta).not.to.have.property('runtimeActions');
    const edit = await f.request(url + '&edit=true');
    expect(edit.status).to.equal(200);
    expect(edit.body.meta.generationEnabled).to.equal(false);
    expect(edit.body.meta).not.to.have.property('runtimeActions');
    const explicit = await f.request(url + '&edit=true&generationRunId=selected');
    expect(explicit.status).to.equal(403);
    expect(explicit.body.errors[0].code).to.equal('GENERATION_TARGET_FORBIDDEN');
    expect(restored.lifecycleOperationId).to.equal('restore-operation');
    sinon.assert.callCount(f.loadRecord, 4);
    sinon.assert.calledOnce(resolveActions);
    sinon.assert.notCalled(resolveTargetSession);
    sinon.assert.notCalled(resolveCreateLaunches);
  });

  it('withholds optional generation for lifecycle and deletion markers', async () => {
    const resolveActions = sinon.stub().resolves([]);
    f.generation.service = { resolveActions, resolveTargetSession: sinon.stub(), resolveCreateLaunches: sinon.stub() };
    const check = async (markers: Record<string, unknown>) => {
      f.loadRecord.resolves({ ...f.record, ...markers });
      const response = await f.request(base + '/record/form/auto/oid-1?apiVersion=2.0&edit=false');
      expect(response.status).to.equal(200);
      expect(response.body.meta.generationEnabled).to.equal(false);
      expect(response.body.meta).not.to.have.property('runtimeActions');
    };
    await check({ lifecycleState: 'restore-pending' });
    await check({ deletedRecordMetadata: {} });
    await check({ deleted: true });
    await check({ metaMetadata: { ...f.record.metaMetadata, deleted: true } });
    await check({ metaMetadata: { ...f.record.metaMetadata, isDeleted: true } });
    sinon.assert.notCalled(resolveActions);
  });

  it('resolves generation actions, sessions and launches and propagates explicit run failure', async () => {
    const resolveActions = sinon.stub().resolves([]);
    const resolveTargetSession = sinon.stub().resolves({ active: true });
    const resolveCreateLaunches = sinon.stub().resolves([]);
    f.generation.service = { resolveActions, resolveTargetSession, resolveCreateLaunches };
    const existing = await f.request(base + '/record/form/auto/oid-1?apiVersion=2.0');
    expect(existing.body.meta.runtimeActions).to.deep.equal([]);
    expect(resolveActions.firstCall.args[0].mode).to.equal('view');
    const create = base + '/record/form/rdmp?edit=true&apiVersion=2.0';
    const selected = await f.request(create + '&generationRunId=selected');
    expect(selected.body.meta.generationEnabled).to.equal(true);
    expect(selected.body.meta.generationSession.active).to.equal(true);
    expect(selected.body.meta.generationLaunches).to.deep.equal([]);
    resolveTargetSession.rejects(new Error('unavailable'));
    expect((await f.request(create + '&generationRunId=selected')).status).to.equal(500);
    resolveCreateLaunches.rejects(new Error('unavailable'));
    expect((await f.request(create)).body.meta.generationEnabled).to.equal(false);
  });

  it('rechecks stored alternate grants and binds the contract and fingerprint to the record', async () => {
    const alternate = { ...f.form, name: 'default-1.0-draft' };
    f.forms.getFormByName.returns(of(alternate));
    f.forms.getForm.resolves(alternate);
    const page = base + '/record/finalise/rdmp/edit/oid-1';
    const form = base + '/record/form/auto/oid-1?edit=true&formName=default-1.0-draft&apiVersion=2.0';
    expect((await f.request(form)).status).to.equal(409);
    expect((await f.request(page)).status).to.equal(200);
    const result = await f.request(form);
    expect(result.status).to.equal(200);
    expect(isRouteFormFingerprint(result.body.meta.formFingerprint)).to.equal(true);
    const grants = await new Promise<unknown[]>((resolve, reject) => {
      f.store.all((error, sessions) => error ? reject(error) : resolve(Object.values(sessions ?? {})));
    });
    expect(grants.some(entry =>
      (entry as { recordRouteForm?: { fingerprint?: string } }).recordRouteForm?.fingerprint === result.body.meta.formFingerprint
    )).to.equal(true);
    expect(f.delivery.fingerprint.firstCall.args[0].metaMetadata.form).to.equal(alternate.name);
    const contract = f.forms.discoverValidationOperations.firstCall.args[0].routeFormContract;
    expect(routeFormContractName(contract, f.record)).to.equal(alternate.name);
    expect((await f.request(form + '&targetStep=unreachable')).status).to.equal(409);
    f.canTransition.returns(false);
    expect((await f.request(form)).status).to.equal(409);
    expect((await f.request(page)).status).to.equal(409);
    f.canTransition.returns(true);
    f.record.workflow.stage = 'other';
    expect((await f.request(form)).status).to.equal(409);
    expect(f.forms.getForm.calledOnce).to.equal(true);
  });

  it('only offers Figshare administration for permitted browser edits with view access', async () => {
    const url = base + '/record/form/auto/oid-1?edit=true&apiVersion=2.0';
    f.administration.enabled = true;
    expect((await f.request(url)).body.meta).not.to.have.property('figshareAdministration');
    f.administration.browser = true;
    expect((await f.request(url)).body.meta.figshareAdministration).to.equal(true);
    f.delivery.canView.resolves(false);
    expect((await f.request(url)).body.meta).not.to.have.property('figshareAdministration');
    f.delivery.canView.resolves(true);
    f.delivery.recordTypes.get.returns(of({ name: 'rdmp', integrationStatus: { action: 'custom' } }));
    expect((await f.request(url)).body.meta).not.to.have.property('figshareAdministration');
    f.delivery.recordTypes.get.returns(of({ name: 'rdmp', integrationStatus: { roles: ['restricted'] } }));
    f.getRole.returns({ id: 'outside' });
    expect((await f.request(url)).body.meta).not.to.have.property('figshareAdministration');
  });

  it('signs projected editable rows and excludes fields outside the form', async () => {
    const rows = ['first', 'second'];
    Object.assign(f.record.metadata, { rows, privateRows: ['not-in-form'] });
    f.forms.buildClientFormConfig.resolves({
      ...f.form.configuration,
      name: f.form.name,
      componentDefinitions: [{
        name: 'rows',
        model: { class: 'RepeatableModel', config: {} },
        component: {
          class: 'RepeatableComponent',
          config: {
            elementTemplate: {
              name: '',
              model: { class: 'SimpleInputModel', config: {} },
              component: { class: 'SimpleInputComponent' },
            },
          },
        },
      }],
    });
    const url = base + '/record/form/auto/oid-1?edit=true&apiVersion=2.0';
    const response = await f.request(url + '&rowEdits=true');
    expect(response.status).to.equal(200);
    const path = JSON.stringify(['rows']);
    const meta = response.body.meta;
    expect(meta.editableRowPaths).to.deep.equal([path]);
    expect(Object.keys(meta.rowProofs)).to.deep.equal([path]);
    expect(meta.rowProofs[path].length).to.equal(2);
    expect(response.text.includes('not-in-form')).to.equal(false);
    const sign = formRowSigner({ session: f.rowSession() }, f.record.redboxOid);
    const edits = new FormRowSave({ [path]: [{ source: 1, proof: meta.rowProofs[path][1] }] }, sign);
    expect(edits.getEdits(['rows'], rows, ['second'])).to.deep.equal([{ source: 1, retain: false }]);
    expect(() => edits.getEdits(['rows'], ['first', 'changed'], ['second'])).to.throw();
    const plain = await f.request(url);
    expect(plain.status).to.equal(200);
    expect(plain.body.meta).not.to.have.property('editableRowPaths');
    expect(plain.body.meta).not.to.have.property('rowProofs');
  });

  it('signs rows without an ambient Lodash binding', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, '_');
    let matched = false;
    try {
      if (!Reflect.deleteProperty(globalThis, '_')) throw new Error('Cannot isolate row utility');
      const sign = formRowSigner({ session: {} }, f.record.redboxOid);
      const schema = { properties: { rows: { elements: {} } } };
      const proofs = loadedFormRowProofs({ rows: [{ field: 1 }] }, schema, sign);
      matched = proofs[JSON.stringify(['rows'])][0] === sign(['rows'], 0, { field: 1 });
    } finally {
      if (original) Object.defineProperty(globalThis, '_', original);
      else Reflect.deleteProperty(globalThis, '_');
    }
    expect(matched).to.equal(true);
  });

  for (const version of ['1.0', '2.0']) {
    const page = base + '/record/finalise/rdmp/edit/oid-1?apiVersion=' + version;
    const form = base + '/record/form/auto/oid-1?edit=true&formName=default-1.0-draft&apiVersion=' + version;
    const prepareAlternate = () => {
      const alternate = { ...f.form, name: 'default-1.0-draft' };
      f.forms.getFormByName.returns(of(alternate));
      f.forms.getForm.resolves(alternate);
    };
    it('formats an invalid finalise grant for API ' + version, async () => {
      const response = await f.request(page);
      expect(response.status).to.equal(409);
      const code = 'form-definition-changed';
      expect(response.body).to.deep.equal(version === '1.0'
        ? { message: code, details: '' }
        : { errors: [{ code, title: 'translated:' + code }], meta: {} });
      expect(f.forms.getForm.called).to.equal(false);
    });
    for (const operation of ['read', 'fingerprint', 'page']) {
      it('returns a safe grant ' + operation + ' failure for API ' + version, async () => {
        prepareAlternate();
        const launch = sinon.stub().resolves([]);
        f.generation.service = {
          resolveActions: sinon.stub().resolves([]),
          resolveCreateLaunches: launch,
          resolveTargetSession: sinon.stub(),
        };
        if (operation === 'fingerprint') expect((await f.request(page)).status).to.equal(200);
        const failure = new Error('private grant failure');
        if (operation === 'read') sinon.stub(f.store, 'get').callsArgWith(1, failure);
        else sinon.stub(f.store, 'set').callsArgWith(2, failure);
        const response = await f.request(operation === 'page' ? page : form);
        expect(response.status).to.equal(500);
        expect(response.text.includes(failure.message)).to.equal(false);
        const message = 'Error getting form definition';
        expect(response.body).to.deep.equal(version === '1.0'
          ? { message, details: '' }
          : { errors: [{ title: 'translated:' + message }], meta: {} });
        expect(launch.called).to.equal(false);
        expect(f.delivery.fingerprint.called).to.equal(operation === 'fingerprint');
      });
    }
    it('returns the typed missing generation run for API ' + version, async () => {
      const code = 'GENERATION_ACTION_NOT_AVAILABLE';
      const failure = new GenerationError(code, 'private generation failure');
      const launch = sinon.stub().resolves([]);
      f.generation.service = {
        resolveActions: sinon.stub(),
        resolveTargetSession: sinon.stub().rejects(failure),
        resolveCreateLaunches: launch,
      };
      const response = await f.request(base + '/record/form/rdmp?edit=true&generationRunId=missing&apiVersion=' + version);
      expect(response.status).to.equal(404);
      expect(response.text.includes(failure.message)).to.equal(false);
      expect(response.body).to.deep.equal(version === '1.0'
        ? { message: code, details: '' }
        : { errors: [{ code, detail: 'translated:generation-error-generation-action-not-available' }], meta: {} });
      expect(launch.called).to.equal(false);
    });
  }
});
