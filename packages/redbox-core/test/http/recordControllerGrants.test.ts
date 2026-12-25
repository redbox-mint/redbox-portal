import { Cookie, type SessionData } from 'express-session';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { httpRecordPagesFixture } from '../helpers/httpRecordPagesFixture';
import { httpRecordMutationsFixture } from '../helpers/httpRecordMutationsFixture';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
import { readRouteForm, isRouteFormFingerprint } from '../../src/RecordRouteForm';

let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});

describe('Record editor route authorization', () => {
  const alternate = 'default-1.0-draft';
  const page = '/default/portal/record/finalise/rdmp/edit/oid-1';
  const load = '/default/portal/record/form/auto/oid-1?edit=true&apiVersion=2.0&formName=' + alternate;
  let f: Awaited<ReturnType<typeof httpRecordPagesFixture>>;
  let steps: sinon.SinonStub;
  const button = (targetStep: string) => ({
    name: 'finish', component: { class: 'SaveButtonComponent', config: { targetStep } },
  });
  const current = (next: string[] = ['finish'], stage = 'initial', form = 'saved-form') => ({
    name: 'source', config: { form, workflow: { stage, next } },
  });
  const owner = { name: 'finish', hidden: true, config: { form: alternate } };
  const target = { name: 'published', config: { form: 'published-form' } };
  function configure(definitions: unknown[] = [], type: string | null = 'rdmp') {
    const form = { ...f.form, name: alternate, configuration: {
      name: alternate, ...(type === null ? {} : { type }), componentDefinitions: definitions,
    } };
    f.forms.getFormByName.returns(of(form));
    f.forms.getForm.resolves(form);
    f.forms.buildClientFormConfig.resolves(form.configuration);
  }
  beforeEach(async () => {
    steps = sinon.stub().returns(of([current(), owner]));
    f = await httpRecordPagesFixture(pages => {
      const ports = pages.routeForms!;
      Object.assign(ports.providers.workflows, { getAllForRecordTypeIncludingHidden: steps });
      Object.assign(ports.providers.config, { reusableFormDefinitions: { actions: [button('published')] } });
    });
    configure();
  });
  afterEach(async () => {
    await f?.close();
    sinon.restore();
  });
  async function allowed() {
    expect((await f.request(page)).status).to.equal(200);
    const result = await f.request(load);
    expect(result.status).to.equal(200);
    expect(result.body.meta.formName).to.equal(alternate);
    expect(isRouteFormFingerprint(result.body.meta.formFingerprint)).to.equal(true);
    expect(f.record.metaMetadata.form).to.equal('saved-form');
  }
  async function refused() {
    const result = await f.request(page);
    expect(result.status).to.equal(409);
    expect(result.text).not.to.include(f.record.metadata.title);
    expect((await f.request(load)).status).to.equal(409);
    sinon.assert.notCalled(f.forms.getForm);
    sinon.assert.notCalled(f.delivery.fingerprint);
  }

  for (const selection of ['saved', 'named']) {
    const editorPath = selection === 'named' ? page : '/default/portal/record/edit/oid-1';
    it('rejects structured query authority before ' + selection + ' record lookup', async () => {
      const result = await f.request(editorPath + '?hasEditAccess=true&edit=true&roles[]=Admin&runtimeContext[record][hasEditAccess]=true');
      expect(result.status).to.equal(400);
      expect(result.text).not.to.include(f.record.metadata.title);
      sinon.assert.notCalled(f.loadRecord);
      sinon.assert.notCalled(f.forms.getFormByName);
    });

    it('denies unauthenticated ' + selection + ' editors before reading a record', async () => {
      f.authenticate.resolves(false);
      const result = await f.request(editorPath + '?hasEditAccess=true&roles=Admin');
      expect(result.status).to.equal(401);
      expect(result.text).not.to.include(f.record.metadata.title);
      sinon.assert.notCalled(f.loadRecord);
      sinon.assert.notCalled(f.forms.getFormByName);
      sinon.assert.notCalled(f.forms.getFormByStartingWorkflowStep);
    });

    for (const persona of ['owner', 'editor']) {
      for (const type of ['rdmp', null]) {
        it('uses the stored ' + selection + ' form for ' + persona + ' with type=' + type, async () => {
          const name = selection === 'named' ? alternate : 'saved-form';
          Object.assign(f.record.metaMetadata, { type, form: name });
          f.record.authorization.edit = [persona];
          f.authenticate.resolves({ ...f.actor, username: persona });
          f.forms.getFormByName.returns(of({ name, configuration: {} }));
          let editor: Record<string, unknown> | undefined;
          const artifacts = f.page.input.artifacts;
          const render = artifacts.render.bind(artifacts);
          artifacts.render = (file, locals) => {
            if (locals.oid === 'oid-1' && 'formName' in locals) editor = locals;
            return render(file, locals);
          };
          const result = await f.request(editorPath, { headers: { Accept: 'text/html' } });
          expect(result.status).to.equal(200);
          expect(editor).to.include({ oid: 'oid-1', recordType: type ?? '', title: 'Saved title | Site',
            formName: selection === 'named' ? name : '' });
          sinon.assert.calledOnceWithExactly(f.loadRecord, 'oid-1');
          sinon.assert.calledOnceWithExactly(f.forms.getFormByName, name, true, f.brand.id);
          sinon.assert.notCalled(steps);
        });
      }
    }

    for (const persona of ['owner', 'editor', 'admin', 'viewer', 'outsider']) {
      it('checks the stored ACL before ' + selection + ' page disclosure for ' + persona, async () => {
        f.getBrand.resolves({ ...f.brand, roles: [{ name: 'Admin', id: 'admin-role' }] });
        f.authenticate.resolves({ ...f.actor, username: persona, roles: persona === 'admin'
          ? [{ name: 'Admin', id: 'admin-role', brandId: f.brand.id }] : f.actor.roles });
        Object.assign(f.record.authorization, { edit: ['owner', 'editor'], view: ['viewer'], editRoles: ['Admin'] });
        if (selection === 'saved') f.forms.getFormByName.returns(of(f.form));
        const result = await f.request(editorPath + '?hasEditAccess=true&edit=true&roles=Admin&runtimeContext=spoofed',
          { headers: { Accept: 'text/html' } });
        if (['owner', 'editor', 'admin'].includes(persona)) {
          expect(result.status).to.equal(200);
          expect(result.text).to.include(f.record.metadata.title);
        } else {
          expect(result.status).to.equal(403);
          expect(result.text).not.to.include(f.record.metadata.title);
          sinon.assert.notCalled(f.forms.getFormByName);
          sinon.assert.notCalled(f.forms.getFormByStartingWorkflowStep);
        }
      });
    }
  }

  for (const stage of ['draft', 'finalised']) {
    for (const collision of [false, true]) {
      it('uses the persisted ' + stage + ' alias despite a name collision=' + collision, async () => {
        f.record.workflow.stage = stage;
        const unrelated = { name: stage, config: { workflow: { stage: 'different', next: [] } } };
        steps.returns(of([...(collision ? [unrelated] : []), current(['finish'], stage), owner]));
        await allowed();
      });
    }
  }
  it('never borrows edges from an unrelated same-name step', async () => {
    steps.returns(of([{ name: 'initial', config: { workflow: { stage: 'different', next: ['finish'] } } },
      current([]), owner]));
    await refused();
  });
  it('defaults a missing persisted stage to the name and accepts a legacy form without type', async () => {
    steps.returns(of([{ name: 'initial', config: { workflow: { next: ['finish'] } } }, owner]));
    configure([], null);
    await allowed();
  });
  for (const match of ['distinct', 'both', 'neither']) {
    it('resolves a shared stage by stored form with ' + match + ' matches', async () => {
      const other = { ...current([], 'initial', match === 'both' ? 'saved-form' : 'other'), name: 'another' };
      steps.returns(of([other, current(['finish'], 'initial', match === 'neither' ? 'different' : 'saved-form'), owner]));
      if (match === 'distinct') await allowed();
      else await refused();
    });
  }

  for (const reason of ['type', 'edge', 'owner', 'role']) {
    it('denies a changed ' + reason + ' at entry and after grant issue', async () => {
      expect((await f.request(page)).status).to.equal(200);
      if (reason === 'type') configure([], 'other');
      if (reason === 'edge') steps.returns(of([current([]), owner]));
      if (reason === 'owner') steps.returns(of([current()]));
      if (reason === 'role') f.canTransition.returns(false);
      await refused();
    });
  }

  for (const kind of ['direct', 'header', 'reusable', 'unreachable', 'restricted', 'visible', 'metadata']) {
    it('checks the configured hidden transition destination for ' + kind, async () => {
      const save = button(kind === 'unreachable' ? 'elsewhere' : 'published');
      steps.returns(of([current(['published']), { ...owner, hidden: kind !== 'visible' }, target]));
      if (kind === 'restricted') f.canTransition.callsFake(step => step.name !== target.name);
      if (kind === 'reusable') configure([{ name: 'group', component: { class: 'GroupComponent', config: {
        componentDefinitions: [{ name: '', overrides: { reusableFormName: 'actions' },
          component: { class: 'ReusableComponent' } }],
      } } }]);
      else if (kind === 'metadata') configure([{ name: 'field', component: { class: 'SimpleInputComponent',
        config: { targetStep: 'published' } } }]);
      else if (['header', 'unreachable', 'restricted'].includes(kind)) configure([{ name: 'locations',
        component: { class: 'PublishDataLocationSelectorComponent', config: { headerActions: [save] } } }]);
      else configure([save]);
      if (['direct', 'header', 'reusable'].includes(kind)) await allowed();
      else await refused();
    });
  }
  for (const reason of ['ordinary', 'changed-user', 'changed-stage', 'tampered-name']) {
    it('rejects alternate delivery after ' + reason, async () => {
      const entry = reason === 'ordinary' ? '/default/portal/record/edit/oid-1' : page;
      if (reason === 'ordinary') f.forms.getFormByName.returns(of(f.form));
      expect((await f.request(entry)).status).to.equal(200);
      if (reason === 'changed-user') f.authenticate.resolves({ ...f.actor, username: 'other' });
      if (reason === 'changed-stage') f.record.workflow.stage = 'other';
      const result = await f.request(reason === 'tampered-name' ? load.replace(alternate, 'unissued') : load);
      expect(result.status).to.equal(409);
      sinon.assert.notCalled(f.forms.getForm);
      sinon.assert.notCalled(f.delivery.fingerprint);
    });
  }

  for (const missing of ['sessionID', 'sessionStore']) {
    it('requires ' + missing + ' before issuing a page grant', async () => {
      await f.close();
      f = await httpRecordPagesFixture((_pages, router) => {
        router.use((req, _res, next) => {
          Reflect.deleteProperty(req, missing);
          next();
        });
      });
      configure();
      expect((await f.request(page)).status).to.equal(409);
      sinon.assert.notCalled(f.delivery.fingerprint);
    });
  }

  it('retains grants across overlapping pages and replacement session snapshots', async () => {
    const ids = ['oid-1', 'oid-2'];
    f.loadRecord.callsFake(async oid => ({ ...f.record, redboxOid: oid }));
    const opened = await Promise.all(ids.map(oid => f.request(page.replace('oid-1', oid))));
    expect(opened.map(response => response.status)).to.deep.equal([200, 200]);
    for (const tab of ids) {
      await new Promise<void>((resolve, reject) => {
        const snapshot: SessionData = {
          cookie: new Cookie(), branding: f.brand.name, portal: 'portal', user: { ...f.actor },
          redirUrl: '', logoutUrl: '', lang: 'en', authenticated: true, data: { tab },
        };
        f.store.set('form-fixture', snapshot,
          error => error ? reject(error) : resolve());
      });
    }
    const delivered = await Promise.all(ids.map(oid => f.request(load.replace('oid-1', oid))));
    for (const [index, oid] of ids.entries()) {
      expect(delivered[index].status).to.equal(200);
      const scope = { sessionID: 'form-fixture', sessionStore: f.store, user: f.actor, session: { cookie: new Cookie() } };
      const fingerprint = delivered[index].body.meta.formFingerprint;
      expect((await readRouteForm(scope, oid, { fingerprint }))?.oid).to.equal(oid);
    }
  });

  it('isolates the grant from another session and expires its form selector', async () => {
    expect((await f.request(page)).status).to.equal(200);
    const scope = { sessionID: 'other', sessionStore: f.store, user: f.actor, session: { cookie: new Cookie() } };
    expect(await readRouteForm(scope, 'oid-1', { formName: alternate })).to.equal(undefined);
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    try {
      clock.tick(86_400_001);
      expect((await f.request(load)).status).to.equal(409);
    } finally {
      clock.restore();
    }
  });

  it('issues no alternate grant and returns the permission error when editing is denied', async () => {
    f.record.authorization.edit = [];
    f.delivery.canEdit.resolves(false);
    expect((await f.request(page)).status).to.equal(403);
    const scope = { sessionID: 'form-fixture', sessionStore: f.store, user: f.actor, session: { cookie: new Cookie() } };
    expect(await readRouteForm(scope, 'oid-1', { formName: alternate })).to.equal(undefined);
    const response = await f.request(load);
    expect(response.status).to.equal(403);
    expect(response.body.errors).to.deep.equal([{ code: 'view-error-no-permissions' }]);
    sinon.assert.notCalled(f.delivery.fingerprint);
    sinon.assert.notCalled(f.forms.getForm);
  });
});

