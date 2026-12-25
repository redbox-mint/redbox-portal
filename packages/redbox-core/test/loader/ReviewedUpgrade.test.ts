import { strict as assert } from 'node:assert';
import { transformReviewedRecord, type UpgradeRule } from '../../src/loader/ReviewedUpgrade';

describe('reviewed upgrades', () => {
  const rule: UpgradeRule = {
    from: ['legacy', 'start', 'initial'],
    to: ['plan', 'draft', 'edit'],
    known: ['title'],
    moves: [{ source: 'old', target: 'title', shape: 'string' }],
  };
  const input = {
    metaMetadata: { type: 'legacy', form: 'initial', brandId: 'other' },
    workflow: { stage: 'start' },
    metadata: { old: 'private' },
  };
  it('preserves unrelated state and does not mutate the original or repeat a move', () => {
    const original = structuredClone(input);
    const next = transformReviewedRecord(input, [rule]);
    assert.deepEqual(input, original);
    assert.deepEqual(next, {
      metaMetadata: { type: 'plan', form: 'edit', brandId: 'other' },
      workflow: { stage: 'draft' },
      metadata: { title: 'private' },
    });
    assert.equal(transformReviewedRecord(next, [rule]), next);
  });
  it('blocks collisions, incompatible values and unknown fields without disclosing their contents', () => {
    for (const metadata of [
      { old: 'private', title: null },
      { old: { private: true } },
      { old: 'private', unexpected: 'private' },
    ]) {
      const before = structuredClone(metadata);
      assert.throws(
        () => transformReviewedRecord({ ...input, metadata }, [rule]),
        /^Error: (RECORD_MOVE_REVIEW|UNKNOWN_POPULATED_FIELD)$/
      );
      assert.deepEqual(metadata, before);
    }
    assert.throws(() => transformReviewedRecord({ ...input, workflow: {} }, [rule]), /UNREVIEWED_RECORD_CONTEXT/);
  });
});
