import { configuredRecordSchemaContributorRegistry as registry } from '../../src/record-catalogue/contributor-state';
import { createCoreRecordContractContributors, recordContractContributorDiscoveryState as discovery,
  RECORD_CONTRACT_REGISTRATION_CODES } from '../../src/record-contract';
import assert from 'node:assert/strict';
import { of, throwError } from 'rxjs';
import { buildRecordRelationId } from '../../src/config/recordtype.config';
import type { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import type { RelatedRecordFormsInput } from '../../src/related-records/providers';
import { getEffectiveRelatedClientForm } from '../../src/related-records/effective-form';
import { projectRelatedSource } from '../../src/related-records/source-projection';
import { UnsupportedCalculatedSource } from '../../src/related-records/resolver';
import {
  assertRelatedDisplayBatchAllowed,
  loadRelatedDisplayContract,
  normalizeDisplayWrites,
} from '../../src/related-records/normalize-display-writes';
import { createRelatedRecordsFixtures } from '../fixtures/related-records.fixtures';

function fixture(tag = 'primary', edit = false) {
  const record = createRelatedRecordsFixtures().root as RecordModel;
  const brand = Object.assign(new BrandingModel(), { id: record.metaMetadata.brandId, name: tag });
  const user = new UserModel();
  user.roles = [Object.assign(new RoleModel(), { branding: brand, name: 'reader' }),
    Object.assign(new RoleModel(), { name: 'foreign' })];
  const relation = {
    id: 'activity', recordType: 'activity', localField: 'metadata.primaryActivity',
    foreignField: 'redboxOid', resolution: { metadataFields: ['/title'] },
  };
  const type = { name: record.metaMetadata.type, relatedTo: [relation] };
  const configuration: FormConfigFrame = {
    name: tag, type: type.name,
    componentDefinitions: [{
      name: 'copy', component: { class: 'SimpleInputComponent' }, relatedDisplay: { relationId: relation.id },
    }],
  };
  const calls: [string, boolean, string][] = [];
  const reads = { definitions: 0, configuration: 0 };
  const definitions = {};
  const input: RelatedRecordFormsInput = {
    config: {
      get reusableFormDefinitions() { reads.definitions++; return definitions; },
      recordtype: { [type.name]: type },
    },
    forms: {
      getFormByName(name, lookupEdit, id) {
        assert.equal(this, input.forms);
        calls.push([name, lookupEdit, id]);
        return of({ get configuration() { reads.configuration++; return configuration; } });
      },
      async buildClientFormConfig(form, mode, roles, metadata, defs, site, variables, access, preserve, suppress) {
        assert.equal(this, input.forms);
        assert.equal(form, configuration);
        assert.equal(mode, edit ? 'edit' : 'view');
        assert.deepEqual(roles, ['reader']);
        assert.equal(metadata, record.metadata);
        assert.equal(defs, definitions);
        assert.equal(site, tag);
        assert.deepEqual(variables, { tag });
        assert.equal(access.record, record);
        assert.equal(access.user, user);
        assert.equal(access.brand, brand);
        assert.equal(preserve, false);
        assert.equal(suppress, true);
        return form;
      },
    },
    evaluateContextVariables(req, row) {
      assert.equal(this, input);
      assert.equal(req.user, user);
      assert.equal(row, record);
      return { tag };
    },
    recordTypes: { get() { assert.equal(this, input.recordTypes); return of(type); } },
    workflows: {
      getAllForRecordType(found) {
        assert.equal(this, input.workflows);
        assert.equal(found, type);
        return of([{ config: { form: 'workflow' } }]);
      },
    },
    branding: { getDefault() { return brand; } },
    consistency: {
      async projectMetadataClientFormConfig(metadata, form, mode, defs) {
        assert.equal(this, input.consistency);
        assert.equal(metadata, record.metadata);
        assert.equal(form, configuration);
        assert.equal(defs, definitions);
        return { tag, mode };
      },
    },
  };
  const project = (audience: 'browser' | 'api' = 'browser', field = '/title') =>
    projectRelatedSource(record, [field], { brand, user, audience }, {
      hasEditAccess(b, u, roles, row) {
        assert.equal(b, brand);
        assert.equal(u, user);
        assert.equal(roles, user.roles);
        assert.equal(row, record);
        return edit;
      },
    }, input);
  return { project, input, calls, reads, record, brand, user, type, relation, configuration };
}

describe('related form providers', () => {
  it('keeps simultaneous browser projections isolated and uses edit access only for the effective lookup', async () => {
    const a = fixture('first'), b = fixture('second', true);
    assert.deepEqual(await Promise.all([a.project(), b.project()]), [
      { tag: 'first', mode: 'view' }, { tag: 'second', mode: 'edit' },
    ]);
    assert.deepEqual(a.calls.map(call => call[1]), [true, false]);
    assert.deepEqual(b.calls.map(call => call[1]), [true, true]);
    assert.deepEqual(a.reads, { definitions: 1, configuration: 2 });
  });

  it('reads fresh definitions and dispatches to the current projection method on the next call', async () => {
    const f = fixture();
    await f.project();
    f.input.consistency.projectMetadataClientFormConfig = async () => ({ replaced: true });
    assert.deepEqual(await f.project(), { replaced: true });
    assert.equal(f.reads.definitions, 2);
  });

  it('passes the original controller request and keeps lookup mode independent of presentation', async () => {
    const f = fixture();
    const req = { user: f.user, session: {}, headers: {}, param: () => undefined };
    f.input.evaluateContextVariables = request => {
      assert.equal(request, req);
      return { tag: f.brand.name };
    };
    await getEffectiveRelatedClientForm(req, f.brand, f.record, 'entry', true, 'view', true, f.input);
    assert.deepEqual(f.calls, [['entry', true, f.brand.id]]);
  });

  it('checks calculated source declarations without constructing a backend client form', async () => {
    const f = fixture();
    assert.equal(await f.project('api'), f.record.metadata);
    assert.equal(f.reads.configuration, 1);
    await assert.rejects(f.project('api', '/copy/child'), UnsupportedCalculatedSource);
    await assert.rejects(f.project('browser', '/copy'), UnsupportedCalculatedSource);
    assert.equal(f.calls.length, 3);
  });

  it('leaves imported and generated view-only metadata untouched', async () => {
    const f = fixture();
    for (const form of ['', 'generated-view-only']) {
      f.record.metaMetadata.form = form;
      assert.equal(await f.project(), f.record.metadata);
    }
    assert.equal(f.calls.length, 0);
  });

  it('fingerprints the same configuration it compiles and rebinds cached declarations', async () => {
    const f = fixture('changing-provider');
    let reads = 0;
    const source = {
      id: '1', branding: f.brand.id, name: 'changing-provider',
      get configuration() { return ++reads === 1 ? f.configuration : { name: 'empty', componentDefinitions: [] }; },
    };
    const contract = await loadRelatedDisplayContract(f.type, f.brand.id, source.name, source, f.input);
    assert.equal(reads, 1);
    assert.equal(f.calls.length, 0);
    assert.equal(contract?.displayTargets[0].metadataPointer, '/copy');
    assert.throws(() => normalizeDisplayWrites({
      metadata: f.record.metadata, input: { copy: 'changed' }, contract,
    }), /related-display-field-not-writable/);
    f.relation.localField = 'metadata.other';
    const next = await loadRelatedDisplayContract(f.type, f.brand.id, source.name, undefined, f.input);
    assert.deepEqual(next?.relations[0].referenceTokens, ['other']);
  });

  it('checks workflow and additional row forms per brand before allowing a batch', async () => {
    const f = fixture();
    const row = (brandId: string) => ({ metaMetadata: { ...f.record.metaMetadata, brandId }, metadata: {} });
    await assertRelatedDisplayBatchAllowed([row('A'), row('A'), row('B')], undefined, f.input);
    assert.deepEqual(f.calls, ['A', 'B'].flatMap(id =>
      [['workflow', true, id], [f.record.metaMetadata.form, true, id]]));
    await assert.rejects(assertRelatedDisplayBatchAllowed(f.type.name, [f.record], f.input),
      { code: 'related-display-batch-not-supported' });
  });

  it('fails closed for configured missing types and propagates workflow failures', async () => {
    const f = fixture();
    const failure = new Error('workflow unavailable');
    f.input.workflows.getAllForRecordType = () => throwError(() => failure);
    await assert.rejects(assertRelatedDisplayBatchAllowed([f.record], undefined, f.input), error => error === failure);
    f.input.recordTypes.get = () => of(null);
    await assert.rejects(assertRelatedDisplayBatchAllowed([f.record], undefined, f.input),
      { code: 'related-display-contract-invalid' });
  });

  it('uses live owned forms and checks configured types even before type lookup is available', async () => {
    const f = fixture();
    f.input.recordTypes.get = () => of(null);
    await assert.rejects(assertRelatedDisplayBatchAllowed([f.record], undefined, f.input),
      { code: 'related-display-contract-invalid' });
    const load = () => loadRelatedDisplayContract(f.type, f.brand.id, 'entry', undefined, f.input);
    assert.equal((await load())?.displayTargets[0].metadataPointer, '/copy');
    f.input.forms.getFormByName = () => of(null);
    await assert.rejects(load(), { code: 'related-display-contract-invalid' });
  });
});

describe('related form declaration and batch selection consistency', () => {
  for (const populated of [true, false]) {
    it(`distinguishes same-name accessor forms with the populated form ${populated ? 'first' : 'last'}`, async () => {
      const f = fixture(`same-name-${populated}`);
      const components = f.configuration.componentDefinitions;
      for (const active of [populated, !populated]) {
        let reads = 0;
        const configuration = {
          ...f.configuration,
          get componentDefinitions() { return ++reads === 1 && active ? components : []; },
        };
        const source = { id: '1', branding: f.brand.id, name: configuration.name, configuration };
        const result = await loadRelatedDisplayContract(f.type, f.brand.id, source.name, source, f.input);
        assert.equal(result?.displayTargets[0].metadataPointer, active ? '/copy' : undefined);
        assert.equal(reads, 1);
      }
    });
  }

  it('captures canonical declarations before a type lookup changes the form', async () => {
    const f = fixture();
    f.input.recordTypes.get = () => {
      f.configuration.componentDefinitions = [];
      return of(f.type);
    };
    await assert.rejects(f.project('api', '/copy'), UnsupportedCalculatedSource);
  });

  for (const kind of ['inherited', 'hidden']) {
    it(`reads frozen ${kind} declarations once per lookup without replacing the effective client form`, async () => {
      const f = fixture(kind);
      const components = f.configuration.componentDefinitions;
      let reads = 0;
      const descriptor = { get() { reads++; return components; }, configurable: true };
      if (kind === 'inherited') {
        Reflect.deleteProperty(f.configuration, 'componentDefinitions');
        Object.setPrototypeOf(f.configuration, Object.defineProperty({}, 'componentDefinitions', descriptor));
      } else {
        Object.defineProperty(f.configuration, 'componentDefinitions', { ...descriptor, enumerable: false });
      }
      Object.freeze(f.configuration);
      const contract = await loadRelatedDisplayContract(f.type, f.brand.id, kind, undefined, f.input);
      assert.equal(contract?.displayTargets[0].metadataPointer, '/copy');
      await assert.rejects(f.project('api', '/copy'), UnsupportedCalculatedSource);
      assert.deepEqual(await f.project(), { tag: kind, mode: 'view' });
      assert.equal(reads, 3);
    });
  }

  for (const typed of [false, true]) {
    it(`captures mixed row selections before providers run with ${typed ? 'explicit' : 'row'} type`, async () => {
      const f = fixture();
      const generated = 'generated-view-only';
      let defaults = 0, types = 0, forms = 0;
      const first = { metaMetadata: { brandId: 'A', form: generated, type: f.type.name }, metadata: {} };
      const second = {
        metaMetadata: {
          get type() { return ++types === 1 ? f.type.name : 'other'; },
          get form() { return ++forms === 1 ? 'entry' : generated; },
        },
        metadata: f.record.metadata,
      };
      f.input.branding.getDefault = () => ({ id: ++defaults === 1 ? 'B' : 'A' });
      f.input.recordTypes.get = () => {
        assert.deepEqual([defaults, types, forms], [1, typed ? 0 : 1, 1]);
        return of(f.type);
      };
      f.input.workflows.getAllForRecordType = () => of([{ config: { form: generated } }]);
      const rows = [first, second];
      await assert.rejects(typed
        ? assertRelatedDisplayBatchAllowed(f.type.name, rows, f.input)
        : assertRelatedDisplayBatchAllowed(rows, undefined, f.input),
      { code: 'related-display-batch-not-supported' });
      assert.deepEqual(f.calls, [['entry', true, 'B']]);
      assert.deepEqual([defaults, types, forms], [1, typed ? 0 : 1, 1]);
    });
  }

  it('skips missing types before requesting a default brand or reading a form', async () => {
    const f = fixture();
    f.input.branding.getDefault = () => assert.fail('unused default brand');
    const row = { metaMetadata: { get form() { return assert.fail('unused form'); } } };
    await assertRelatedDisplayBatchAllowed([row], undefined, f.input);
    assert.equal(f.calls.length, 0);
  });
});

describe('related form model properties', () => {
  for (const kind of ['inherited', 'hidden', 'enumerable']) {
    it(`binds generated relation IDs using the original ${kind} type getter`, async () => {
      const f = fixture(kind);
      Reflect.deleteProperty(f.relation, 'id');
      const relationId = buildRecordRelationId(f.type.name, f.relation);
      let typeReads = 0, componentReads = 0;
      class ApplicationForm {
        #type = f.type.name;
        #components: FormConfigFrame['componentDefinitions'] = [{
          name: 'copy', component: { class: 'SimpleInputComponent' }, relatedDisplay: { relationId },
        }];
        name = kind;
        get type() { typeReads++; return this.#type; }
        get componentDefinitions() { componentReads++; return this.#components; }
      }
      const model = new ApplicationForm();
      if (kind !== 'inherited') {
        Object.defineProperty(model, 'type', {
          ...Object.getOwnPropertyDescriptor(ApplicationForm.prototype, 'type'),
          enumerable: kind === 'enumerable',
        });
      }
      const configuration = Object.freeze(model);
      f.input.forms.getFormByName = () => of({ configuration });
      assert.equal(await f.project('api'), f.record.metadata);
      await assert.rejects(f.project('api', '/copy'), UnsupportedCalculatedSource);
      const contract = await loadRelatedDisplayContract(f.type, f.brand.id, kind, undefined, f.input);
      assert.equal(contract?.displayTargets[0].relationId, relationId);
      assert.deepEqual([typeReads, componentReads], [3, 3]);
    });
  }

  for (const key of ['domId', 'editCssClasses', 'validators']) {
    it(`leaves the ${key} accessor unused during projection and display loading`, async () => {
      const f = fixture(key);
      Object.defineProperty(f.configuration, key, {
        enumerable: true,
        get() { throw new Error(`unexpected read of ${key}`); },
      });
      Object.freeze(f.configuration);
      assert.equal(await f.project('api'), f.record.metadata);
      const contract = await loadRelatedDisplayContract(f.type, f.brand.id, key, undefined, f.input);
      assert.equal(contract?.displayTargets[0].metadataPointer, '/copy');
    });
  }

  it('keeps unrelated enumerable data within the form fingerprint budget', async () => {
    const f = fixture('large');
    f.configuration.domId = 'x'.repeat(1_048_576);
    await assert.rejects(loadRelatedDisplayContract(f.type, f.brand.id, 'large', undefined, f.input),
      { code: 'related-display-contract-invalid' });
  });
});

describe('owned catalogue contributor identity', () => {
  it('isolates A/B/A and rejects incomplete discovery without poisoning valid states', () => {
    const registrations = createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' as const }));
    const a = discovery(registrations);
    const b = discovery(registrations);
    const first = registry(a);
    assert.ok(first);
    const second = registry(b);
    assert.ok(second);
    assert.notEqual(first, second);
    assert.equal(registry(a), first);
    assert.equal(registry(undefined), undefined);
    assert.equal(registry(discovery([])), undefined);
    assert.equal(registry(discovery(registrations, [
      { code: RECORD_CONTRACT_REGISTRATION_CODES.INVALID_KEY, key: 'invalid', detail: 'Rejected key' },
    ])), undefined);
    assert.equal(registry(a), first);
    assert.equal(registry(b), second);
  });
});
