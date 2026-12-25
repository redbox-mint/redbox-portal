import assert from 'node:assert/strict';
import { stub } from 'sinon';
import { createRecordValidationFixture, validationForm } from '../fixtures/record-validation.fixtures';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { loadPortalConfiguration } from '../../src/configuration/portal';
import type { DomSanitizerInput } from '../../src/forms/DomSanitizer';
import { portalReferencePlan } from '../../src/application/portal/reference';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import { cleanupPersistence, initializeOwnedPersistence } from '../../src/persistence/runtime';

async function fixture(refresh: boolean) {
  const log = { ...nothingLogger, warn: stub() };
  const owner = { config: {}, log };
  type Inputs = Parameters<typeof portalReferencePlan>;
  const defaults = await loadPortalConfiguration({
    env: { REDBOX_SESSION_SECRET: 'synthetic-portal-startup-session-secret-over-32-characters' },
    argv: [],
  });
  const config = {
    ...defaults,
    appmode: { ...defaults.appmode, refreshConfiguredDefinitions: refresh },
  } satisfies Inputs[1];
  const plan = portalReferencePlan(owner, config, log, {} as Inputs[3]);
  return { owner, plan, log, config };
}

describe('portal reference startup', () => {
  for (const scenario of ['refresh', 'off', 'empty', 'invalid', 'failure']) {
    it('runs persisted workflow bindings before named queries: ' + scenario, async () => {
      const { owner, plan } = await fixture(scenario !== 'off');
      const events: string[] = [];
      const types = scenario === 'empty' ? [] : [{ id: 'a' }, { id: 'b' }];
      const repository = {
        recordTypes: { listForBrand: async (brand: string) => {
          assert.equal(brand, 'brand');
          return types;
        } },
        workflows: { listForRecordType: async (id: string, hidden: boolean) => {
          assert.equal(hidden, true);
          events.push('read-' + id);
          const form = scenario === 'invalid' && id === 'b' ? ' ' : 'form-' + id;
          return [{ id, starting: id === 'a', hidden: id === 'b', config: { form } }];
        } },
      };
      const brand = { id: 'brand' };
      stub(plan.branding, 'get').returns({ getDefault: () => brand } as unknown as ReturnType<typeof plan.branding.get>);
      const workflows = { bootstrap: async (rows: unknown) => {
        assert.deepEqual(rows, types);
        events.push('workflows');
        return [];
      } };
      stub(plan.workflows, 'get').returns(workflows as unknown as ReturnType<typeof plan.workflows.get>);
      const forms = {
        bootstrapConfiguredForms: async (id: string, names: string[]) => {
          assert.equal(id, brand.id);
          assert.deepEqual(names, types.map(type => 'form-' + type.id));
          events.push('configured');
          if (scenario === 'failure') throw new Error('configured failure');
        },
        bootstrap: async (step: { id: string }, id: string) => {
          assert.equal(id, brand.id);
          assert.deepEqual(step, { id: step.id, starting: step.id === 'a', config: { form: 'form-' + step.id } });
          events.push('linked-' + step.id);
        },
      };
      stub(plan.forms, 'get').returns(forms as unknown as ReturnType<typeof plan.forms.get>);
      const queries = { bootstrapData: async () => { events.push('queries'); } };
      stub(plan.queries, 'get').returns(queries as unknown as ReturnType<typeof plan.queries.get>);
      initializeOwnedPersistence(owner);
      try {
        await definePersistenceGroup('reference', async () => repository).initializeOwned(owner);
        const run = async () => {
          for (const work of plan.bootstrap)
            if (work.name === 'workflows-and-forms' || work.name === 'named-queries') await work.run();
        };
        if (scenario === 'invalid') await assert.rejects(run(), /no form binding/);
        else if (scenario === 'failure') await assert.rejects(run(), /configured failure/);
        else await run();
        const expected = ['workflows', ...types.map(type => 'read-' + type.id)];
        if (scenario !== 'invalid' && scenario !== 'off') expected.push('configured');
        if (scenario !== 'invalid' && scenario !== 'failure')
          expected.push(...types.map(type => 'linked-' + type.id), 'queries');
        assert.deepEqual(events, expected);
      } finally {
        await cleanupPersistence(owner);
      }
    });
  }

  it('validates selected checkbox details through the candidate brand vocabulary on draft and activation', async () => {
    const { owner, plan } = await fixture(false);
    assert(plan.validation.declaration.requires?.includes('vocabulary'));
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        draft: { description: 'draft', initialMembership: 'none' },
        active: { description: 'active', initialMembership: 'none' },
      },
      validationOperations: {
        draft: { enabledValidationGroups: ['draft'] },
        activate: { enabledValidationGroups: ['active'] },
      },
      componentDefinitions: [{
        name: 'title', component: { class: 'SimpleInputComponent' },
        model: { class: 'SimpleInputModel', config: {
          validators: [{ class: 'required', groups: { include: ['draft'] } }],
        } },
      }, {
        name: 'digitalFormatEstimates',
        component: { class: 'CheckboxWithDetailsComponent', config: {
          vocabRef: 'formats',
          detailFields: [{
            name: 'volume', component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: {
              validators: [{ class: 'required', groups: { include: ['active'] } }],
            } },
          }],
        } },
        model: { class: 'CheckboxWithDetailsModel', config: {
          validators: [{ class: 'required', groups: { include: ['active'] } }],
        } },
      }],
    });
    const { request, dependencies } = createRecordValidationFixture({ form });
    const getVocabulary = stub().resolves({ id: 'formats-id' });
    const repository = {
      getVocabulary, countEntries: async () => 1,
      listEntries: async () => [{ value: 'image', label: 'Images' }],
    };
    stub(plan.branding, 'get').returns({
      getBrand: () => undefined,
      getDefault: () => ({ id: 'other-brand', name: 'other' }),
    } as unknown as ReturnType<typeof plan.branding.get>);
    const declaration = plan.validation.declaration;
    const validation: typeof declaration = {
      ...declaration,
      create: input => declaration.create({
        ...input,
        readers: dependencies,
        config: { ...input.config, recordValidation: { mode: 'enforce', timeoutMs: 5000 } },
      }),
    };
    initializeOwnedPersistence(owner);
    try {
      await definePersistenceGroup('vocabulary', async () => repository).initializeOwned(owner);
      const vocabulary = plan.vocabulary.bind({ provider: 'core', declaration: plan.vocabulary.declaration })();
      try {
        await vocabulary.initialize();
        const module = plan.validation.bind({ provider: 'core', declaration: validation })();
        try {
          await module.initialize();
          for (const [operation, volume] of [['draft', '2 TB'], ['activate', '2 TB'], ['activate', '']] as const) {
            getVocabulary.resetHistory();
            const result = await plan.validation.get().resolve({
              ...request, writeKind: 'create', validationOperation: operation,
              candidate: { ...request.candidate, metadata: {
                title: 'Selected formats', digitalFormatEstimates: [{ value: 'image', details: volume ? { volume } : {} }],
              } },
            });
            assert.equal(result.status, 'resolved');
            assert.equal(result.shouldBlock, volume === '');
            assert.equal(getVocabulary.callCount, 1);
            assert.deepEqual(getVocabulary.firstCall.args[0], { branding: 'brand-1', slug: 'formats' });
            if (result.status === 'resolved' && !volume)
              assert.deepEqual(result.blockingErrors.map(error => error.field), ['volume']);
          }
        } finally {
          await module.close();
        }
      } finally {
        await vocabulary.close();
      }
    } finally {
      await cleanupPersistence(owner);
    }
  });

  for (const fail of [false, true]) {
    it('warms the selected sanitizer and permits lazy retry on failure=' + fail, async () => {
      const { plan, log, config } = await fixture(false);
      const freshPurifier = stub().returns({});
      if (fail) freshPurifier.onFirstCall().throws(new Error('private failure'));
      const input = { config, log, freshPurifier } satisfies DomSanitizerInput;
      const resource = plan.sanitizer.declaration.create(input);
      try {
        await resource.initialize();
        assert.equal(freshPurifier.callCount, 1);
        assert.equal(resource.value.getSanitizerState(), fail ? 'cold' : 'warm');
        assert.equal(log.warn.callCount, fail ? 1 : 0);
        assert(!JSON.stringify(log.warn.args).includes('private failure'));
        resource.value.getPurifier();
        assert.equal(freshPurifier.callCount, fail ? 2 : 1);
      } finally {
        await resource.close();
      }
      assert.equal(resource.value.getSanitizerState(), 'cold');
    });
  }
});