for (const step of [false, true]) {
  it('does not read alternate grants for an ordinary fingerprint, step=' + step, async () => {
    const f = await httpRecordMutationsFixture();
    try {
      f.forms.getFormByName.returns(of({ configuration: { componentDefinitions: [] } }));
      const get = sinon.stub(f.browser.sessionStore, 'get').callsArgWith(1, new Error('unavailable'));
      f.workflows.get.returns(of({ name: 'review' }));
      const result = await f.request('/default/portal/' + (step ? 'record/workflow/step/review/' : 'recordmeta/') + 'record-1', {
        method: step ? 'POST' : 'PUT',
        headers: { 'If-Match': formatRecordEntityTag('record-1', 3), 'X-ReDBox-Form-Fingerprint': 'current-form-fingerprint' },
        body: { title: 'Ordinary save' },
      });
      expect(result.status).to.equal(200);
      sinon.assert.notCalled(get);
      sinon.assert.calledOnce(f.records.updateMeta);
      expect(f.records.updateMeta.firstCall.args[8].routeForm).to.equal(undefined);
    } finally {
      await f.close();
      sinon.restore();
    }
  });
}

describe('Browser lifecycle failure envelopes', () => {
  for (const [action, method, route] of [
    ['restoreRecord', 'PUT', 'delete'], ['destroyDeletedRecord', 'DELETE', 'destroy'],
  ] as const) {
    for (const version of ['1.0', '2.0']) {
      for (const failure of ['snapshot', 'context preparation', 'mutation']) {
        it('sanitizes ' + action + ' ' + failure + ' on ' + version, async () => {
          const f = await httpRecordMutationsFixture();
          try {
            const error = new Error('private lifecycle diagnostics');
            if (failure === 'snapshot') f.records.getDeletedRecordMeta.rejects(error);
            if (failure === 'context preparation') f.recordTypes.get.throws(error);
            f.records[action].rejects(error);
            const result = await f.request('/default/portal/record/' + route + '/record-1', {
              method, headers: { 'X-ReDBox-Api-Version': version }, body: method === 'PUT' ? {} : undefined,
            });
            expect(result.status).to.equal(500);
            if (failure === 'context preparation') sinon.assert.calledOnce(f.recordTypes.get);
            expect(f.records[action].callCount).to.equal(failure === 'mutation' ? 1 : 0);
            expect(result.text + JSON.stringify(f.log.error.args)).not.to.include(error.message);
            expect(result.body).to.deep.equal(version === '1.0'
              ? { message: '@record-save-failed' }
              : { errors: [{ code: 'record-save-failed', title: '@record-save-failed' }], meta: {} });
          } finally {
            await f.close();
            sinon.restore();
          }
        });
      }
    }
  }
});
