import assert from 'node:assert/strict';
import { of } from 'rxjs';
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
      context: { actor: { roles: [{ name: 'Researcher' }] }, brand: { id: 'brand', name: 'default' } },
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
