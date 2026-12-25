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
  it('resolves stock report fields relative to the row and moves only complete metadata keys', () => {
    const move = { source: 'description', target: 'summary' };
    for (const field of [
      'data.metadata.description',
      "_.get(data, 'metadata.description')",
      "_.get(data, 'metadata.description', '')",
      'metadata.description',
    ]) {
      for (const input of ['${ ' + field + ' }', '<%= ' + field + ' %>']) {
        assert.equal(reportTemplate(input, false, move), '{{metadata.summary}}');
        assert.equal(reportTemplate(input, true, move), '{{{metadata.summary}}}');
      }
    }
    assert.equal(reportTemplate('<%= data.title %>', false), '{{title}}');
    assert.equal(
      reportTemplate('metadata.description: ${data.metadata.descriptionExtra}', false, move),
      'metadata.description: {{metadata.descriptionExtra}}'
    );
    assert.equal(
      reportTemplate("${ DateTime.fromISO(data.metadata.embargoUntil).toFormat('dd/MM/yyyy') }", false),
      '{{formatDate metadata.embargoUntil "dd/MM/yyyy"}}'
    );
    assert.equal(
      reportTemplate(
        "${ DateTime.fromISO(_.get(data, 'metadata.lastLogin', '')).toFormat('dd/MM/yyyy hh:mm a') }",
        false
      ),
      '{{formatDate metadata.lastLogin "dd/MM/yyyy hh:mm a"}}'
    );
    assert.throws(() => reportTemplate('${ _.get(data, dynamicKey) }', false), /LEGACY_TEMPLATE_REVIEW/);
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
