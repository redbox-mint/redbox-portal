import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import * as sinon from 'sinon';
import { RecordSaveResponse } from '../../src/RecordSaveResponse';
import { Services } from '../../src/records/WorkflowTriggers';
import { createSinonStubLogger } from '../logger.test';
import { captureGlobals, cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';

const user = { username: 'editor', roles: [{ name: 'editor' }] };
const parent = () => ({
  redboxOid: 'parent', revision: 4, metaMetadata: { brandId: 'local', type: 'rdmp' },
  metadata: { title: 'keep' } as Record<string, unknown>,
});
const child = () => ({ redboxOid: 'child', metaMetadata: { brandId: 'local' }, metadata: { parentOid: 'parent' } });
type Parent = ReturnType<typeof parent>;
type Mutation = { mutate(record: Parent): Parent };
const marker = 'PRIVATE_FIXTURE_DETAIL';

for (const mode of ['host', 'owned']) {
  describe(`Post-save reverse links (${mode})`, () => {
    let service: Pick<Services.Trigger, 'linkChildToParentRecord'>;
    let providers: object, restore: () => void;
    let source: ReturnType<typeof child>, saved: ReturnType<typeof child>, initial: Parent;
    let attempts: Parent[], results: Parent[];
    let lookup: sinon.SinonStub, startAudit: sinon.SinonStub, failAudit: sinon.SinonStub, warn: sinon.SinonStub;
    let records: { getMeta: sinon.SinonStub; hasEditAccess: sinon.SinonStub; mutateMetaInternal: sinon.SinonStub };
    const run = (options = {}) => service.linkChildToParentRecord('child', source, {
      parentRecordType: 'rdmp', ...options,
    }, user);

    beforeEach(() => {
      source = child();
      saved = child();
      initial = parent();
      attempts = [parent()];
      results = [];
      lookup = sinon.stub().returns({ id: 'local' });
      startAudit = sinon.stub().returns({});
      failAudit = sinon.stub();
      const integrationAudit = { startAudit, failAudit };
      const log = createSinonStubLogger(sinon);
      warn = log.warn;
      records = {
        getMeta: sinon.stub().callsFake(async (id: string) => id === 'parent' ? initial : saved),
        hasEditAccess: sinon.stub().returns(true),
        mutateMetaInternal: sinon.stub().callsFake(async (op: Mutation) => {
          for (const current of attempts) results.push(op.mutate(current));
          return { outcome: 'saved' };
        }),
      };
      if (mode === 'host') {
        restore = captureGlobals('RecordsService', 'BrandingService', 'IntegrationAuditService');
        setupServiceTestGlobals(createMockSails({ log }));
        Object.defineProperties(globalThis, {
          RecordsService: { configurable: true, value: records },
          BrandingService: { configurable: true, value: { getBrandById: lookup } },
          IntegrationAuditService: { configurable: true, value: integrationAudit },
        });
        const adapter: typeof import('../../src/services/TriggerService') = require('../../src/services/TriggerService');
        service = new adapter.Services.Trigger();
        providers = globalThis;
      } else {
        const input = {
          records: Object.assign(records, { updateMetaInternal: sinon.stub() }), integrationAudit, log,
          brand: lookup, resolveHook: sinon.stub(), translation: { t: sinon.stub(), tInter: sinon.stub() },
        };
        service = new Services.Trigger(input);
        providers = input;
      }
    });

    afterEach(() => {
      if (mode === 'host') {
        restore();
        cleanupServiceTestGlobals();
      }
    });

    it('rejects a pre-save context before accessing providers', async () => {
      await assert.rejects(service.linkChildToParentRecord('child', source, {}, user, undefined, { operation: 'create' }),
        { name: 'RBValidationError', problemKind: 'processing' });
      sinon.assert.notCalled(lookup);
      sinon.assert.notCalled(records.getMeta);
      sinon.assert.notCalled(startAudit);
    });

    it('uses segmented fallback paths on both child reads and creates nested arrays', async () => {
      for (const record of [source, saved]) {
        Object.assign(record, { 'metadata.parentOid': 'other' });
        Object.assign(record.metadata, { refs: [{ 'parent.id': 'parent' }] });
      }
      assert.equal(await run({
        parentOidPaths: ['metadata.missing', 'metadata.refs[0]["parent.id"]'],
        parentArrayPath: 'metadata.groups[0]["my.links"]',
      }), source);
      assert.deepEqual(results[0].metadata, { title: 'keep', groups: [{ 'my.links': [{ id: 'child' }] }] });
      assert.deepEqual(attempts[0], parent());
      sinon.assert.notCalled(failAudit);
    });

    for (const fault of ['origin', 'padded', 'literal', 'resolved', 'parent', 'type', 'reassigned', 'deleted']) {
      it(`rejects ${fault} identity before mutation`, async () => {
        if (fault === 'origin') source.redboxOid = 'different';
        if (fault === 'padded') source.metadata.parentOid = ' parent';
        if (fault === 'literal') Object.assign(initial, { 'metaMetadata.brandId': 'other' });
        if (fault === 'resolved') lookup.returns({ id: 'other' });
        if (fault === 'parent') initial.redboxOid = 'different';
        if (fault === 'type') initial.metaMetadata.type = 'other';
        if (fault === 'reassigned') saved.metadata.parentOid = 'other';
        if (fault === 'deleted') records.getMeta.withArgs('child').resolves(undefined);
        assert.equal(await run(), source);
        sinon.assert.notCalled(records.mutateMetaInternal);
        if (!['reassigned', 'deleted'].includes(fault)) sinon.assert.notCalled(records.hasEditAccess);
        if (!['origin', 'padded'].includes(fault)) sinon.assert.calledOnce(failAudit);
      });
    }

    it('captures getter-backed identities and target once before passing the snapshot to policy and writer', async () => {
      const once = (obj: object, key: string, value: unknown) => {
        const get = sinon.stub().throws().onFirstCall().returns(value);
        Object.defineProperty(obj, key, { get, enumerable: true });
      };
      const current = attempts[0];
      once(current, 'redboxOid', 'parent');
      once(current.metaMetadata, 'brandId', 'local');
      once(current.metaMetadata, 'type', 'rdmp');
      once(current.metadata, 'workspaces', ['child']);
      const brand = {};
      once(brand, 'id', 'local');
      lookup.returns(brand);
      records.hasEditAccess.callsFake((b, actor, roles, record) =>
        b.id === 'local' && actor === user && roles === user.roles &&
        record.redboxOid === 'parent' && record.metaMetadata.brandId === 'local' && record.metaMetadata.type === 'rdmp');
      await run();
      assert.equal(results[0].redboxOid, 'parent');
      assert.deepEqual(results[0].metaMetadata, parent().metaMetadata);
      assert.deepEqual(results[0].metadata.workspaces, [{ id: 'child' }]);
      sinon.assert.notCalled(failAudit);
    });

    it('keeps the provider across awaits and resolves its replacement on the next call', async () => {
      const replacement = { getMeta: sinon.stub().resolves(undefined) };
      records.getMeta.onFirstCall().callsFake(async () => {
        Object.defineProperty(providers, mode === 'host' ? 'RecordsService' : 'records', {
          configurable: true, value: replacement,
        });
        return initial;
      });
      await run();
      sinon.assert.alwaysCalledOn(records.getMeta, records);
      sinon.assert.alwaysCalledOn(records.hasEditAccess, records);
      sinon.assert.calledOnce(records.mutateMetaInternal);
      sinon.assert.calledOn(records.mutateMetaInternal, records);
      sinon.assert.notCalled(replacement.getMeta);
      await run();
      sinon.assert.calledOnceWithExactly(replacement.getMeta, 'parent');
    });

    it('recomputes from the latest revision and preserves concurrent and legacy entries', async () => {
      const fresh = parent();
      fresh.revision++;
      fresh.metadata.workspaces = [{ id: 'other' }, { oid: 'child', label: 'keep' }];
      attempts.push(fresh);
      const before = structuredClone(attempts);
      await run();
      assert.deepEqual(attempts, before);
      assert.deepEqual(results[1].metadata.workspaces, [{ id: 'other' }, { oid: 'child', label: 'keep', id: 'child' }]);
      assert.equal(results[1].revision, 5);
      const op = records.mutateMetaInternal.firstCall.args[0];
      assert.deepEqual(op.retry, { idempotent: true, recomputable: true, maxAttempts: 3 });
      assert.deepEqual(op.actor, { kind: 'service', id: 'TriggerService.linkChildToParentRecord' });
      assert.deepEqual(op.authorization, { kind: 'service' });
      assert.equal(op.triggerPreSaveTriggers, false);
      assert.equal(op.triggerPostSaveTriggers, false);
      sinon.assert.notCalled(failAudit);
    });

    for (const change of ['linked', 'revoked', 'async', 'scalar', 'oid', 'brand', 'type']) {
      it(`stops when the retry snapshot changes (${change})`, async () => {
        const fresh = parent();
        fresh.revision++;
        if (change === 'linked') fresh.metadata.workspaces = [{ id: 'child' }];
        if (change === 'revoked') records.hasEditAccess.onThirdCall().returns(false);
        if (change === 'async') records.hasEditAccess.onThirdCall().callsFake(() => Promise.reject(Error(marker)));
        if (change === 'scalar') fresh.metadata.workspaces = false;
        if (change === 'oid') fresh.redboxOid = 'other';
        if (change === 'brand') fresh.metaMetadata.brandId = 'other';
        if (change === 'type') fresh.metaMetadata.type = 'other';
        attempts.push(fresh);
        assert.equal(await run(), source);
        assert.equal(results.length, 1);
        assert.equal(failAudit.callCount, change === 'linked' ? 0 : 1);
      });
    }

    it('never overwrites a scalar ancestor', async () => {
      await run({ parentArrayPath: 'metadata.title.items' });
      assert.equal(initial.metadata.title, 'keep');
      sinon.assert.notCalled(records.mutateMetaInternal);
      sinon.assert.calledOnce(failAudit);
    });

    it('reports only safe problem fields even when the persistence helper contradicts the outcome', async () => {
      records.mutateMetaInternal.resolves({
        outcome: 'not-saved', wasPersisted: () => true, message: marker,
        problems: [{ kind: 'conflict', message: marker, issues: [{ code: 'record-revision-stale', detail: marker }] }],
      });
      assert.equal(await run(), source);
      sinon.assert.calledOnce(startAudit);
      sinon.assert.calledOnce(failAudit);
      assert.equal(startAudit.firstCall.args[1], 'related-record-link');
      assert.equal(startAudit.firstCall.args[2].integrationName, 'trigger-service');
      assert.deepEqual(failAudit.firstCall.args[2].responseSummary, {
        parentOid: 'parent', childOid: 'child', brandId: 'local', outcome: 'not-saved',
        problems: [{ kind: 'conflict', issues: [{ code: 'record-revision-stale' }] }],
      });
      assert(!inspect([warn.args, failAudit.args], { depth: null }).includes(marker));
    });

    for (const key of ['id', 'oid']) {
      for (const repeat of ['change', 'throw']) {
        it(`normalizes legacy ${key} once even if later reads would ${repeat}`, async () => {
          const entry = { oid: 'child', label: 'keep' };
          const get = sinon.stub().onFirstCall().returns(key === 'oid' ? 'child' : undefined);
          if (repeat === 'throw') get.onSecondCall().throws();
          else get.onSecondCall().returns('other');
          Object.defineProperty(entry, key, { enumerable: true, get });
          attempts[0].metadata.workspaces = [{ id: 'concurrent' }, entry];
          assert.equal(await run(), source);
          assert.deepEqual(results[0].metadata.workspaces, [
            { id: 'concurrent' }, { oid: 'child', id: 'child', label: 'keep' },
          ]);
          sinon.assert.calledOnce(get);
          assert.equal(Object.getOwnPropertyDescriptor(entry, key)?.get, get);
          sinon.assert.notCalled(failAudit);
        });
      }
    }

    for (const [label, response] of [
      ['saved but denied', { outcome: 'saved', wasPersisted: () => false }],
      ['warnings but denied', { outcome: 'saved-with-warnings', wasPersisted: () => false }],
      ['not applied', { applicationState: 'not-applied', wasPersisted: () => true }],
      ['uncertain state', { applicationState: 'unknown', outcome: 'saved', success: true }],
      ['rejected helper', { wasPersisted: () => Promise.reject(Error(marker)) }],
      ['pending helper', { wasPersisted: () => new Promise(() => {}) }],
      ['async grant', { outcome: 'saved', wasPersisted: async () => true }],
      ['truthy helper', { success: true, wasPersisted: () => 'true' }],
    ] as const) {
      it(`audits an unconfirmed save once (${label})`, async () => {
        records.mutateMetaInternal.resolves(response);
        assert.equal(await run(), source);
        sinon.assert.calledOnce(records.mutateMetaInternal);
        sinon.assert.calledOnce(startAudit);
        sinon.assert.calledOnce(failAudit);
        assert(!inspect([warn.args, failAudit.args], { depth: null }).includes(marker));
      });
    }

    it('accepts concrete saves and bound synchronous helpers despite a legacy false flag', async () => {
      const bound = { success: false, wasPersisted() { return this === bound; } };
      for (const response of [
        bound, { applicationState: 'applied', success: false }, { success: true },
        Object.assign(new RecordSaveResponse(), { outcome: 'saved' }),
        Object.assign(new RecordSaveResponse(), { outcome: 'saved-with-warnings' }),
      ]) {
        records.mutateMetaInternal.resolves(response);
        assert.equal(await run(), source);
      }
      sinon.assert.callCount(records.mutateMetaInternal, 5);
      sinon.assert.notCalled(failAudit);
    });

    it('contains provider, logging and audit errors without retrying delivery', async () => {
      records.getMeta.rejects(Error(marker));
      warn.throws(Error(marker));
      failAudit.rejects(Error(marker));
      assert.equal(await run(), source);
      sinon.assert.calledOnce(failAudit);
      assert(!inspect([warn.args, failAudit.args], { depth: null }).includes(marker));
    });
  });
}
