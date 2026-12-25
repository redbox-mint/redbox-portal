import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { FigshareSourceIntents, evaluateSourceCondition } from '../../src/records/FigshareSourceIntents';
import * as host from '../../src/services/figshare-v2/source-intent';
import { gridRecord } from '../fixtures/record-grid.fixtures';
import { createSinonStubLogger } from '../logger.test';
import { captureGlobals } from './testHelper';

const sync = { function: 'FigshareService.validateFigshareRecord' };
const cleanup = { function: 'requestFigshareCleanup' };
const onUpdate = (...pre: unknown[]) => ({ hooks: { onUpdate: { pre } } });
const actor = { username: 'editor', id: 'account' };

for (const mode of ['host', 'owned']) {
  describe(`Figshare source intents (${mode})`, () => {
    const record = gridRecord('source');
    let api: Pick<FigshareSourceIntents, 'prepareSourceIntent' | 'currentExecutionEligible'>;
    let restore: () => void;
    let log: ReturnType<typeof createSinonStubLogger>;
    let lookup: sinon.SinonStub;
    let processing: { enabled: boolean };

    beforeEach(() => {
      log = createSinonStubLogger(sinon);
      processing = { enabled: true };
      const config = { enabled: true, processing };
      lookup = sinon.stub();
      if (mode === 'host') {
        restore = captureGlobals('sails', 'BrandingService', 'AppConfigService');
        lookup.withArgs('local').returns({ figsharePublishing: config });
        const getBrandById = sinon.stub().withArgs(record.metaMetadata.brandId).returns({ name: 'local' });
        Object.defineProperties(globalThis, {
          sails: { configurable: true, value: { config: {}, get log() { return log; } } },
          BrandingService: { configurable: true, value: { getBrandById } },
          AppConfigService: { configurable: true, value: { getAppConfigurationForBrand: lookup } },
        });
        api = host;
      } else {
        api = new FigshareSourceIntents({ config: lookup.returns(config), get log() { return log; } });
      }
    });

    afterEach(() => {
      if (mode === 'host') restore();
    });

    const prepare = (type: unknown, user: Record<string, unknown> = actor) =>
      api.prepareSourceIntent(record, type, ['onUpdate'], user, false);

    it('skips maintenance before lookup and requires processing opt-in', () => {
      const type = onUpdate(sync);
      assert.equal(api.prepareSourceIntent(record, type, ['onUpdate'], actor, false, true), undefined);
      sinon.assert.notCalled(lookup);
      processing.enabled = false;
      assert.equal(prepare(type), undefined);
      processing.enabled = true;
      assert.equal(prepare(type)?.requestedBy, 'editor');
      sinon.assert.alwaysCalledWithExactly(lookup, mode === 'host' ? 'local' : record);
    });

    it('distinguishes absent hooks from a configured requester denial', () => {
      assert.equal(prepare(onUpdate({ function: 'unrelated' })), undefined);
      const triggerCondition = '<%= user.username === "editor" && record.redboxOid === oid %>';
      const options = { triggerCondition, executionCondition: 'true' };
      const type = onUpdate({ ...sync, options });
      assert.deepEqual(prepare(type, { username: 'reader' })?.intents, []);
      assert.deepEqual(prepare(type)?.intents, [{
        kind: 'sync', policyId: 'onUpdate.pre.validateFigshareRecord', condition: 'true', requestedBy: 'editor',
      }]);
      assert.throws(() => prepare(onUpdate({ ...sync, options: { triggerCondition } })), /user-independent/);
    });

    it('orders phases within each supplied event and generates a token per save', () => {
      const before = structuredClone(record);
      const type = { hooks: {
        onUpdate: { post: [cleanup], postSync: [{ ...sync, options: { policyId: 'explicit' } }], pre: [sync] },
        onCreate: { pre: [{ function: 'sails.services.figshareservice.wakeFigshareRecord' }] },
      } };
      const result = api.prepareSourceIntent(record, type, ['onUpdate', 'onCreate'], { id: 'fallback' }, true);
      assert.ok(result);
      assert.equal(result.readiness, 'initialising');
      assert.equal(result.requestedBy, 'fallback');
      assert.deepEqual(result.intents.map(i => [i.kind, i.policyId]), [
        ['sync', 'onUpdate.pre.validateFigshareRecord'], ['sync', 'explicit'],
        ['cleanup', 'onUpdate.post.requestFigshareCleanup'], ['sync', 'onCreate.pre.wakeFigshareRecord'],
      ]);
      const ready = prepare(type, {});
      assert.ok(ready);
      assert.equal(ready.readiness, 'ready');
      assert.equal(ready.requestedBy, 'unknown');
      assert.notEqual(result.saveToken, ready.saveToken);
      assert.deepEqual(record, before);
    });

    it('checks current policy, kind and record without consulting source config or the saved expression', () => {
      const options = { policyId: 'stable', executionCondition: 'false' };
      const type = onUpdate({ ...sync, options });
      const saved = prepare(type);
      assert.ok(saved);
      lookup.resetHistory();
      const eligible = () => api.currentExecutionEligible(type, saved.intents, 'source', record);
      options.executionCondition = '<%= record.workflow.stage === "draft" %>';
      assert.equal(eligible(), true);
      assert.equal(api.currentExecutionEligible(type, saved.intents, 'source', gridRecord('source', 'closed')), false);
      assert.equal(api.currentExecutionEligible(onUpdate({ ...cleanup, options }), saved.intents, 'source', record), false);
      options.executionCondition = '<%= user === null %>';
      assert.equal(eligible(), false);
      options.executionCondition = 'true';
      options.policyId = 'replacement';
      assert.equal(eligible(), false);
      sinon.assert.notCalled(lookup);
    });

    it('numbers repetitions, accepts legacy positions and warns once per site across both entry points', () => {
      const type = onUpdate({ function: 'other' }, cleanup, cleanup);
      const saved = prepare(type);
      assert.ok(saved);
      const site = 'onUpdate.pre.requestFigshareCleanup';
      assert.deepEqual(saved.intents.map(i => i.policyId), [site, site + '.1']);
      sinon.assert.calledOnce(log.warn);
      const previous = log;
      log = createSinonStubLogger(sinon);
      const legacy = { ...saved.intents[1], policyId: 'onUpdate.pre.2' };
      assert.equal(api.currentExecutionEligible(type, [legacy], 'source', record), true);
      sinon.assert.notCalled(log.warn);
      const other = { hooks: { onCreate: { postSync: [cleanup, cleanup] } } };
      api.currentExecutionEligible(other, [], 'source', record);
      sinon.assert.calledOnce(previous.warn);
      sinon.assert.calledOnce(log.warn);
      const independent = new FigshareSourceIntents({ config: () => null, log });
      independent.currentExecutionEligible(other, [], 'source', record);
      sinon.assert.calledTwice(log.warn);
    });

    it('defaults the missing actor to null and accepts only trimmed true', () => {
      const evaluate = mode === 'host' ? host.evaluateSourceCondition : evaluateSourceCondition;
      assert.equal(evaluate(' <%= user === null %> ', 'source', record), true);
      assert.equal(evaluate('TRUE', 'source', record), false);
    });
  });
}
