import { formRowSigner } from '../../src/utilities/FormSaveMetadata';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { httpRecordMutationsFixture } from '../helpers/httpRecordMutationsFixture';
import { RecordSaveResponse, isRecordSaveContext } from '../../src/RecordSaveResponse';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
import { FormProjection } from '../../src/forms/FormProjection';
import { dataRecordProjectionForm, dataRecordProjectedMetadata } from '../fixtures/metadata-projection.fixtures';
let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});
describe('Owned browser record mutations', function () {
  let f: Awaited<ReturnType<typeof httpRecordMutationsFixture>>;
  const base = '/default/portal',
    headers = { 'X-ReDBox-Api-Version': '2.0' };
  const request = (body: unknown = {}, extra: Record<string, string> = {}, query = '') =>
    f.request(base + '/recordmeta/record-1' + query, { method: 'PUT', headers: { ...headers, ...extra }, body });
  const tags = {
    'If-Match': formatRecordEntityTag('record-1', 3),
    'X-ReDBox-Form-Fingerprint': 'current-form-fingerprint',
  };
  function failure(kind: 'conflict' | 'validation' = 'conflict', code = 'record-revision-stale') {
    const result = new RecordSaveResponse('00000000-0000-4000-8000-000000000013');
    result.outcome = 'not-saved';
    result.problems = [{ kind, phase: 'pre-save', issues: [{ code, message: '@' + code }] }];
    return result;
  }
  beforeEach(async () => {
    f = await httpRecordMutationsFixture();
    f.forms.getFormByName.returns(of({ configuration: dataRecordProjectionForm }));
    f.forms.buildClientFormConfig.resolves(dataRecordProjectionForm);
  });
  afterEach(async () => {
    await f?.close();
    sinon.restore();
  });
  it('rejects stale workflow form identity before dispatching an update', async () => {
    const response = await request({ title: 'Discarded' }, {}, '?formSave=true&formName=previous-form');
    expect(response.status).to.equal(409);
    expect(response.body.errors[0].code).to.equal('form-definition-changed');
    sinon.assert.notCalled(f.records.updateMeta);
  });

  it('rejects an invalid row-edit envelope before dispatching an update', async () => {
    const response = await request({ metadata: { title: 'Discarded' }, rowEdits: [] }, {}, '?formSave=true&rowEdits=true');
    expect(response.status).to.equal(400);
    sinon.assert.notCalled(f.records.updateMeta);
  });

  it('preserves omitted and disabled metadata and returns no raw stored fields after form save', async () => {
    const input = (name: string, disabled: boolean) => ({
      name, component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel', config: { disabled } },
    });
    const form = { name: 'dataset-form', type: 'dataset', componentDefinitions: [input('title', false), input('locked', true)] };
    f.forms.getFormByName.returns(of({ configuration: form }));
    f.forms.buildClientFormConfig.resolves(form);
    f.record.metadata = { title: 'Old', locked: 'server', omitted: 'PRIVATE' } as any;
    const response = await request({ title: 'Edited', locked: 'forged' }, {}, '?formSave=true');
    expect(response.status).to.equal(200);
    sinon.assert.calledOnce(f.records.updateMeta);
    expect(f.records.updateMeta.firstCall.args[7].metadata).to.deep.equal({
      title: 'Edited', locked: 'server', omitted: 'PRIVATE',
    });
    expect(response.body.data.redboxOid).to.equal('record-1');
    expect(response.body.data).not.to.have.property('metadata');
    expect(response.text).not.to.include('PRIVATE');
  });

  describe('session-bound browser submissions', () => {
    const field = (name: string) => ({
      name, model: { class: 'SimpleInputModel', config: {} }, component: { class: 'SimpleInputComponent' },
    });
    const editForm = {
      name: 'dataset-form', type: 'dataset',
      componentDefinitions: [field('title'), {
        name: 'rows', model: { class: 'RepeatableModel', config: {} },
        component: { class: 'RepeatableComponent', config: { elementTemplate: field('') } },
      }],
    };
    const path = JSON.stringify(['rows']);
    const fingerprint = 'sha256:' + 'a'.repeat(64);
    const routeTags = { ...tags, 'X-ReDBox-Form-Fingerprint': 'route:' + fingerprint };
    const grant = {
      oid: 'record-1', brandId: 'brand-1', username: 'alice', recordType: 'dataset',
      storedForm: 'dataset-form', stage: 'draft', formName: 'alternate', fingerprint: 'route:' + fingerprint,
    };
    const sign = () => formRowSigner(f.browser, 'record-1');
    const rowBody = (proof: string) => ({
      metadata: { rows: ['edited'] }, rowEdits: { [path]: [{ source: 0, proof }] },
    });
    const rowQuery = '?formSave=true&rowEdits=true';
    beforeEach(() => {
      Object.assign(f.record, { workflow: { stage: 'draft' } });
      Object.assign(f.record.metadata, { rows: ['first'], omitted: 'PRIVATE' });
      f.forms.getFormByName.callsFake((name: string) => of({
        name, branding: 'brand-1', configuration: { ...editForm, name },
      }));
      f.forms.buildClientFormConfig.resolves(editForm);
    });

    it('uses a detached trusted edit schema, ignores merge and strips transport fields', async () => {
      const original = structuredClone(f.record);
      f.settings.returnMetadataOnSave = false;
      f.contextVariables.evaluateContextVariables.returns({ language: 'en' });
      const response = await request({ _csrf: 'token', title: 'After', formName: 'forged', routeForm: grant },
        {}, '?formSave=true&merge=true&formName=dataset-form');
      expect(response.status).to.equal(200);
      const args = f.forms.buildClientFormConfig.firstCall.args;
      expect(args.slice(1, 4)).to.deep.equal(['edit', ['Admin'], original.metadata]);
      expect(args[3]).not.to.equal(f.record.metadata);
      expect(args[5]).to.equal('default');
      expect(args[6]).to.deep.equal({ language: 'en' });
      expect(args[7].record).to.equal(f.record);
      expect(args[7].user.username).to.equal('alice');
      expect(args[7].brand.id).to.equal('brand-1');
      expect(args[7].portal).to.equal('portal');
      expect(args.slice(8)).to.deep.equal([false, true, { hydrateVocabulary: false }]);
      const [, , stored, , pre, post, , submitted, context] = f.records.updateMeta.firstCall.args;
      expect(stored).to.equal(f.record);
      expect([pre, post]).to.deep.equal([true, true]);
      expect(submitted).to.deep.equal({ metadata: { ...original.metadata, title: 'After' }, mode: 'replace' });
      submitted.metadata.rows.push('mutation');
      expect(f.record).to.deep.equal(original);
      expect(context.routeForm).to.equal(undefined);
      expect(response.text).not.to.include('PRIVATE');
    });

    for (const scenario of ['forged', 'stale', 'other session', 'reused', 'outside']) {
      it('rejects ' + scenario + ' proof before writing', async () => {
        const proof = sign()(['rows'], 0, 'first');
        const body = rowBody(scenario === 'forged' ? 'wrong' : proof);
        if (scenario === 'stale') Object.assign(f.record.metadata, { rows: ['changed'] });
        if (scenario === 'other session') f.browser.session.formRowProofKey = 'different';
        if (scenario === 'outside') body.rowEdits[path][0].source = 8;
        if (scenario === 'reused') {
          body.metadata.rows.push('again');
          body.rowEdits[path].push({ source: 0, proof });
        }
        expect((await request(body, {}, rowQuery)).status).to.equal(400);
        sinon.assert.notCalled(f.records.updateMeta);
      });
    }

    for (const changed of [false, true]) for (const version of ['1.0', '2.0']) {
      it('confirms only persisted list positions on API ' + version + ' hook=' + changed, async () => {
        const body = rowBody(sign()(['rows'], 0, 'first'));
        const saved = { ...f.record, metadata: { rows: [changed ? 'hook' : 'edited'], omitted: 'PRIVATE' } };
        f.records.getMeta.onSecondCall().resolves(saved);
        f.settings.returnMetadataOnSave = false;
        const response = await request(body, { 'X-ReDBox-Api-Version': version }, rowQuery);
        expect(response.status).to.equal(200);
        expect(f.records.updateMeta.firstCall.args[7].metadata.rows).to.deep.equal(['edited']);
        const meta = version === '1.0' ? response.body : response.body.meta;
        expect(meta.confirmedListPaths).to.deep.equal(changed ? [] : [path]);
        expect(meta.savedRowProofs).to.deep.equal(changed ? {} : { [path]: [sign()(['rows'], 0, 'edited')] });
        expect(response.text).not.to.include('PRIVATE');
        expect(response.text).not.to.include('fixture-key');
      });
    }

    it('reloads the edit form after a workflow change without returning the stored record', async () => {
      const step = { name: 'review' };
      f.workflows.get.returns(of(step));
      f.records.getMeta.onSecondCall().resolves({
        ...f.record, workflow: { stage: 'review' }, metaMetadata: { ...f.record.metaMetadata, form: 'review-form' },
      });
      const response = await request({ title: 'Ready' }, {}, '?formSave=true&targetStep=review');
      expect(response.status).to.equal(200);
      expect(f.records.updateMeta.firstCall.args[6]).to.equal(step);
      expect(response.body.meta.reloadEditForm).to.equal(true);
      expect(response.body.data).to.deep.equal({
        redboxOid: 'record-1', metaMetadata: { form: 'review-form' }, workflow: { stage: 'review' },
      });
      expect(response.text).not.to.include('PRIVATE');
      sinon.assert.calledOnce(f.forms.buildClientFormConfig);
    });

    it('withholds post-save data and proofs when current view is revoked', async () => {
      f.records.hasViewAccess.returns(false);
      const response = await request(rowBody(sign()(['rows'], 0, 'first')), {}, rowQuery);
      expect(response.status).to.equal(200);
      expect(response.body.data).to.deep.equal({ redboxOid: 'record-1' });
      expect(response.body.meta.metadata).to.equal(null);
      expect(response.body.meta).not.to.have.property('savedRowProofs');
      expect(response.text).not.to.include('PRIVATE');
    });

    const alternate = (step: boolean, name = 'alternate') => step
      ? f.request(base + '/record/workflow/step/review/record-1?formName=' + name,
          { method: 'POST', headers: { ...headers, ...routeTags }, body: { title: 'After' } })
      : request({ title: 'After' }, routeTags, '?formSave=true&formName=' + name);
    for (const step of [false, true]) {
      it('forwards the grant and delivered fingerprint to the pipeline, step=' + step, async () => {
        await f.storeGrant(grant);
        await f.storeGrant({ ...grant, fingerprint: undefined });
        f.workflows.get.returns(of({ name: 'review' }));
        const response = await alternate(step);
        expect(response.status).to.equal(200);
        sinon.assert.calledOnce(f.records.updateMeta);
        const context = f.records.updateMeta.firstCall.args[8];
        expect(isRecordSaveContext(context)).to.equal(true);
        expect(context.routeForm).to.deep.equal(grant);
        expect(context.concurrency.expectedRevision).to.equal(3);
        expect(context.concurrency.formFingerprint).to.equal(grant.fingerprint);
        expect(f.record.metaMetadata.form).to.equal('dataset-form');
        expect(response.text).not.to.include('routeForm');
        expect(response.text).not.to.include('PRIVATE');
      });
      for (const reason of ['missing', 'actor', 'brand', 'stage', 'type', 'session', 'tampered', 'revoked',
        'unreachable', 'fingerprint', 'configuration', 'permission', 'store']) {
        it('refuses alternate form for ' + reason + ', step=' + step, async () => {
          if (reason !== 'missing') await f.storeGrant({
            ...grant,
            ...(reason === 'actor' ? { username: 'bob' } : {}),
            ...(reason === 'brand' ? { brandId: 'foreign' } : {}),
            ...(reason === 'stage' ? { stage: 'other' } : {}),
            ...(reason === 'type' ? { recordType: 'other' } : {}),
          });
          if (reason === 'session') f.browser.sessionID = 'another';
          if (reason === 'revoked') f.canTransition.returns(false);
          if (reason === 'unreachable') f.steps.returns(of([
            { name: 'draft', config: { workflow: { next: [] } } }, { name: 'review', config: { form: 'alternate' } },
          ]));
          if (reason === 'fingerprint') {
            const get = f.browser.sessionStore.get.bind(f.browser.sessionStore);
            sinon.stub(f.browser.sessionStore, 'get').callsFake((id, callback) => get(id, (error, entry) => {
              if (entry) Object.assign(entry, { recordRouteForm: { ...grant, fingerprint: 'route:wrong' } });
              callback(error, entry);
            }));
          }
          if (reason === 'configuration') f.forms.getForm.resolves({
            name: 'alternate', configuration: { ...editForm, type: 'another' },
          });
          if (reason === 'permission') f.records.hasEditAccess.returns(false);
          if (reason === 'store') sinon.stub(f.browser.sessionStore, 'get').callsFake((_id, callback) =>
            callback(new Error('PRIVATE')));
          const response = await alternate(step, reason === 'tampered' ? 'forged' : 'alternate');
          expect(response.status).to.equal(reason === 'permission' ? 403 : reason === 'store' ? 500 : 409);
          expect(response.text).not.to.include('PRIVATE');
          expect(JSON.stringify(f.log.error.args)).not.to.include('PRIVATE');
          sinon.assert.notCalled(f.records.updateMeta);
          if (reason === 'permission') sinon.assert.notCalled(f.forms.getForm);
        });
      }
    }

    it('does not expose provider fields or grants on a persisted form save', async () => {
      const saved = new RecordSaveResponse('00000000-0000-4000-8000-000000000017');
      saved.oid = f.record.redboxOid;
      saved.success = true;
      saved.outcome = 'saved-with-warnings';
      saved.metadata = { title: 'PRIVATE' };
      saved.data = { internal: 'PRIVATE' };
      saved.message = 'PRIVATE';
      saved.items = [{ hidden: 'PRIVATE' }];
      saved.workspaceData = 'PRIVATE';
      f.records.updateMeta.resolves(saved);
      f.settings.returnMetadataOnSave = false;
      const response = await request({ title: 'After' }, {}, '?formSave=true');
      expect(response.status).to.equal(200);
      expect(response.body.meta.outcome).to.equal('saved-with-warnings');
      expect(response.body.meta.metadata).to.equal(null);
      expect(response.body.meta).not.to.have.property('context');
      expect(response.text).not.to.include('PRIVATE');
    });

    it('rejects malformed form selectors and flags before dispatch', async () => {
      for (const query of ['?formSave=true&formSave=false', '?formSave=true&rowEdits=bad', '?formName[]=alternate']) {
        expect((await request({}, {}, query)).status).to.equal(400);
      }
      sinon.assert.notCalled(f.records.updateMeta);
    });

    it('rejects a body grant and query name without an authenticated fingerprint', async () => {
      await f.storeGrant(grant);
      const response = await request({ routeForm: grant }, tags, '?formSave=true&formName=alternate');
      expect(response.status).to.equal(409);
      sinon.assert.notCalled(f.records.updateMeta);
      sinon.assert.notCalled(f.forms.getForm);
    });

    it('rejects an alternate source when the target disappears after the reachability check', async () => {
      await f.storeGrant(grant);
      expect((await alternate(true)).status).to.equal(409);
      sinon.assert.notCalled(f.records.updateMeta);
    });

    it('requires ownership and edit permission before consulting a grant or resolving the form', async () => {
      const get = sinon.spy(f.browser.sessionStore, 'get');
      f.records.getMeta.onFirstCall().resolves({ ...f.record, metaMetadata: { brandId: 'foreign' } });
      expect((await alternate(false)).status).to.equal(404);
      f.records.hasEditAccess.returns(false);
      expect((await alternate(false)).status).to.equal(403);
      sinon.assert.notCalled(get);
      sinon.assert.notCalled(f.forms.getForm);
      sinon.assert.notCalled(f.records.updateMeta);
    });

    it('does not authorize an expired grant', async () => {
      f.browser.session.cookie.maxAge = -1000;
      await f.storeGrant(grant);
      expect((await alternate(false)).status).to.equal(409);
      sinon.assert.notCalled(f.records.updateMeta);
    });

    it('reports a projection failure after persistence without disclosing the snapshot or dispatching again', async () => {
      f.records.getMeta.onSecondCall().rejects(new Error('PRIVATE'));
      const response = await request({ title: 'Ready' }, {}, '?formSave=true');
      expect(response.status).to.equal(200);
      expect(response.body.meta.metadata).to.equal(null);
      expect(response.body.meta.problems[0].issues[0].code).to.equal('response-projection-failed');
      expect(response.text + JSON.stringify(f.log.error.args)).not.to.include('PRIVATE');
      sinon.assert.calledOnce(f.records.updateMeta);
    });

    it('forces POST stepTo replacement while preserving PUT transition merge', async () => {
      const delta = { title: 'After', rows: ['replacement'] };
      f.workflows.get.returns(of({ name: 'review' }));
      const response = await f.request(base + '/record/workflow/step/review/record-1?merge=true&targetStep=forged', {
        method: 'POST', headers: { ...headers, ...tags }, body: delta,
      });
      expect(response.status).to.equal(200);
      const args = f.records.updateMeta.firstCall.args;
      expect(args[6].name).to.equal('review');
      expect(args[7]).to.deep.equal({ metadata: delta, mode: 'replace', arrayMergeMode: 'replace' });
      expect(args[8]).to.include({ operation: 'transition', targetStep: 'review' });
      expect(response.body.meta).not.to.have.property('confirmedListPaths');
      expect((await request(delta, tags, '?merge=true&targetStep=review')).status).to.equal(200);
      sinon.assert.calledTwice(f.records.updateMeta);
      expect(f.records.updateMeta.secondCall.args[7]).to.deep.equal({
        metadata: delta, mode: 'merge', arrayMergeMode: 'replace',
      });
    });

    for (const step of [false, true]) for (const stale of [false, true]) {
      it('preserves pipeline form drift with stale=' + stale + ' step=' + step, async () => {
        await f.storeGrant(grant);
        f.record.revision = stale ? 4 : 3;
        f.workflows.get.returns(of({ name: 'review' }));
        const code = stale ? 'record-revision-stale' : 'form-definition-changed';
        const changed = 'route:sha256:' + 'b'.repeat(64);
        const refusal = failure('conflict', code);
        refusal.setConcurrencyMetadata({ currentRevision: f.record.revision, formFingerprint: changed });
        expect(refusal.concurrency?.formFingerprint).to.equal(changed);
        f.records.updateMeta.resolves(refusal);
        const response = await alternate(step);
        sinon.assert.calledOnce(f.records.updateMeta);
        const context = f.records.updateMeta.firstCall.args[8];
        expect(context.routeForm).to.deep.equal(grant);
        expect(context.concurrency).to.include({ expectedRevision: 3, formFingerprint: grant.fingerprint });
        expect(response.status).to.equal(stale ? 412 : 409);
        expect(response.body.meta.problems[0].issues[0].code).to.equal(code);
        expect(response.body.meta.concurrency.currentRevision).to.equal(f.record.revision);
        expect(response.text).not.to.include(changed);
        expect(response.text).not.to.include('PRIVATE');
      });
    }

    for (const version of ['1.0', '2.0']) {
      for (const value of [null, undefined]) {
        it('retains persisted outcome after ' + String(value) + ' form reread on ' + version, async () => {
          f.records.getMeta.onSecondCall().resolves(value);
          const response = await request(rowBody(sign()(['rows'], 0, 'first')), { 'X-ReDBox-Api-Version': version }, rowQuery);
          const meta = version === '1.0' ? response.body : response.body.meta;
          expect(response.status).to.equal(200);
          expect(meta.success).to.equal(true);
          expect(meta.outcome).to.equal('saved-with-warnings');
          expect(meta.problems[0].issues[0].code).to.equal('response-projection-failed');
          expect(meta.metadata).to.equal(null);
          expect(meta).not.to.have.property('savedRowProofs');
          expect(meta).not.to.have.property('confirmedListPaths');
          expect(response.text).not.to.include('PRIVATE');
          sinon.assert.calledOnce(f.records.updateMeta);
        });
      }

      for (const step of [false, true]) {
        it('preserves raw granted legacy fields without returning the session grant ' + version + ' step=' + step, async () => {
          await f.storeGrant(grant);
          f.workflows.get.returns(of({ name: 'review' }));
          f.records.updateMeta.callsFake(async (...args: unknown[]) => {
            const context = args[8];
            if (!isRecordSaveContext(context)) throw new Error('Missing trusted context');
            const saved = new RecordSaveResponse(context);
            saved.oid = 'record-1';
            saved.success = true;
            saved.outcome = 'saved';
            saved.message = 'accepted';
            saved.workspaceOid = 'workspace-1';
            saved.workspaceData = { accepted: true };
            return saved;
          });
          const browserHeaders = { ...routeTags, 'X-ReDBox-Api-Version': version };
          const response = step
            ? await f.request(base + '/record/workflow/step/review/record-1?formName=alternate',
                { method: 'POST', headers: browserHeaders, body: { title: 'After' } })
            : await request({ title: 'After' }, browserHeaders, '?formName=alternate');
          const meta = version === '1.0' ? response.body : response.body.meta;
          expect(response.status).to.equal(200);
          expect(meta).to.include({ success: true, message: 'accepted', workspaceOid: 'workspace-1' });
          expect(meta.workspaceData).to.deep.equal({ accepted: true });
          expect(response.text).not.to.include('routeForm');
          expect(response.text).not.to.include('edit-session');
          sinon.assert.calledOnce(f.records.updateMeta);
        });
      }
    }

    it('requires reload when the persisted stage changes under the same stored form', async () => {
      f.records.getMeta.onSecondCall().resolves({ ...f.record, workflow: { stage: 'review' } });
      const response = await request({ title: 'After' }, {}, '?formSave=true');
      expect(response.status).to.equal(200);
      expect(response.body.meta.reloadEditForm).to.equal(true);
      sinon.assert.calledOnce(f.records.updateMeta);
    });

    for (const provider of ['missing', 'mismatched', 'non-string']) {
      for (const route of ['form save', 'alternate PUT', 'alternate stepTo']) {
        it('rejects a ' + provider + ' provider name for ' + route + ' before form access', async () => {
          const definition = provider === 'missing' ? { id: 'type' }
            : { id: 'type', name: provider === 'mismatched' ? 'other' : 42 };
          f.recordTypes.get.returns(of(definition));
          if (route !== 'form save') await f.storeGrant(grant);
          f.workflows.get.returns(of({ name: 'review' }));
          const response = route === 'form save'
            ? await request({ title: 'Edited' }, {}, '?formSave=true')
            : route === 'alternate PUT'
              ? await request({ title: 'Edited' }, routeTags, '?formName=alternate')
              : await alternate(true);
          expect(response.status).to.equal(409);
          expect(response.body.errors[0].code).to.equal('form-definition-changed');
          sinon.assert.calledOnce(f.recordTypes.get);
          sinon.assert.notCalled(f.forms.getFormByName);
          sinon.assert.notCalled(f.forms.getForm);
          sinon.assert.notCalled(f.records.updateMeta);
        });
      }
    }

    it('keeps ordinary raw PUT compatible with a provider result without a name', async () => {
      f.recordTypes.get.returns(of({ id: 'type' }));
      const response = await request({ title: 'Edited' }, tags, '?formSave=false');
      expect(response.status).to.equal(200);
      sinon.assert.calledOnce(f.records.updateMeta);
      expect(f.records.updateMeta.firstCall.args[7]).to.deep.equal({
        metadata: { title: 'Edited' }, mode: 'replace', arrayMergeMode: 'replace',
      });
      sinon.assert.notCalled(f.forms.getForm);
    });

    it('keeps raw controls as metadata and avoids the grant store for an ordinary fingerprint', async () => {
      const get = sinon.spy(f.browser.sessionStore, 'get');
      const raw = { formSave: true, rowEdits: {}, metadata: { title: 'Raw' }, routeForm: grant };
      const response = await request(raw, tags, '?formSave=false&merge=true');
      expect(response.status).to.equal(200);
      expect(f.records.updateMeta.firstCall.args[7]).to.deep.equal({ metadata: raw, mode: 'merge', arrayMergeMode: 'replace' });
      expect(f.records.updateMeta.firstCall.args[8].routeForm).to.equal(undefined);
      sinon.assert.notCalled(get);
      sinon.assert.notCalled(f.forms.getForm);
    });
  });

  it('uses only query operation and route intent for trusted validation context', async function () {
    const body = {
      operation: 'body-operation',
      portal: 'forged-body-portal',
      targetStep: 'body-step',
      validationBypass: { mode: 'bypass' },
      schemaOperation: 'forged-operation',
      ifMatch: '"sha256:' + 'b'.repeat(64) + '"',
      schemaOutcome: { digest: 'b'.repeat(64) },
    };
    const response = await f.request(base + '/record/workflow/step/route-step/record-1?operation=%20submit%20', {
      method: 'POST',
      headers: { ...headers, ...tags },
      body,
    });
    expect(response.status).to.equal(200);
    const context = f.records.updateMeta.firstCall.args[8];
    expect(isRecordSaveContext(context)).to.equal(true);
    expect(context).to.include({
      operation: 'transition',
      validationOperation: 'submit',
      schemaOperation: 'submit',
      portal: 'portal',
      targetStep: 'route-step',
    });
    expect(context.ifMatch).to.equal(undefined);
    expect(context.validationBypass).to.equal(undefined);
    expect(context).not.to.have.property('schemaOutcome');
    expect(context.validationRequestParameters).to.deep.equal({ targetStep: 'route-step' });
    f.records.updateMeta.resetHistory();
    expect((await request({}, {}, '?operation=bad%20operation')).status).to.equal(400);
    expect(f.records.updateMeta.called).to.equal(false);
  });
  it('keeps the literal v1 save failure while exposing typed v2 problems', async function () {
    for (const version of ['1.0', '2.0']) {
      f.records.updateMeta.resolves(failure('validation', 'validation-failed'));
      const response = await request({}, { 'X-ReDBox-Api-Version': version });
      expect(response.status).to.equal(version === '1.0' ? 500 : 400);
      if (version === '1.0') expect(response.body).to.deep.equal({ message: 'Failed to get record data' });
      else expect(response.body.errors).to.deep.equal([{ code: 'validation-failed', title: '@validation-failed' }]);
    }
  });
  it('normalizes tags, form fingerprints and fresh resolution linkage once', async function () {
    const requestId = '00000000-0000-4000-8000-000000000011',
      prior = '00000000-0000-4000-8000-000000000012';
    const response = await request(
      {},
      {
        ...tags,
        'X-ReDBox-Save-Request-Id': requestId,
        'X-ReDBox-Concurrency-Resolution': 'client-manually-resolved',
        'X-ReDBox-Resolution-Of-Request-Id': prior,
      }
    );
    expect(response.status).to.equal(200);
    const context = f.records.updateMeta.firstCall.args[8];
    expect(context.requestId).to.equal(requestId);
    expect(context.concurrency).to.deep.equal({
      entityTagSupplied: true,
      expectedRevision: 3,
      formFingerprint: 'current-form-fingerprint',
      resolution: 'client-manually-resolved',
      resolutionOfRequestId: prior,
    });
    expect((await request({}, { 'If-Match': 'W/' + tags['If-Match'] })).status).to.equal(400);
  });
  it('maps certified concurrency refusals and unknown outcomes without status inference', async function () {
    for (const [code, status] of [
      ['record-precondition-required', 428],
      ['record-revision-stale', 412],
      ['form-definition-changed', 409],
    ] as const) {
      const result = failure('conflict', code);
      result.setConcurrencyMetadata({
        revision: 3,
        currentRevision: 3,
        entityTag: formatRecordEntityTag('record-1', 3),
      });
      f.records.updateMeta.resolves(result);
      const response = await request();
      expect(response.status).to.equal(status);
      expect(response.headers.get('ETag')).to.equal(formatRecordEntityTag('record-1', 3));
      expect(response.body.errors).to.deep.equal([{ code, title: '@' + code }]);
      expect(response.body.meta.outcome).to.equal('not-saved');
    }
    const unknown = new RecordSaveResponse('00000000-0000-4000-8000-000000000014');
    unknown.outcome = 'unknown';
    f.records.updateMeta.resolves(unknown);
    expect((await request()).status).to.equal(500);
  });
  it('drops route fingerprints when a conflict is projected through the stored form', async () => {
    const result = failure();
    const fingerprint = 'route:sha256:' + 'a'.repeat(64);
    result.setConcurrencyMetadata({ currentRevision: 5, formFingerprint: fingerprint });
    expect(result.concurrency?.formFingerprint).to.equal(fingerprint);
    f.record.revision = 5;
    f.record.metadata = { title: 'Latest', finaliseNotes: 'PRIVATE' } as any;
    const form = { name: 'stored', componentDefinitions: [
      { name: 'title', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel', config: {} } },
    ] };
    f.forms.getFormByName.returns(of({ configuration: form }));
    f.forms.buildClientFormConfig.resolves(form);
    f.records.updateMeta.resolves(result);
    const response = await request({}, tags);
    expect(response.status).to.equal(412);
    expect(result.metadata).to.deep.equal({ title: 'Latest' });
    expect(result.concurrency?.currentRevision).to.equal(5);
    expect(result.concurrency?.formFingerprint).to.equal(undefined);
    expect(response.text).not.to.include(fingerprint);
    expect(response.text).not.to.include('PRIVATE');
  });

  it('projects latest conflicts only while current view permission remains', async function () {
    const result = failure();
    result.setProjectedMetadata({ attackerCandidate: 'must-not-return' });
    f.record.revision = 4;
    f.record.metadata = { title: 'Latest', hidden: 'must-not-return' } as any;
    const visibleForm = {
      name: 'safe-view',
      componentDefinitions: [
        {
          name: 'title',
          constraints: { allowModes: ['view', 'edit'] },
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: {} },
        },
      ],
    };
    f.forms.getFormByName.returns(of({ configuration: visibleForm }));
    f.forms.buildClientFormConfig.resolves(visibleForm);
    f.records.updateMeta.resolves(result);
    f.records.hasEditAccess.onFirstCall().returns(true);
    f.records.hasEditAccess.onSecondCall().returns(false);
    f.records.hasEditAccess.onThirdCall().returns(false);
    const response = await request({}, tags);
    expect(response.status).to.equal(403);
    expect(result.metadata).to.deep.equal({ title: 'Latest' });
    expect(result.oid).to.equal('record-1');
    expect(result.concurrency?.revision).to.equal(4);
    expect(f.forms.buildClientFormConfig.firstCall.args[1]).to.equal('view');
    const formArgs = f.forms.buildClientFormConfig.firstCall.args;
    expect(formArgs[7].record).to.equal(f.record);
    expect(formArgs[7].brand.id).to.equal(f.brand.id);
    expect(formArgs[7].user.id).to.equal(f.actor.id);
    expect(response.text).not.to.include('must-not-return');
    f.records.hasEditAccess.returns(true);
    f.records.hasViewAccess.returns(false);
    result.setProjectedMetadata({ attackerCandidate: 'must-not-return' });
    const revoked = await request();
    expect(revoked.status).to.equal(403);
    expect(result.metadata).to.equal(null);
    expect(result.concurrency).to.equal(undefined);
    expect(revoked.text).not.to.include('must-not-return');
  });
  it('never falls back to unrestricted conflict metadata when safe form projection is unavailable', async function () {
    const result = failure();
    result.setProjectedMetadata({ candidateSecret: true });
    f.record.revision = 5;
    f.record.metadata = { unrestrictedSecret: true } as any;
    f.forms.getFormByName.returns(of(undefined));
    f.records.updateMeta.resolves(result);
    const response = await request();
    expect(response.status).to.equal(412);
    expect(result.metadata).to.equal(null);
    expect(result.concurrency?.revision).to.equal(5);
    expect(response.text).not.to.include('unrestrictedSecret');
    expect(response.text).not.to.include('candidateSecret');
  });
  it('keeps browser lifecycle conflicts private after tombstone view revocation', async function () {
    const result = failure('conflict', 'record-lifecycle-operation-conflict');
    result.setProjectedMetadata({ staleDeletedValue: 'must-not-return' });
    result.setConcurrencyMetadata({ revision: 7, entityTag: formatRecordEntityTag('record-1', 7) });
    f.records.getMeta.resolves(null);
    f.records.hasViewAccess.returns(false);
    f.records.restoreRecord.resolves(result);
    const response = await f.request(base + '/record/delete/record-1', { method: 'PUT', headers, body: {} });
    expect(response.status).to.equal(403);
    expect(result.metadata).to.equal(null);
    expect(result.concurrency).to.equal(undefined);
    expect(response.text).not.to.include('must-not-return');
  });
  it('omits post-save projection when there is no record, a transition, no form, or syncing is disabled', async function () {
    for (const mode of ['missing', 'transition', 'no-form', 'disabled']) {
      f.forms.buildClientFormConfig.resetHistory();
      if (mode === 'missing') f.records.getMeta.onSecondCall().resolves(null);
      if (mode === 'no-form') f.record.metaMetadata.form = '';
      if (mode === 'disabled') f.settings.returnMetadataOnSave = false;
      const response =
        mode === 'transition'
          ? await f.request(base + '/record/workflow/step/next/record-1', { method: 'POST', headers, body: {} })
          : await request();
      expect(response.status).to.equal(200);
      expect(response.body.meta.metadata).to.equal(null);
      expect(f.forms.buildClientFormConfig.called).to.equal(false);
      f.records.getMeta.resetBehavior();
      f.records.getMeta.resolves(f.record);
      f.record.metaMetadata.form = 'dataset-form';
    }
  });
  it('projects post-save metadata and records safe projection failures', async function () {
    f.record.metadata = dataRecordProjectedMetadata as any;
    const success = await request();
    expect(success.status).to.equal(200);
    expect(success.body.meta.metadata).to.deep.equal(dataRecordProjectedMetadata);
    sinon
      .stub(FormProjection.prototype, 'projectMetadataClientFormConfig')
      .rejects(new Error('projection failed PRIVATE'));
    const response = await request();
    expect(response.status).to.equal(200);
    expect(response.body.meta.metadata).to.equal(null);
    expect(f.log.error.calledOnce).to.equal(true);
    expect(JSON.stringify(f.log.error.args)).not.to.include('PRIVATE');
  });
  it('routes browser stepTo through the authoritative transition save boundary without pre-mutation', async function () {
    Object.assign(f.record, { workflow: { stage: 'draft' } });
    const next = {
      name: 'review',
      config: {
        form: 'dataset-review',
        workflow: { stage: 'review' },
        authorization: { transitionRoles: ['Researcher'] },
      },
    };
    f.workflows.get.returns(of(next));
    const body = { title: 'After', targetStep: 'body-step', operation: 'body-operation' };
    const response = await f.request(base + '/record/workflow/step/review/record-1?operation=submit', {
      method: 'POST',
      headers: { ...tags },
      body,
    });
    expect(response.status).to.equal(200);
    const args = f.records.updateMeta.firstCall.args;
    expect(args[2]).to.equal(f.record);
    expect(args[4]).to.equal(true);
    expect(args[5]).to.equal(true);
    expect(args[6]).to.equal(next);
    expect(args[7]).to.deep.equal({ metadata: body, mode: 'replace', arrayMergeMode: 'replace' });
    expect((f.record as any).workflow.stage).to.equal('draft');
    expect(f.record.metaMetadata.form).to.equal('dataset-form');
    expect(args[8]).to.include({
      routeFamily: 'browser',
      operation: 'transition',
      targetStep: 'review',
      validationOperation: 'submit',
    });
    expect(args[8].validationRequestParameters).to.deep.equal({ targetStep: 'review' });
    expect(args[8].concurrency).to.deep.equal({
      entityTagSupplied: true,
      expectedRevision: 3,
      formFingerprint: 'current-form-fingerprint',
    });
    expect(response.body).to.deep.include({ success: true, oid: 'record-1', metadata: null });
  });
  it('keeps body metadata from initiating transitions or validation operations on update', async function () {
    const body = { title: 'After', targetStep: 'published', operation: 'publish' };
    const response = await request(body);
    expect(response.status).to.equal(200);
    expect(f.workflows.get.called).to.equal(false);
    const args = f.records.updateMeta.firstCall.args;
    expect(args[7]).to.deep.equal({ metadata: body, mode: 'replace', arrayMergeMode: 'replace' });
    expect(args[8]).to.include({ routeFamily: 'browser', operation: 'update' });
    expect(args[8].concurrency).to.deep.equal({ entityTagSupplied: false });
    expect(args[8].targetStep).to.equal(undefined);
    expect(args[8].validationOperation).to.equal(undefined);
    expect(args[8].validationRequestParameters).to.deep.equal({});
  });
  it('retains strict, stale and form-drift statuses on browser update', async function () {
    for (const [code, status, h] of [
      ['record-precondition-required', 428, {}],
      ['record-revision-stale', 412, tags],
      ['form-definition-changed', 409, { ...tags, 'X-ReDBox-Form-Fingerprint': 'old-form-fingerprint' }],
    ] as const) {
      f.records.updateMeta.resolves(failure('conflict', code));
      const response = await request({ title: 'Rejected' }, h);
      expect(response.status, code).to.equal(status);
      expect(response.body.meta.outcome).to.equal('not-saved');
      expect(f.records.updateMeta.lastCall.args[8].concurrency.entityTagSupplied).to.equal(
        code !== 'record-precondition-required'
      );
    }
  });
  it('rejects malformed and wildcard browser tags before record work', async function () {
    for (const tag of ['W/' + tags['If-Match'], '*']) {
      const response = await request({ title: 'Rejected' }, { 'If-Match': tag });
      expect(response.status).to.equal(400);
      expect(response.body).to.deep.equal({
        errors: [{ code: 'record-if-match-invalid', source: { header: 'If-Match' } }],
        meta: {},
      });
    }
    expect(f.records.getMeta.called).to.equal(false);
    expect(f.records.updateMeta.called).to.equal(false);
  });
  it('passes raw merge deltas with browser array replacement while preserving stored metadata', async function () {
    const stored = {
        retained: 'keep',
        nested: { retained: true, values: [{ id: 'stored-nested' }] },
        values: [{ id: 'stored' }],
      },
      body = { nested: { incoming: true, values: [{ id: 'incoming-nested' }] }, values: [{ id: 'incoming' }] };
    f.record.metadata = stored as any;
    const response = await request(body, {}, '?merge=true');
    expect(response.status).to.equal(200);
    expect(f.records.updateMeta.firstCall.args[7]).to.deep.equal({
      metadata: body,
      mode: 'merge',
      arrayMergeMode: 'replace',
    });
    expect(f.record.metadata).to.deep.equal(stored);
  });
  it('keeps create body metadata from initiating transitions', async function () {
    const body = { title: 'Created', targetStep: 'published', operation: 'publish' };
    const response = await f.request(base + '/recordmeta/dataset', { method: 'POST', headers, body });
    expect(response.status).to.equal(200);
    const args = f.records.create.firstCall.args;
    expect(args[6]).to.equal(undefined);
    expect(args[7]).to.include({ routeFamily: 'browser', operation: 'create' });
    expect(args[7].targetStep).to.equal(undefined);
    expect(args[7].validationOperation).to.equal(undefined);
    expect(args[7].validationRequestParameters).to.deep.equal({ recordType: 'dataset' });
  });
  it('returns safe missing, storage-failure and authorization outcomes on update and delete', async function () {
    for (const outcome of ['missing', 'storage', 'denied']) {
      if (outcome === 'missing') f.records.getMeta.resolves(null);
      else if (outcome === 'storage') f.records.getMeta.rejects(new Error('private lookup failure'));
      else {
        f.records.getMeta.resolves(f.record);
        f.records.hasEditAccess.returns(false);
      }
      const updated = await request({ title: 'Rejected' }),
        deleted = await f.request(base + '/record/delete/record-1', { method: 'DELETE', headers });
      expect(updated.status).to.equal(outcome === 'missing' ? 404 : outcome === 'storage' ? 500 : 403);
      expect(deleted.status).to.equal(updated.status);
      expect(updated.text + deleted.text).not.to.include('private lookup failure');
      expect(f.records.updateMeta.called).to.equal(false);
      expect(f.records.delete.called).to.equal(false);
    }
  });
  it('sanitizes unexpected update and transition failures and their logs', async function () {
    f.records.updateMeta.rejects(new Error('database password is secret'));
    const updated = await request(),
      transition = await f.request(base + '/record/workflow/step/review/record-1', {
        method: 'POST',
        headers,
        body: {},
      });
    expect(updated.status).to.equal(500);
    expect(transition.status).to.equal(500);
    expect(updated.text + transition.text + JSON.stringify(f.log.error.args)).not.to.include('database password');
  });
});
