import assert from 'node:assert/strict';
import { of } from 'rxjs';
import type { FormGenerationInput } from '../../../src/forms/FormGeneration.js';
import { getForm, type FormDeliveryInput } from '../../../src/http/actions/formDelivery.js';
import { executeReferenceRead, type ReferenceRequest } from '../../../src/http/actions/reference.js';
import { GenerationError } from '../../../src/model/generation/errors.js';
import type { RecordModel } from '../../../src/model/storage/RecordModel.js';
import { RecordTypeModel } from '../../../src/model/storage/RecordTypeModel.js';

const actor = { id: 'user', username: 'reader', roles: [{ id: 'role', brandId: 'brand', name: 'Researcher' }] };
const context = { actor, brand: { id: 'brand', name: 'default' }, portal: 'rdmp' };
const expectedActor = {
  brandId: 'brand',
  branding: 'default',
  portal: 'rdmp',
  userId: 'user',
  username: 'reader',
  roles: ['Researcher'],
};
const draft = { name: 'dataset-draft', type: 'dataset', componentDefinitions: [] };
const form = { id: 'form', name: draft.name, branding: 'brand', configuration: draft };
const session = {
  runId: 'run',
  bindingKey: 'binding',
  autoOpen: true,
  initialValues: [{ metadataPointer: '/source', value: 'oid' }],
};
const launches = [{ bindingKey: 'binding', sourcePointer: '/source' }];
const action = {
  kind: 'generation.launch' as const,
  id: 'action',
  labelKey: 'launch',
  bindingKey: 'binding',
  order: 1,
};

function fixture(enabled = true) {
  const calls: unknown[] = [];
  const warnings: string[] = [];
  const bindings: ReturnType<FormGenerationInput['bindings']> = {
    async resolveActions({ actor, record, formName, mode }) {
      calls.push(['actions', actor, record.redboxOid, formName, mode]);
      return [action];
    },
    async resolveTargetSession(...args) {
      calls.push(['session', ...args]);
      return session;
    },
    async resolveCreateLaunches(...args) {
      calls.push(['launches', ...args]);
      return launches;
    },
  };
  const input: FormDeliveryInput = {
    contextVariables: { evaluateContextVariables: () => ({}) },
    delivery: {
      generation: enabled ? { bindings: () => bindings, warn: event => warnings.push(event) } : undefined,
      forms: {
        getFormByStartingWorkflowStep: () => of(form),
        getForm: async () => form,
        buildClientFormConfig: async () => ({ ...draft, accept: async () => {} }),
        discoverValidationOperations: async () => [],
      },
      recordTypes: { get: () => of(new RecordTypeModel()) },
      workflowSteps: { getFirst: () => of(null) },
      prehydrate: { build: async () => undefined },
      loadRecord: async oid =>
        ({
          redboxOid: oid,
          metaMetadata: { brandId: 'brand', type: draft.type, form: draft.name },
          revision: 2,
        }) as RecordModel,
      canEdit: async () => true,
      canView: async () => true,
      fingerprint: async () => 'checksum',
    },
  };
  const open = (query: Record<string, unknown> = {}, oid?: string) => {
    const request: ReferenceRequest = {
      context,
      params: { name: 'untrusted', oid },
      query: { edit: 'true', apiVersion: '2.0', roles: ['Admin'], ...query },
    };
    return executeReferenceRead(request, {}, () => getForm(input, request));
  };
  return { open, calls, warnings, bindings, input };
}

