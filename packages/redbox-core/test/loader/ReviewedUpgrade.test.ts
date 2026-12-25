import { strict as assert } from 'node:assert';
import { transformReviewedRecord, type UpgradeRule } from '../../src/loader/ReviewedUpgrade';

import { reportTemplate } from '../../src/loader/ConsumerOutput';
import { renderTemplate } from '../../src/loader/LegacyTemplate';

describe('reviewed upgrades', () => {
  it('converts stock plain mappings and blocks executable expressions', () => {
    assert.equal(renderTemplate('<%= record.metadata.title %>', { plain: true }), '{{{record.metadata.title}}}');
    assert.throws(
      () => renderTemplate('<%= record.metadata.title.toUpperCase() %>', { plain: true }),
      /LEGACY_TEMPLATE_REVIEW/
    );
  });
  it('converts stock lookup templates without allowing arbitrary JavaScript', () => {
    const lookup = "${ _.get(data, 'metadata.title', '')}";
    assert.equal(reportTemplate(lookup, false), '{{metadata.title}}');
    assert.equal(reportTemplate(lookup, true), '{{{metadata.title}}}');
    assert.throws(() => reportTemplate('${ data.title.toUpperCase() }', false), /LEGACY_TEMPLATE_REVIEW/);
  });
  const rule: UpgradeRule = {
    from: ['legacy', 'start', 'initial'],
    to: ['plan', 'draft', 'edit'],
    known: ['title'],
    destination: { packageType: 'plans', workflow: { stage: 'draft', stageLabel: 'Draft' } },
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
      metaMetadata: { type: 'plan', form: 'edit', packageType: 'plans', brandId: 'other' },
      workflow: { stage: 'draft', stageLabel: 'Draft' },
      metadata: { title: 'private' },
    });
    assert.equal(transformReviewedRecord(next, [rule]), next);
  });
  it('preserves JSON-LD and replaces stale derived state only for a reviewed rename', () => {
    const context = { title: 'dc:title' };
    const row = {
      ...input,
      metadata: { ...input.metadata, '@context': context },
      metaMetadata: { ...input.metaMetadata, packageType: 'old' },
      workflow: { ...input.workflow, stageLabel: 'Initial' },
    };
    const next = transformReviewedRecord(row, [rule]);
    assert.deepEqual(next.metadata['@context'], context);
    assert.equal(next.metaMetadata.packageType, 'plans');
    assert.equal(next.workflow.stageLabel, 'Draft');
    assert.throws(
      () => transformReviewedRecord(row, [{ ...rule, destination: undefined }]),
      /UNREVIEWED_RECORD_CONTEXT/
    );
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
