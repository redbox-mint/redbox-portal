import assert from 'node:assert/strict';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import type { RecordAPIEndpoint, RecordFormConfig } from '../../src/config/record.config';
import type { FormAttributes } from '../../src/persistence/rows';
import { resolveRecordFormFingerprint as resolve } from '../../src/RecordFormFingerprint';
import { Services } from '../../src/services/RecordsService';

function fixture() {
  const record = {
    metaMetadata: { form: 'plan', brandId: 'demo', type: 'plan' },
    workflow: { stage: 'draft' },
    metadata: { title: 'Original' },
    actor: 'author',
  };
  const type = { name: 'plan' };
  const form: FormAttributes = {
    id: 'original', name: 'plan', branding: 'demo',
    configuration: { name: 'plan', componentDefinitions: [] },
  };
  const steps = [
    { name: 'draft', starting: true, config: { form: 'plan' } },
    { name: 'review', hidden: true, config: { form: 'review' } },
  ];
  const input = {
    loadForm: sinon.stub().resolves(form),
    loadWorkflowSteps: sinon.stub().resolves(steps),
  };
  return { record, type, form, steps, input };
}

describe('Record form fingerprint resolution', () => {
  it('recomputes the delivered digest after row replacement and actor or data changes', async () => {
    const { record, type, form, input } = fixture();
    const delivered = await resolve(input, record, type, form);
    assert.match(delivered ?? '', /^sha256:[0-9a-f]{64}$/);
    sinon.assert.notCalled(input.loadForm);
    input.loadForm.resolves({ ...form, id: 'replacement' });
    record.actor = 'reviewer';
    record.metadata.title = 'Changed';
    assert.equal(await resolve(input, record, type), delivered);
    sinon.assert.calledOnceWithExactly(input.loadForm, 'plan', 'demo');
    sinon.assert.alwaysCalledWithExactly(input.loadWorkflowSteps, type);
  });

  it('rejects incomplete identities and mismatched supplied forms before lookup', async () => {
    const { record, type, form, input } = fixture();
    for (const key of ['form', 'brandId']) {
      const metaMetadata = { ...record.metaMetadata, [key]: ' ' };
      assert.equal(await resolve(input, { metaMetadata }, type), undefined);
    }
    assert.equal(await resolve(input, record, type, { ...form, name: 'other' }), undefined);
    assert.equal(await resolve(input, record, type, { ...form, branding: 'other' }), undefined);
    sinon.assert.notCalled(input.loadForm);
    input.loadForm.resolves(null);
    assert.equal(await resolve(input, record, type), undefined);
    sinon.assert.notCalled(input.loadWorkflowSteps);
  });

  it('propagates lookup failures from either callback', async () => {
    const { record, type, form, input } = fixture();
    input.loadForm.rejects(new Error('form lookup'));
    input.loadWorkflowSteps.rejects(new Error('workflow lookup'));
    await assert.rejects(resolve(input, record, type), /form lookup/);
    await assert.rejects(resolve(input, record, type, form), /workflow lookup/);
  });

  it('infers the configuration type from metadata before falling back to the record type', async () => {
    const { record, type, form, input } = fixture();
    const baseline = await resolve(input, record, type);
    record.metaMetadata.type = 'custom';
    const inferred = await resolve(input, record, type);
    assert.notEqual(inferred, baseline);
    form.configuration!.type = 'custom';
    assert.equal(await resolve(input, record, type), inferred);
    delete form.configuration!.type;
    const metaMetadata = { form: 'plan', brandId: 'demo' };
    assert.equal(await resolve(input, { ...record, metaMetadata }, type), baseline);
  });

  it('sorts the workflow contract and binds hidden step configuration and current stage', async () => {
    const { record, type, steps, input } = fixture();
    const baseline = await resolve(input, record, type);
    steps.reverse();
    assert.equal(await resolve(input, record, type), baseline);
    steps[0].config.form = 'updated';
    const changed = await resolve(input, record, type);
    assert.notEqual(changed, baseline);
    record.workflow.stage = 'review';
    assert.notEqual(await resolve(input, record, type), changed);
  });

  it('rebinds only referenced relations when reusing cached display declarations', async () => {
    const { record, type, form, input } = fixture();
    form.configuration!.componentDefinitions.push({
      name: 'title', component: { class: 'SimpleInputComponent' }, relatedDisplay: { relationId: 'activities' },
    });
    const relation = {
      id: 'activities', localField: 'metadata.activities', foreignField: 'redboxOid',
      recordType: 'activity', resolution: { metadataFields: ['/title'] },
    };
    const digest = (...relatedTo: typeof relation[]) => resolve(input, record, { ...type, relatedTo });
    const baseline = await digest(relation);
    assert.equal(await digest(relation, { ...relation, id: 'unused' }), baseline);
    relation.resolution.metadataFields = ['/date'];
    assert.notEqual(await digest(relation), baseline);
    await assert.rejects(digest(), /missing/i);
    await assert.rejects(digest(relation, relation), /ambiguous/i);
  });

  it('forwards Sails edit mode, brand, hidden steps and current configuration', async () => {
    const { record, type, form, steps, input } = fixture();
    const service: Services.Records = Object.create(Services.Records.prototype);
    const getFormByName = sinon.stub().returns(of(form));
    const getAllForRecordTypeIncludingHidden = sinon.stub().returns(of(steps));
    const config = { reusableFormDefinitions: { extra: [] }, validators: { definitions: [{ name: 'rule' }] } };
    const globals = { FormsService: { getFormByName }, WorkflowStepsService: { getAllForRecordTypeIncludingHidden }, sails: { config } };
    const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      Object.assign(globalThis, globals);
      const expected = await resolve({
        ...input, reusableFormDefinitions: config.reusableFormDefinitions, validatorDefinitions: config.validators.definitions,
      }, record, type);
      assert.equal(await service.getRecordFormFingerprint(record, type, form), expected);
      sinon.assert.notCalled(getFormByName);
      assert.equal(await service.getRecordFormFingerprint(record, type), expected);
      sinon.assert.calledOnceWithExactly(getFormByName, 'plan', true, 'demo');
      sinon.assert.calledTwice(getAllForRecordTypeIncludingHidden);
      sinon.assert.alwaysCalledWithExactly(getAllForRecordTypeIncludingHidden, type);
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  it('accepts both endpoint cases and an optional numeric SVG limit', () => {
    const methods: RecordAPIEndpoint['method'][] = ['get', 'post', 'put', 'patch', 'delete', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
    const form: RecordFormConfig = { htmlSanitizationMode: 'reject', returnMetadataOnSave: true };
    assert.equal(form.svgMaxBytes, undefined);
    form.svgMaxBytes = 1024;
    assert.deepEqual(methods.slice(5), methods.slice(0, 5).map(method => method.toUpperCase()));
  });
});
