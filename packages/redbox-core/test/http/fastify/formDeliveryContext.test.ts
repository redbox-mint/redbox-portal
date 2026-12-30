import assert from 'node:assert/strict';
import { of } from 'rxjs';
import { editPage } from '../../../src/pages/browser.js';
import { pageRoutes } from '../../../src/http/pageRoutes.js';
import {
  readRouteForm,
  routeFormContractName,
  type RecordRouteForm,
  type RouteFormStore,
} from '../../../src/RecordRouteForm.js';
import { getForm, type FormDeliveryInput } from '../../../src/http/actions/formDelivery.js';
import type { ReferenceRequest } from '../../../src/http/actions/reference.js';

describe('Form expression context', () => {
  async function request(edit: boolean, canEdit: boolean, apiVersion = '2.0', brandId = 'brand', existing = true) {
    const form = { name: 'default', configuration: { type: 'dataset' } };
    const input = {
      contextVariables: { evaluateContextVariables: () => ({}) },
      delivery: {
        forms: {
          getFormByStartingWorkflowStep: () => of(form),
          getForm: async () => form,
          buildClientFormConfig: async () => ({ name: 'default' }),
          discoverValidationOperations: async () => [],
        },
        recordTypes: { get: () => of({ name: 'dataset' }) },
        workflowSteps: { getFirst: () => of({ name: 'draft' }) },
        prehydrate: { build: async () => undefined },
        loadRecord: async () => ({ redboxOid: 'sample', metaMetadata: { type: 'party', brandId, form: form.name } }),
        canEdit: async () => canEdit,
        canView: async () => true,
        fingerprint: async () => 'fingerprint',
      },
    } as unknown as FormDeliveryInput;
    return getForm(input, {
      context: {
        actor: { roles: [{ name: 'Researcher', brandId: 'brand' }] },
        brand: { id: 'brand', name: 'default' },
      },
      params: { name: 'untrusted', ...(existing ? { oid: 'sample' } : {}) },
      headers: {},
      query: { edit: String(edit), apiVersion, hasEditAccess: 'true', recordType: 'spoof', roles: ['Admin'] },
    } as unknown as ReferenceRequest);
  }

  for (const [edit, allowed] of [
    [false, false],
    [false, true],
    [true, true],
  ]) {
    it(`reports saved type and actor permissions for edit=${edit}, canEdit=${allowed}`, async () => {
      const response = await request(edit, allowed);
      assert.equal(response.status, 200);
      assert.partialDeepStrictEqual(response.body as object, {
        meta: {
          recordType: 'party',
          runtimeContext: { user: { roles: ['Researcher'] }, record: { type: 'party', hasEditAccess: allowed } },
        },
      });
    });
  }

  it('uses the selected configuration for a new record without granting edit rights on an existing record', async () => {
    const response = await request(true, true, '2.0', 'brand', false);
    assert.partialDeepStrictEqual(response.body as object, {
      meta: { recordType: 'dataset', runtimeContext: { record: { type: 'dataset', hasEditAccess: false } } },
    });
  });

  it('preserves legacy denials and reports API 2 denials as forbidden', async () => {
    assert.equal((await request(true, false, '1.0')).status, 500);
    assert.equal((await request(false, true, '2.0', 'other')).status, 403);
    const response = await request(true, false);
    assert.equal(response.status, 403);
    assert.deepEqual(response.body, { errors: [{ code: 'view-error-no-permissions' }], meta: {} });
  });
});

