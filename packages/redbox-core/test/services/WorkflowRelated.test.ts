import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import { RBValidationError } from '../../src/model/RBValidationError';
import { Services } from '../../src/records/WorkflowTriggers';
import { createSinonStubLogger } from '../logger.test';
import { captureGlobals, cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';

const link = {
  field: 'metadata.parentOid', recordType: 'plan', requiredErrorCode: '@required',
  errorCode: '@denied', skipIfUnchanged: true,
};
const actor = { roles: [{ name: 'editor' }] };
const child = () => ({
  redboxOid: 'child', metaMetadata: { brandId: 'local', type: 'workspace' },
  metadata: { parentOid: 'parent' },
});
const denied = (e: unknown) => e instanceof RBValidationError && e.problemKind === 'authorization';

for (const mode of ['host', 'owned']) {
  describe(`Related record access (${mode})`, () => {
    let service: Pick<Services.Trigger, 'requireRelatedRecordEditAccess' | 'hydrateFromRelatedRecord' |
      'validateRelatedRecordAccess' | 'runHooksSync'>;
    let restore: () => void;
    let providers: object;
    const recordsKey = mode === 'host' ? 'RecordsService' : 'records';
    let records: { getMeta: sinon.SinonStub; hasEditAccess?: sinon.SinonStub; hasViewAccess?: sinon.SinonStub };
    let view: sinon.SinonStub, edit: sinon.SinonStub;
    let parent: { redboxOid: string; metaMetadata: { brandId: string; type: string }; metadata: object };
    let brand: { id: string };
    let operations: Record<string, unknown>;

    beforeEach(() => {
      operations = {};
      brand = { id: 'local' };
      parent = { redboxOid: 'parent', metaMetadata: { brandId: 'local', type: 'plan' },
        metadata: { items: [{ 'a.b': ' title ' }], contact: { name: 'person' } } };
      view = sinon.stub().returns(true);
      edit = sinon.stub().returns(true);
      records = { getMeta: sinon.stub().resolves(parent), hasViewAccess: view, hasEditAccess: edit };
      const translation = {
        prefix: 'translated ',
        t(key: string) { return this.prefix + key; },
        tInter(key: string) { return this.t(key); },
      };
      const lookup = sinon.stub().withArgs('local').returns(brand);
      const defaultPortal = 'custom portal';
      if (mode === 'host') {
        restore = captureGlobals('RecordsService', 'TranslationService', 'BrandingService');
        const host = createMockSails({ services: operations });
        host.config.auth = { defaultPortal };
        setupServiceTestGlobals(host);
        const adapter: typeof import('../../src/services/TriggerService') = require('../../src/services/TriggerService');
        Object.defineProperties(globalThis, {
          RecordsService: { configurable: true, value: records },
          TranslationService: { configurable: true, value: translation },
          BrandingService: { configurable: true, value: { getBrandById: lookup } },
        });
        service = new adapter.Services.Trigger();
        providers = globalThis;
      } else {
        const input = {
          log: createSinonStubLogger(sinon), records: Object.assign(records, { updateMetaInternal: sinon.stub() }),
          translation, defaultPortal, brand: lookup, resolveHook: (key: string) => operations[key],
        };
        providers = input;
        service = new Services.Trigger(input);
      }
    });

    afterEach(() => {
      if (mode === 'host') {
        restore();
        cleanupServiceTestGlobals();
      }
    });

    it('uses bound providers and parsed references, array indices and quoted keys for reads and writes', async () => {
      const record = { ...child(), 'metadata.parentOid': 'wrong', 'metadata.out[0].title': 'old' };
      Object.assign(parent, { 'metadata.items[0]["a.b"]': 'wrong' });
      const value = { fixed: true };
      const mappings = [
        { from: ['metadata.empty', 'metadata.items[0]["a.b"]'], to: 'metadata.out[0].title', trim: true },
        { from: 'metadata.contact', to: 'metadata.contact' },
        { value, to: 'metadata["a.b"]' },
        { template: '<%= encodeURIComponent(defaultPortal) %>/<%= _.toUpper(parentOid) %>', to: 'metadata.url' },
      ];
      assert.equal(await service.hydrateFromRelatedRecord('child', record, { mappings }, actor), record);
      assert.deepEqual(record.metadata, { parentOid: 'parent', out: [{ title: 'title' }],
        'a.b': value, contact: { name: 'person' }, url: 'custom%20portal/PARENT' });
      assert.equal(record['metadata.out[0].title'], 'old');
      assert.notEqual(Reflect.get(record.metadata, 'a.b'), value);
      assert.notEqual(Reflect.get(record.metadata, 'contact'), Reflect.get(parent.metadata, 'contact'));
      assert(records.getMeta.calledOnceWithExactly('parent') && records.getMeta.calledOn(records));
      assert(view.calledOnce && view.calledOn(records) && !edit.called);
      assert.equal(view.firstCall.args[1], actor);
      assert.equal(view.firstCall.args[2], actor.roles);
    });

    it('stages sequential mappings across existing and new branches without reading unrelated properties', async () => {
      const record = { ...child(), label: 'old', metadata: { parentOid: 'parent', entries: [{ title: 'old' }] } };
      for (const obj of [record, record.metadata, record.metaMetadata, parent.metadata]) {
        Object.defineProperty(obj, 'unused', { enumerable: true, get: () => assert.fail('unrelated read') });
      }
      const meta = record.metaMetadata;
      const readMeta = sinon.spy(() => meta);
      Object.defineProperty(record, 'metaMetadata', { get: readMeta });
      const fixed = { label: 'fixed' };
      const mappings = [
        { to: 'label', from: 'metadata.contact.name' },
        { to: 'metaMetadata.label', template: '<%= record.label %>' },
        { to: 'newSection.title', template: '<%= record.metaMetadata.label %>' },
        { to: 'metadata.entries[0].title', template: '<%= record.newSection.title %>' },
        { to: 'metadata.entries[1]["a.b"]', value: fixed },
        { to: 'metadata.entries[1]["a.b"].label', template: '<%= record.metadata.entries[0].title %>' },
        { to: 'metadata.copy', from: 'metadata.contact' },
        { to: 'metadata.copy.name', template: '<%= record.metadata.entries[1]["a.b"].label %>!' },
        { to: 'summary', template: '<%= record.metadata.copy.name %>' },
      ];
      assert.equal(await service.hydrateFromRelatedRecord('child', record, { mappings }, actor), record);
      assert.equal(Reflect.get(record, 'summary'), 'person!');
      assert(readMeta.calledOnce);
      assert.equal(Reflect.get(meta, 'label'), 'person');
      assert.deepEqual(record.metadata.entries, [{ title: 'person' }, { 'a.b': { label: 'person' } }]);
      assert.deepEqual(fixed, { label: 'fixed' });
      assert.deepEqual(Reflect.get(parent.metadata, 'contact'), { name: 'person' });
    });

    for (const failure of ['template', 'source', 'static']) {
      it('publishes no mappings after a failed ' + failure, async () => {
        const record = child();
        const original = structuredClone(record);
        const error = new Error('source unavailable');
        Object.defineProperty(parent.metadata, 'missing', { get() { throw error; } });
        const last = failure === 'static' ? { value: () => false }
          : failure === 'source' ? { from: 'metadata.missing' } : { template: '<%= parent.metadata.missing %>' };
        const mappings = [
          { to: 'metadata.parentOid', value: 'changed' },
          { to: 'metaMetadata.label', value: 'changed' },
          { to: 'newSection.title', value: true },
          { to: 'metadata.failure', ...last },
        ];
        await assert.rejects(service.hydrateFromRelatedRecord('child', record, { mappings }, actor),
          (e: Error) => failure === 'static' ? e.name === 'DataCloneError' : e === error);
        assert.deepEqual(record, original);
      });
    }

    for (const method of ['requireRelatedRecordEditAccess', 'hydrateFromRelatedRecord', 'validateRelatedRecordAccess'] as const) {
      it('keeps the records receiver through awaits and refreshes it next time for ' + method, async () => {
        const record = child();
        const next = { getMeta: sinon.stub().resolves(parent), hasViewAccess: sinon.stub().returns(true),
          hasEditAccess: sinon.stub().returns(true) };
        records.getMeta.callsFake(async (id: string) => {
          Object.defineProperty(providers, recordsKey, { configurable: true, value: next });
          return id === 'child' ? { ...child(), metadata: { parentOid: 'old' } } : parent;
        });
        view.returns(false);
        edit.returns(false);
        await assert.rejects(service[method]('child', record, link, actor), denied);
        assert.deepEqual(records.getMeta.args, method === 'validateRelatedRecordAccess' ? [['child'], ['parent']] : [['parent']]);
        assert(!next.getMeta.called && !next.hasViewAccess.called && !next.hasEditAccess.called);
        assert.equal(await service[method]('child', record, { ...link, skipIfUnchanged: false }, actor), record);
        assert(next.getMeta.calledOnceWithExactly('parent'));
      });
    }

    if (mode === 'owned') {
      it('captures the first brand lookup once and binds its receiver only when needed', async () => {
        let reads = 0;
        Object.defineProperty(providers, 'brand', { get() {
          const first = ++reads === 1;
          return function(this: unknown, id: string) {
            assert.equal(this, providers);
            return { id: first ? 'wrong' : id };
          };
        } });
        records.getMeta.withArgs('child').resolves(child());
        await service.validateRelatedRecordAccess('child', child(), link, actor);
        assert.equal(reads, 0);
        await assert.rejects(service.hydrateFromRelatedRecord('child', child(), {}, actor), denied);
        assert.equal(reads, 1);
        assert(!view.called);
      });
    }

    for (const requiredAccess of ['view', 'edit']) {
      it('denies native promises without leaking rejections or inspecting thenables for ' + requiredAccess, async () => {
        const policy = requiredAccess === 'view' ? view : edit;
        const run = () => service.hydrateFromRelatedRecord('child', child(), { requiredAccess }, actor);
        const error = new Error('rejected policy');
        const unhandled: unknown[] = [];
        const capture = (reason: unknown) => { if (reason === error) unhandled.push(reason); };
        process.on('unhandledRejection', capture);
        try {
          policy.callsFake(async () => { throw error; });
          await assert.rejects(run(), denied);
          await new Promise(resolve => setImmediate(resolve));
          assert.deepEqual(unhandled, []);
          policy.returns(Promise.resolve(true));
          await assert.rejects(run(), denied);
          policy.returns({ get then() { return assert.fail('thenable inspected'); } });
          await assert.rejects(run(), denied);
        } finally {
          process.off('unhandledRejection', capture);
        }
      });
    }

    it('requires edit permission for both edit paths', async () => {
      const record = child();
      await service.requireRelatedRecordEditAccess('child', record, {}, actor);
      await service.hydrateFromRelatedRecord('child', record, { requiredAccess: 'edit' }, actor);
      assert(edit.calledTwice && edit.alwaysCalledOn(records) && !view.called);
    });

    it('rejects invalid access configuration before lookup and allows an absent optional reference', async () => {
      await assert.rejects(service.hydrateFromRelatedRecord('child', child(), { requiredAccess: 'Edit' }, actor),
        (e: RBValidationError) => e.displayErrors[0].code === 'invalid-hook-configuration');
      const empty = {};
      assert.equal(await service.requireRelatedRecordEditAccess('child', empty, { requireParent: false }, actor), empty);
      assert(!records.getMeta.called);
    });

    for (const reason of ['missing brand', 'lookup', 'oid', 'type', 'literal', 'foreign']) {
      it('rejects invalid identity before policy or data reads for ' + reason, async () => {
        const record = child();
        if (reason === 'missing brand') Reflect.deleteProperty(record.metaMetadata, 'brandId');
        if (reason === 'lookup') brand.id = 'other';
        if (reason === 'oid') parent.redboxOid = 'wrong';
        if (reason === 'type') parent.metaMetadata.type = ' plan ';
        if (reason === 'literal') Object.assign(parent, { 'metaMetadata.brandId': 'other' });
        if (reason === 'foreign') parent.metaMetadata.brandId = 'other';
        Object.defineProperty(parent, 'metadata', { get: () => assert.fail('private data accessed') });
        const mappings = [{ to: 'metadata.first', value: true }, { to: 'metadata.copy', from: 'metadata.contact' }];
        await assert.rejects(service.hydrateFromRelatedRecord('child', record, {
          parentRecordType: 'plan', errorLanguageCode: '@private', mappings,
        }, actor), (e: RBValidationError) => denied(e) && e.displayErrors[0].detail === 'translated @private');
        assert.deepEqual(record.metadata, child().metadata);
        assert(!view.called);
      });
    }

    for (const result of [false, 'false', 1, {}, Promise.resolve(true), undefined]) {
      it('denies hydration for ' + typeof result + ' ' + String(result) + ' without reading or copying data', async () => {
        if (result === undefined) delete records.hasViewAccess;
        else view.returns(result);
        Object.defineProperty(parent, 'metadata', { get: () => assert.fail('private data accessed') });
        const record = child();
        const mappings = [{ to: 'metadata.fixed', value: true }, { to: 'metadata.copy', from: 'metadata.contact' }];
        await assert.rejects(service.hydrateFromRelatedRecord('child', record, { mappings }, actor), denied);
        assert.deepEqual(record, child());
      });
    }

    it('propagates policy errors without hydration and fails closed without edit policy', async () => {
      const error = new Error('policy unavailable');
      view.throws(error);
      const record = child();
      await assert.rejects(service.hydrateFromRelatedRecord('child', record, {
        mappings: [{ to: 'metadata.fixed', value: true }],
      }, actor), error);
      delete records.hasEditAccess;
      await assert.rejects(service.requireRelatedRecordEditAccess('child', record, {}, actor), denied);
      assert.deepEqual(record, child());
    });

    it('shares a single identity snapshot with policy and template', async () => {
      const record = child();
      const user = { roles: actor.roles };
      const reads: sinon.SinonSpy[] = [];
      for (const [obj, key] of [[brand, 'id'], [parent.metaMetadata, 'brandId'], [parent.metaMetadata, 'type'],
        [parent, 'redboxOid'], [parent, 'metaMetadata'], [record.metaMetadata, 'brandId'], [user, 'roles']] as const) {
        const value = Reflect.get(obj, key);
        const get = sinon.spy(() => value);
        reads.push(get);
        Object.defineProperty(obj, key, { get });
      }
      view.callsFake((b, u, roles, p) => b.id === 'local' && u === user && roles === actor.roles &&
        p.redboxOid === 'parent' && p.metaMetadata.brandId === 'local' && p.metaMetadata.type === 'plan');
      const template = '<%= [record.metaMetadata.brandId,brand.id,parent.redboxOid,parent.metaMetadata.brandId,parent.metaMetadata.type].join("/") %>';
      await service.hydrateFromRelatedRecord('child', record, { mappings: [{ template, to: 'metadata.result' }] }, user);
      assert.equal(Reflect.get(record.metadata, 'result'), 'local/local/parent/local/plan');
      assert(reads.every(read => read.calledOnce));
    });

    it('only skips trusted unchanged updates and checks new targets by the configured path', async () => {
      const saved = child();
      records.getMeta.withArgs('child').resolves(saved);
      const record = { ...child(), 'metadata.parentOid': 'wrong' };
      await service.validateRelatedRecordAccess('child', record, link, actor);
      assert(records.getMeta.calledOnceWithExactly('child') && !view.called);
      saved.metadata.parentOid = 'old';
      await service.validateRelatedRecordAccess('child', record, link, actor);
      assert(view.calledOnce);
      saved.metaMetadata.brandId = 'foreign';
      await assert.rejects(service.validateRelatedRecordAccess('child', record, link, actor), denied);
    });

    it('reads shared candidate and saved identity once before an unchanged comparison', async () => {
      const record = child();
      const saved = { ...child(), metaMetadata: record.metaMetadata };
      const brandId = sinon.stub().onFirstCall().returns('local');
      Object.defineProperty(record.metaMetadata, 'brandId', { get: brandId });
      const source = sinon.stub().onFirstCall().returns('parent');
      Object.defineProperty(saved.metadata, 'parentOid', { get: source });
      records.getMeta.withArgs('child').resolves(saved);
      await service.validateRelatedRecordAccess('child', record, link, actor);
      assert(brandId.calledOnce && source.calledOnce && !view.called);
    });

    it('rejects ambiguous links and gives the required field pointer', async () => {
      const record = child();
      Object.assign(record.metadata, { parentOid: { oid: 'parent', redboxOid: 'other' } });
      await assert.rejects(service.validateRelatedRecordAccess('child', record, link, actor),
        (e: RBValidationError) => e.displayErrors[0].code === 'required' &&
          e.displayErrors[0].source?.pointer === '/metadata/parentOid');
      assert(!records.getMeta.called);
    });

    for (const nested of [false, true]) {
      it('checks allocated create links ' + (nested ? 'through nested hooks' : 'directly'), async () => {
        records.getMeta.withArgs('child').resolves(child());
        view.returns(false);
        const context = { operation: 'create' } as const;
        const record = child();
        operations.check = service.validateRelatedRecordAccess.bind(service);
        const hooks = [{ function: mode === 'host' ? 'sails.services.triggerservice.validateRelatedRecordAccess' : 'check', options: link }];
        const result = nested ? firstValueFrom(service.runHooksSync('child', record, { hooks }, actor, {}, context))
          : service.validateRelatedRecordAccess('child', record, link, actor, {}, context);
        await assert.rejects(result, denied);
        assert(records.getMeta.calledOnceWithExactly('parent') && view.calledOnce);
      });
    }
  });
}