describe('Record form generation metadata', () => {
  it('authorizes the target session before returning launch choices for the resolved draft', async () => {
    const f = fixture();
    const result = await f.open({ generationRunId: ' run ', formName: 'untrusted' });
    assert.equal(result.status, 200);
    assert.deepEqual(f.calls, [
      ['session', expectedActor, 'run', draft.type, draft.name],
      ['launches', expectedActor, draft.type, draft.name],
    ]);
    assert.partialDeepStrictEqual(result.body as object, {
      meta: {
        generationEnabled: true,
        generationSession: session,
        generationLaunches: launches,
        formFingerprint: 'checksum',
      },
    });
  });

  it('allows an ordinary create launch and limits read-only targets to the requested session', async () => {
    const f = fixture();
    const ordinary = await f.open({ generationRunId: '  ' });
    assert.partialDeepStrictEqual(ordinary.body as object, { meta: { generationLaunches: launches } });
    assert.doesNotMatch(ordinary.json!, /generationSession/);
    const view = await f.open({ edit: 'false', generationRunId: 'run' });
    assert.partialDeepStrictEqual(view.body as object, { meta: { generationSession: session } });
    assert.doesNotMatch(view.json!, /generationLaunches/);
    assert.deepEqual(f.calls, [
      ['launches', expectedActor, draft.type, draft.name],
      ['session', expectedActor, 'run', draft.type, draft.name],
    ]);
  });

  for (const mode of ['edit', 'view']) {
    it(`resolves only authorized source actions in ${mode} mode`, async () => {
      const f = fixture();
      const query = { edit: String(mode === 'edit') };
      const result = await f.open(query, 'source');
      assert.partialDeepStrictEqual(result.body as object, { meta: { runtimeActions: [action], revision: 2 } });
      assert.deepEqual(f.calls, [['actions', expectedActor, 'source', draft.name, mode]]);
      f.input.delivery.canEdit = f.input.delivery.canView = async () => false;
      assert.equal((await f.open(query, 'source')).status, 403);
      assert.equal(f.calls.length, 1);
    });
  }

  it('does not require generation when disabled and leaves legacy form data unwrapped', async () => {
    const f = fixture(false);
    assert.partialDeepStrictEqual((await f.open()).body as object, { meta: { generationEnabled: false } });
    assert.deepEqual(JSON.parse((await f.open({ apiVersion: '1.0' })).json!), draft);
    assert.deepEqual(f.calls, []);
  });

  it('keeps ordinary forms available during an outage but fails an explicit run without leaking partial metadata', async () => {
    const f = fixture();
    const unavailable = async () => {
      throw new Error('Private storage failure');
    };
    f.bindings.resolveCreateLaunches = f.bindings.resolveActions = unavailable;
    for (const oid of [undefined, 'source']) {
      const result = await f.open({}, oid);
      assert.equal(result.status, 200);
      assert.partialDeepStrictEqual(result.body as object, { meta: { generationEnabled: false } });
      assert.doesNotMatch(result.json!, /Private|generationLaunches|runtimeActions/);
    }
    assert.deepEqual(f.warnings, ['record_generation_metadata_unavailable', 'record_generation_metadata_unavailable']);
    const strict = await f.open({ generationRunId: 'run' });
    assert.equal(strict.status, 500);
    assert.doesNotMatch(strict.json!, /Private|generationSession|generationLaunches|dataset/);
  });

  it('preserves safe run denial responses for both API versions and skips launch discovery', async () => {
    const f = fixture();
    const error = new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Private failure');
    f.bindings.resolveTargetSession = async () => {
      throw error;
    };
    const result = await f.open({ generationRunId: 'missing' });
    assert.equal(result.status, 404);
    assert.deepEqual(result.body, {
      errors: [{ code: error.code, detail: 'generation-error-generation-action-not-available' }],
      meta: {},
    });
    const legacy = await f.open({ apiVersion: '1.0', generationRunId: 'missing' });
    assert.equal(legacy.status, 404);
    assert.deepEqual(legacy.body, { error: error.toSafeJSON() });
    assert.deepEqual(f.calls, []);
  });

  it('rejects a repeated run parameter before form delivery', async () => {
    const f = fixture();
    assert.equal((await f.open({ generationRunId: ['a', 'b'] })).status, 400);
    assert.deepEqual(f.calls, []);
  });
});
