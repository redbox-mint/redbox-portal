import { strict as assert } from 'node:assert';
import { resolveValidationMode } from '../../src/records/RecordValidationMode';
import { resolveValidationMode as serviceResolver } from '../../src/services/RecordValidationService';

describe('Record validation mode', () => {
  it('shares the resolver with the validation service', () => {
    assert.equal(serviceResolver, resolveValidationMode);
  });

  it('defaults to shadow when no mode is configured', () => {
    assert.deepEqual(resolveValidationMode(null, undefined), { mode: 'shadow', malformedModeCount: 0 });
  });

  it('applies global, global operation, type and type operation modes in order', () => {
    const globalConfig = { mode: 'enforce', operations: { publish: { mode: 'shadow' } } };
    const typeConfig = { mode: 'enforce', operations: { publish: { mode: 'shadow' } } };
    assert.equal(resolveValidationMode(globalConfig, null, 'draft').mode, 'enforce');
    assert.equal(resolveValidationMode(globalConfig, null, 'publish').mode, 'shadow');
    assert.equal(resolveValidationMode(globalConfig, { mode: 'enforce' }, 'publish').mode, 'enforce');
    assert.equal(resolveValidationMode(globalConfig, typeConfig, 'publish').mode, 'shadow');
  });

  it('counts malformed values without coercing them or replacing a valid mode', () => {
    const globalConfig = { mode: 'enforce', operations: { publish: { mode: ' shadow ' } } };
    const typeConfig = { mode: null, operations: { publish: { mode: ['shadow'] } } };
    assert.deepEqual(resolveValidationMode(globalConfig, typeConfig, 'publish'), {
      mode: 'enforce',
      malformedModeCount: 3,
    });
  });

  it('leaves both operation maps unread without a selected operation', () => {
    const layer = {
      get operations(): never {
        throw new Error('Unexpected operation lookup');
      },
    };
    for (const operation of [undefined, '']) {
      assert.deepEqual(resolveValidationMode(layer, layer, operation), { mode: 'shadow', malformedModeCount: 0 });
    }
  });

  for (const scope of ['global', 'type']) {
    it(`reads the ${scope} operation map once and refreshes it on the next call`, () => {
      let reads = 0;
      const layer = {
        get operations() {
          return { publish: { mode: ++reads === 1 ? 'enforce' : 'shadow' } };
        },
      };
      const resolve = () =>
        resolveValidationMode(scope === 'global' ? layer : null, scope === 'type' ? layer : null, 'publish');
      assert.equal(resolve().mode, 'enforce');
      assert.equal(reads, 1);
      assert.equal(resolve().mode, 'shadow');
      assert.equal(reads, 2);
    });
  }

  it('ignores inherited operations, malformed maps and malformed overrides', () => {
    const map = { publish: { mode: 'enforce' } };
    for (const operations of [
      Object.create(map),
      Object.assign([], map),
      null,
      'publish',
      { publish: Object.assign([], { mode: 'enforce' }) },
      { publish: null },
      { publish: 'enforce' },
    ]) {
      assert.deepEqual(resolveValidationMode({ operations }, null, 'publish'), {
        mode: 'shadow',
        malformedModeCount: 0,
      });
    }
  });
});
