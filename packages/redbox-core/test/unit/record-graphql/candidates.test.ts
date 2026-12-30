import assert from 'node:assert/strict';
import { of } from 'rxjs';
import { RecordTypeModel } from '../../../src/model/storage/RecordTypeModel.js';
import {
  configuredReadContracts,
  configuredReadContractsForType,
  UnknownReadWorkflowStageError,
  type ReadCatalogueSources,
} from '../../../src/record-catalogue/candidates.js';
import { gridCaller } from '../../fixtures/record-grid.fixtures.js';

function catalogue() {
  const brand = gridCaller.brand;
  const type = Object.assign(new RecordTypeModel(), { id: 'type-id', name: 'publication' });
  const form = {
    id: 'form-id',
    name: 'publication-form',
    branding: brand.id,
    configuration: { name: 'publication-form', componentDefinitions: [] },
  };
  const steps = [
    { name: 'submitted', hidden: false, starting: true, recordType: type, form, config: { form: form.name } },
    {
      name: 'private-step',
      hidden: true,
      starting: false,
      recordType: type,
      form,
      config: { form: form.name, workflow: { stage: 'hidden', stageLabel: 'Hidden stage' } },
    },
  ];
  let formLoads = 0;
  const sources: ReadCatalogueSources = {
    forms: {
      listForms: brandId => {
        assert.equal(brandId, brand.id);
        return of([form]);
      },
      getFormByName: (name, edit, id) => {
        assert.equal(id, brand.id);
        assert.equal(edit, false);
        assert.equal(name, form.name);
        formLoads++;
        return of(form);
      },
    },
    types: { get: () => of(type), getAll: () => of([type]) },
    workflows: {
      getAllForRecordTypeIncludingHidden: selected => {
        assert.equal(selected, type);
        return of(steps);
      },
    },
  };
  return { sources, brand, form, formLoads: () => formLoads };
}

describe('Configured catalogue sources', () => {
  it('includes hidden stages, uses the workflow stage over the step name and caches shared forms for one scan', async () => {
    const { sources, brand, formLoads } = catalogue();
    const global = await configuredReadContracts(sources, brand);
    assert.deepEqual(
      global.map(item => item.workflowStep),
      ['submitted', 'hidden']
    );
    const single = await configuredReadContractsForType(sources, brand, 'publication');
    assert.deepEqual(single, [global[1], global[0]]);
    assert.equal(formLoads(), 1);
    assert.deepEqual(await configuredReadContractsForType(sources, brand, 'publication', ['hidden']), [global[1]]);
    await assert.rejects(
      configuredReadContractsForType(sources, brand, 'publication', ['private-step']),
      UnknownReadWorkflowStageError
    );
  });

  it('refuses a form returned from another brand for either catalogue route', async () => {
    const { sources, brand, form } = catalogue();
    form.branding = 'another-brand';
    await assert.rejects(configuredReadContracts(sources, brand), /scope mismatch/);
    await assert.rejects(configuredReadContractsForType(sources, brand, 'publication'), /scope mismatch/);
  });
});