describe('Route-authorised finalise form delivery', () => {
  const alternate = 'default-1.0-draft';
  const editor = { id: 'editor-role', name: 'Editor', brandId: 'brand' };
  const brand = { id: 'brand', name: 'default', roles: [editor] };
  const actor = { username: 'editor', roles: [editor] };
  const oid = 'sample';
  const sessionId = 'browser-session';
  function fixture() {
    const grants = new Map<string, RecordRouteForm>();
    const store: RouteFormStore = {
      async get(key) {
        return grants.get(key);
      },
      async put(key, value) {
        grants.set(key, value);
      },
    };
    const routeSession = { sessionId, store };
    const record = {
      redboxOid: oid,
      revision: 2,
      metaMetadata: { type: 'dataset', brandId: brand.id, form: 'stored' },
      workflow: { stage: 'draft' },
    };
    const loaded: string[] = [];
    const fingerprinted: string[] = [];
    const discovered: (string | undefined)[] = [];
    const step = { name: 'finalise', config: { form: alternate, authorization: { transitionRoles: ['Editor'] } } };
    const form = (name: string) => ({
      name,
      branding: brand.id,
      configuration: { name, type: record.metaMetadata.type },
    });
    const forms = {
      getFormByName: (name: string) => of(form(name)),
      getForm: async (_brand: unknown, name: string) => {
        loaded.push(name);
        return form(name);
      },
      buildClientFormConfig: async (configuration: unknown) => configuration,
      discoverValidationOperations: async (options: { record: typeof record; routeFormContract?: unknown }) => {
        assert.equal(options.record, record);
        discovered.push(routeFormContractName(options.routeFormContract, record));
        return [];
      },
    };
    const recordTypes = { get: () => of({ name: 'dataset' }) };
    const routeForms = {
      branding: { getBrandById: () => brand },
      recordTypes,
      forms,
      workflows: {
        getAllForRecordTypeIncludingHidden: () => of([{ name: 'draft', config: { form: 'stored' } }, step]),
      },
    };
    const input = {
      contextVariables: { evaluateContextVariables: () => ({}) },
      delivery: {
        forms,
        routeForms,
        recordTypes,
        prehydrate: { build: async () => undefined },
        loadRecord: async () => record,
        canEdit: async () => true,
        canView: async () => true,
        fingerprint: async (candidate: typeof record) => {
          fingerprinted.push(candidate.metaMetadata.form);
          return 'checksum';
        },
      },
    } as unknown as FormDeliveryInput;
    const context = { brand, actor };
    const open = (finalise = true, session: typeof routeSession | undefined = routeSession) =>
      editPage({
        oid,
        record,
        input: { forms, routeForms },
        request: { context, routeSession: session, apiVersion: '2.0', queryValues: { formName: alternate } },
        route: pageRoutes.find(item =>
          item.path.endsWith(finalise ? '/record/finalise/:recordType/edit/:oid' : '/record/edit/:oid')
        ),
        page: { locals: {}, headers: {} },
      } as unknown as Parameters<typeof editPage>[0]);
    const load = (query: Record<string, string> = {}, id = sessionId, username = actor.username) =>
      getForm(
        input,
        {
          context: { brand, actor: { ...actor, username } },
          params: { oid, name: 'dataset' },
          headers: {},
          query: { apiVersion: '2.0', edit: 'true', formName: alternate, ...query },
        } as unknown as ReferenceRequest,
        { sessionId: id, store }
      );
    return { grants, store, open, load, record, loaded, fingerprinted, discovered, step, input };
  }

  it('binds the alternate edit contract and fingerprint without rewriting the persisted form', async () => {
    const f = fixture();
    assert.equal(await f.open(), undefined);
    const response = await f.load();
    assert.equal(response.status, 200);
    assert.partialDeepStrictEqual(response.body as object, {
      meta: { formName: alternate, formFingerprint: 'route:checksum', revision: 2 },
    });
    assert.deepEqual(f.loaded, [alternate]);
    assert.deepEqual(f.fingerprinted, [alternate]);
    assert.deepEqual(f.discovered, [alternate]);
    assert.equal(f.record.metaMetadata.form, 'stored');
    const grant = await readRouteForm(sessionId, actor.username, oid, { fingerprint: 'route:checksum' }, f.store);
    assert.equal(grant?.formName, alternate);
    assert.equal(grant?.storedForm, 'stored');
    assert.equal((await f.load()).status, 200);
    assert.equal(f.grants.size, 2);
  });

  it('keeps the canonical editor independent of query hints and active alternate forms', async () => {
    const f = fixture();
    await f.open(false);
    assert.equal(f.grants.size, 0);
    assert.equal((await f.load()).status, 409);
    await f.open();
    const response = await f.load({ formName: 'stored' });
    assert.partialDeepStrictEqual(response.body as object, {
      meta: { formName: 'stored', formFingerprint: 'checksum' },
    });
    assert.deepEqual(f.discovered, [undefined]);
    assert.deepEqual(f.loaded, ['stored']);
    assert.equal(f.grants.size, 1);
  });

  it('requires an edit grant for this actor, session and current record stage before loading the form', async () => {
    const f = fixture();
    await f.open();
    for (const response of [
      await f.load({ edit: 'false' }),
      await f.load({ sessionId }, 'different-session'),
      await f.load({}, sessionId, 'another-editor'),
      await f.load({ formName: 'different-form' }),
    ]) {
      assert.equal(response.status, 409);
      assert.deepEqual(response.body, { errors: [{ code: 'form-definition-changed' }], meta: {} });
    }
    f.record.workflow.stage = 'review';
    assert.equal((await f.load()).status, 409);
    assert.deepEqual(f.loaded, []);
  });

  it('rechecks transition roles on every delivery and declines new grants after a policy change', async () => {
    const f = fixture();
    await f.open();
    f.step.config.authorization.transitionRoles = ['Reviewer'];
    assert.equal((await f.load()).status, 409);
    assert.equal((await f.open())?.status, 409);
    assert.deepEqual(f.loaded, []);
    assert.equal(f.grants.size, 1);
  });

  it('enforces ordinary edit access before reading a grant', async () => {
    const f = fixture();
    await f.open();
    f.input.delivery.canEdit = async () => false;
    f.store.get = async () => assert.fail('store read before access check');
    assert.equal((await f.load()).status, 403);
  });

  it('does not deliver an alternate form when the grant cannot be read or saved', async () => {
    const f = fixture();
    await f.open();
    const unavailable = async () => {
      throw new Error('store unavailable');
    };
    f.store.put = unavailable;
    assert.equal((await f.load()).status, 500);
    f.store.get = unavailable;
    const response = await f.load();
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /store unavailable/);
  });
});
