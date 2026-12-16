import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import * as sinon from 'sinon';
import { RBValidationError } from '../../src/model/RBValidationError';
import { Services } from '../../src/records/WorkflowTriggers';
import { createSinonStubLogger } from '../logger.test';
import { captureGlobals, cleanupServiceTestGlobals, setupServiceTestGlobals } from './testHelper';

const user = { username: 'editor' };
const marker = 'PRIVATE TEMPLATE VALUE';
const saved = { outcome: 'saved', wasPersisted: () => true };
const parent = (redboxOid = 'target') => ({
  redboxOid, metaMetadata: { brandId: 'local' }, metadata: { nested: { kept: 2, value: 1 } },
});

for (const mode of ['host', 'owned']) {
  describe(`Related record templates (${mode})`, () => {
    let service: Pick<Services.Trigger, 'runTemplatesOnRelatedRecord'>;
    let restore: () => void;
    let providers: object;
    let source: { redboxOid: string; metaMetadata: { brandId: string }; metadata: { links: unknown } };
    let target: ReturnType<typeof parent>;
    let records: { getMeta: sinon.SinonStub; updateMetaInternal: sinon.SinonStub };
    let lookup: sinon.SinonStub, events: sinon.SinonSpy, template: sinon.SinonStub;
    const key = mode === 'host' ? 'RecordsService' : 'records';
    const run = (extra: Record<string, unknown> = {}) => service.runTemplatesOnRelatedRecord('source', source, {
      forceRun: true, pathToRelatedOid: 'metadata.links',
      templates: [{ field: 'metadata.nested.value', template }], ...extra,
    }, user);

    beforeEach(() => {
      source = { redboxOid: 'source', metaMetadata: { brandId: 'local' }, metadata: { links: 'target' } };
      target = parent();
      template = sinon.stub().returns('new');
      lookup = sinon.stub().returns({ id: 'local' });
      records = { getMeta: sinon.stub().resolves(target), updateMetaInternal: sinon.stub().resolves(saved) };
      if (mode === 'host') {
        restore = captureGlobals('RecordsService', 'BrandingService');
        setupServiceTestGlobals();
        Object.defineProperties(globalThis, {
          RecordsService: { configurable: true, value: records },
          BrandingService: { configurable: true, value: { getBrandById: lookup } },
        });
        const adapter: typeof import('../../src/services/TriggerService') = require('../../src/services/TriggerService');
        service = new adapter.Services.Trigger();
        providers = globalThis;
      } else {
        const input = {
          log: createSinonStubLogger(sinon), records, brand: lookup, resolveHook: sinon.stub(),
          translation: { t: sinon.stub(), tInter: sinon.stub() },
        };
        service = new Services.Trigger(input);
        providers = input;
      }
      events = sinon.spy();
      Object.defineProperty(service, 'updateChronicle', { value: events });
    });

    afterEach(() => {
      if (mode === 'host') {
        restore();
        cleanupServiceTestGlobals();
      }
    });

    it('uses segmented selectors, scoped helpers, sequential output and a pre-applied delta', async () => {
      source.metadata.links = [{ info: { 'my.id': 'target' }, 'info.my.id': 'wrong' }];
      Object.assign(source, { 'metadata.links': 'wrong' });
      Object.assign(target, { 'metadata.nested.value': 10 });
      assert.equal(await run({
        forceRun: false, triggerCondition: '<%= oid === "source" %>', innerPathToRelatedOid: 'info["my.id"]',
        runPreSaveTriggers: true, runPostSaveTriggers: false,
        templates: [
          { field: 'metadata.nested.value', template: '<%= Object.keys(imports).sort().join(",") %>' },
          { field: 'metadata["a.b"]', template: '<%= record.metadata.nested.value %>/<%= user.username %>/<%= oid %>' },
        ],
      }), source);
      sinon.assert.calledOnceWithExactly(records.getMeta, 'target');
      const update = records.updateMetaInternal.firstCall.args[0];
      assert.deepEqual(update.metadata, { nested: { value: 'moment,numeral' }, 'a.b': 'moment,numeral/editor/target' });
      assert.equal(update.record.metadata.nested.kept, 2);
      assert.equal(update.record['metadata.nested.value'], 10);
      assert.equal(update.metadataMode, 'pre-applied');
      assert.equal(update.user, user);
      assert.deepEqual(update.actor, { kind: 'service', id: 'TriggerService.runTemplatesOnRelatedRecord' });
      assert.deepEqual(update.authorization, { kind: 'service' });
      assert.equal(update.mutationClass, 'full-record');
      assert.equal(update.triggerPreSaveTriggers, true);
      assert.equal(update.triggerPostSaveTriggers, false);
    });

    it('avoids providers when disabled or references are absent, blank or padded', async () => {
      await run({ triggerCondition: 'false' });
      await run({ forceRun: false });
      source.metadata.links = [null, '', ' ', ' target', 3];
      await run();
      assert.equal(events.lastCall.args[0].triggerTemplateOutcome, 'no-related-records');
      sinon.assert.notCalled(records.getMeta);
      sinon.assert.notCalled(lookup);
      sinon.assert.notCalled(records.updateMetaInternal);
    });

    for (const fault of ['source', 'target', 'foreign', 'literal', 'resolved', 'absent', 'padded']) {
      it(`rejects ${fault} identity errors before exposing target metadata`, async () => {
        if (fault === 'source') source.redboxOid = 'other';
        if (fault === 'target') target.redboxOid = 'other';
        if (fault === 'foreign') source.metaMetadata.brandId = 'other';
        if (fault === 'literal') Object.assign(target, { 'metaMetadata.brandId': 'other' });
        if (fault === 'resolved') lookup.returns({ id: 'other' });
        if (fault === 'absent') lookup.returns(undefined);
        if (fault === 'padded') target.metaMetadata.brandId = ' local';
        const read = sinon.spy();
        Object.defineProperty(target, 'metadata', { get: read });
        await assert.rejects(run(), RBValidationError);
        sinon.assert.notCalled(read);
        sinon.assert.notCalled(template);
        sinon.assert.notCalled(records.updateMetaInternal);
      });
    }

    for (const field of ['redboxOid', 'metaMetadata.brandId', '["metaMetadata.brandId"]']) {
      it(`blocks a configured write to ${field}`, async () => {
        await assert.rejects(run({ templates: [{ field, template }] }), RBValidationError);
        sinon.assert.notCalled(records.updateMetaInternal);
      });
    }

    it('rejects in-place brand mutation even when the configured field is safe', async () => {
      template.callsFake(({ record }) => { record.metaMetadata.brandId = 'other'; return 'new'; });
      await assert.rejects(run(), RBValidationError);
      sinon.assert.notCalled(records.updateMetaInternal);
    });

    it('rejects a configured change to the revision used for concurrency', async () => {
      Object.assign(target, { revision: 5 });
      await assert.rejects(run({ templates: [{ field: 'revision', template: () => 6 }] }), RBValidationError);
      sinon.assert.notCalled(records.updateMetaInternal);
    });

    it('captures the revision once and rejects an in-place change', async () => {
      const read = sinon.stub().returns(6);
      read.onFirstCall().returns(5);
      Object.defineProperty(target, 'revision', { get: read, enumerable: true });
      template.callsFake(({ record }) => { record.revision = 6; return 'new'; });
      await assert.rejects(run(), RBValidationError);
      sinon.assert.calledOnce(read);
      sinon.assert.notCalled(records.updateMetaInternal);
    });

    it('rejects a revision accessor installed by a template', async () => {
      Object.assign(target, { revision: 5 });
      template.callsFake(({ record }) => {
        Object.defineProperty(record, 'revision', { get: () => 6, configurable: true });
        return 'new';
      });
      await assert.rejects(run(), RBValidationError);
      sinon.assert.notCalled(records.updateMetaInternal);
    });

    for (const field of ['incarnationId', 'lifecycleOperationId']) {
      it(`rejects a template change to ${field}`, async () => {
        Object.assign(target, { [field]: 'original' });
        template.callsFake(({ record }) => { record[field] = 'changed'; return 'new'; });
        await assert.rejects(run(), RBValidationError);
        sinon.assert.notCalled(records.updateMetaInternal);
      });
    }

    it('captures getter-backed identities once for rendering and saving', async () => {
      const brand = { id: 'local' };
      lookup.returns(brand);
      const getters = [source, target].flatMap(record => [
        [record, 'redboxOid', record.redboxOid] as const, [record.metaMetadata, 'brandId', 'local'] as const,
      ]);
      const reads = [...getters, [brand, 'id', 'local'] as const].map(([object, name, value]) => {
        const read = sinon.stub().returns('other');
        read.onFirstCall().returns(value);
        Object.defineProperty(object, name, { get: read });
        return read;
      });
      template.callsFake(({ record }) => record.redboxOid + '/' + record.metaMetadata.brandId);
      await run();
      const update = records.updateMetaInternal.firstCall.args[0];
      assert.equal(update.record.metadata.nested.value, 'target/local');
      assert.equal(update.brand.id, 'local');
      reads.forEach(read => sinon.assert.calledOnce(read));
    });

    it('uses the same metadata for rendering, the delta and the saved record', async () => {
      const metadata = target.metadata;
      const read = sinon.stub().throws(new Error('unexpected metadata read'));
      read.onFirstCall().returns(metadata);
      Object.defineProperty(target, 'metadata', { get: read });
      await run();
      const update = records.updateMetaInternal.firstCall.args[0];
      assert.deepEqual(update.metadata, { nested: { value: 'new' } });
      assert.equal(update.record.metadata.nested.value, 'new');
      sinon.assert.calledOnce(read);
    });

    it('rejects contradictory persistence responses', async () => {
      records.updateMetaInternal.resolves({ outcome: 'not-saved', wasPersisted: () => true });
      await assert.rejects(run(), RBValidationError);
      assert.equal(events.lastCall.args[0].triggerTemplatePhase, 'save');
    });

    it('holds one records receiver across awaits and resolves the provider again next call', async () => {
      const next = { getMeta: sinon.stub().resolves(parent()), updateMetaInternal: sinon.stub().resolves(saved) };
      const getter = sinon.stub().returns(next);
      getter.onFirstCall().returns(records);
      Object.defineProperty(providers, key, { configurable: true, get: getter });
      await run();
      sinon.assert.calledOnce(getter);
      sinon.assert.calledOn(records.getMeta, records);
      sinon.assert.calledOn(records.updateMetaInternal, records);
      sinon.assert.notCalled(next.updateMetaInternal);
      await run();
      sinon.assert.calledOn(next.updateMetaInternal, next);
    });

    it('retains earlier saves and warnings, skips missing targets and stops on a failed response', async () => {
      source.metadata.links = ['first', 'missing', 'second', 'last'];
      records.getMeta.callsFake(async oid => oid === 'missing' ? null : parent(oid));
      records.updateMetaInternal.onFirstCall().resolves({ ...saved, outcome: 'saved-with-warnings', requestId: 'request' });
      records.updateMetaInternal.onSecondCall().resolves({ outcome: 'not-saved', wasPersisted: () => false, message: marker });
      template.returns('[2,1]');
      await assert.rejects(run({ parseObject: true }), RBValidationError);
      assert.deepEqual(records.getMeta.args, [['first'], ['missing'], ['second']]);
      assert.deepEqual(records.updateMetaInternal.args.map(([update]) => update.oid), ['first', 'second']);
      assert.deepEqual(records.updateMetaInternal.firstCall.args[0].metadata.nested.value, [2, 1]);
      sinon.assert.calledWithMatch(events, { triggerTemplateOutcome: 'saved-with-warnings', triggerSaveRequestId: 'request' }, [], 'warn');
      sinon.assert.calledWithMatch(events, { triggerTemplateOutcome: 'record-missing' });
      assert.equal(events.lastCall.args[0].triggerTemplateSaveOutcome, 'not-saved');
      assert.ok(!inspect(events.args, { depth: null }).includes(marker));
    });

    for (const phase of ['lookup', 'template', 'save']) {
      it(`redacts private ${phase} errors and preserves failure context`, async () => {
        if (phase === 'lookup') records.getMeta.rejects(new Error(marker));
        if (phase === 'template') template.returns(marker);
        if (phase === 'save') records.updateMetaInternal.rejects(new Error(marker));
        await assert.rejects(run({ parseObject: phase === 'template' }), error => {
          assert.ok(error instanceof RBValidationError);
          assert.ok(!inspect([error, events.args], { depth: null }).includes(marker));
          return true;
        });
        const info = events.lastCall.args[0];
        assert.equal(info.triggerTemplatePhase, phase);
        assert.equal(info.triggerTemplateIndex, phase === 'template' ? 0 : undefined);
      });
    }
  });
}
