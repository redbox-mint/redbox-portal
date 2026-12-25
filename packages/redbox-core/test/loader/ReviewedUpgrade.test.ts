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

describe('v4.6.1 report renderer', () => {
  const { renderV4Report, originalMapping } = require('../../src/loader/ConsumerOutput');
  const { Reports } = require('../../src/services/ReportsService').Services;
  const stock = require('./report-columns-v4.json');
  const date = '2020-01-01T00:00:00.000Z';
  const person = { text_full_name: 'Investigator' };
  const row = {
    oid: 'one',
    title: "O'Brien & Land",
    dateCreated: date,
    lastSaveDate: date,
    metadata: {
      contributor_ci: person,
      contributor_data_manager: person,
      embargoUntil: date,
      name: 'Example',
      email: 'a@example.invalid',
      username: 'example',
      type: 'test',
      lastLogin: date,
    },
  };
  const options = { brandingAndPortalUrl: 'https://example.invalid' };
  for (const name of Object.keys(stock))
    it('compares both stock output paths for ' + name, () => {
      const columns = stock[name];
      const expected = renderV4Report({ columns }, row, options);
      const converted = columns.map((c: any) => ({
        ...c,
        template: c.template && reportTemplate(c.template, false),
        exportTemplate: c.exportTemplate && reportTemplate(c.exportTemplate, true),
      }));
      const service = new Reports();
      assert.deepEqual(service.getDataRows({ columns: converted }, [row], options)[0], expected.csv);
      assert.deepEqual(
        converted.map((c: any) => service.getColValue(row, c, options, undefined, true)),
        expected.display
      );
    });
  it('blocks unsupported expressions and missing multivalue collections', () => {
    for (const col of [
      { property: 'title', template: '<% throw Error() %>' },
      { property: 'metadata.absent', multivalue: true },
    ])
      assert.throws(() => renderV4Report({ columns: [col] }, row, options));
  });
  for (const source of ['contactName', 'projectContact'])
    it('restores ' + source + ' without changing sibling paths', () => {
      const move = { source, target: 'contact' };
      assert.equal(
        originalMapping('{{record.metadata.contact.name}} {{record.metadata.contactEmail}}', move),
        '{{record.metadata.' + source + '.name}} {{record.metadata.contactEmail}}'
      );
      assert.equal(originalMapping('record.metadata.contactEmail', move), 'record.metadata.contactEmail');
    });
});
