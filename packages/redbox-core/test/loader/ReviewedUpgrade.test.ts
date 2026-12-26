import {
  checkQueryDefinition,
  checkSemantics,
  coverageInputs,
  dateValue,
  parameterGrid,
  textRangeBound,
} from '../../src/loader/ConsumerResults';
import { consumerImpact, legacyQueryCollection } from '../../src/loader/ConsumerImpact';
import { strict as assert } from 'node:assert';
import { checkSolrReport, moveConsumerPath, transformReviewedRecord, type UpgradeRule } from '../../src/loader/ReviewedUpgrade';

import { reportTemplate, validateConsumer } from '../../src/loader/ConsumerOutput';
import { renderTemplate } from '../../src/loader/LegacyTemplate';

describe('reviewed upgrades', () => {
  it('resolves only the two v4 named query collection aliases', () => {
    assert.equal(legacyQueryCollection('records'), 'record');
    assert.equal(legacyQueryCollection('users'), 'user');
    for (const exact of ['record', 'user', 'roles', 'customRecords']) assert.equal(legacyQueryCollection(exact), exact);
  });
  it('retains static operators and unexposed defaults when excluding synthetic bounds', () => {
    const path = 'metadata.createdOn';
    const first = { path, queryType: '>=', defaultValue: '2021-01-01' };
    const last = { path, queryType: '<' };
    const ranges = new Set(['first', 'last']);
    for (const fixed of [{ '>=': '2021-01-01', '!=': '2022-01-01' }, { '<': '2024-01-01' }]) {
      const config = { mongoQuery: { [path]: fixed }, queryParams: { first, last } };
      const inputs = coverageInputs(config, { last: '2030-01-01' }, ranges);
      assert.deepEqual(inputs.criteria, { [path]: fixed });
      assert.deepEqual(inputs.definitions, { first });
      assert.deepEqual(inputs.values, {});
      assert.deepEqual(config.queryParams, { first, last });
    }
    assert.deepEqual(
      coverageInputs({ mongoQuery: { [path]: null }, queryParams: { first, last } }, { first: 'a', last: 'z' }, ranges)
        .criteria,
      {}
    );
  });
  it('covers both lexical endpoints for single and paired text bounds', () => {
    for (const [first, last] of [
      ['Apple', 'Zebra'],
      ['A', 'A'],
      ['😀', '😁'],
    ]) {
      assert(Buffer.compare(Buffer.from(textRangeBound('>', first, last)), Buffer.from(first)) < 0);
      assert(Buffer.compare(Buffer.from(textRangeBound('<', first, last)), Buffer.from(last)) > 0);
      assert.equal(textRangeBound('>=', first, last), first);
      assert.equal(textRangeBound('<=', first, last), last);
    }
  });
  it('pads v4 calendar boundaries without normalizing offsets or fractional seconds', () => {
    for (const suffix of [
      '',
      'T00:00',
      'T00:00+10:30',
      'T00:00Z',
      'T00:00:00',
      'T00:00:00Z',
      'T00:00:00.000Z',
      'T00:00:00+10:30',
      'T00:00:00.123456-04:00',
    ]) {
      const edge = dateValue('2020-03-01' + suffix)!;
      assert.equal(edge.format(edge.time - 86400000), '2020-02-29' + suffix);
      assert.equal(edge.format(edge.time + 86400000), '2020-03-02' + suffix);
    }
  });
  it('checks fixed and nested operators before sampling and rejects unsupported sort expressions', () => {
    const fixed = { 'metadata.title': { contains: 'River' } };
    const nested = { $and: [{ 'metaMetadata.type': 'dataRecord' }, { $or: [{ x: 1 }, fixed] }] };
    for (const mongoQuery of [fixed, nested, JSON.stringify(nested)]) {
      assert.throws(
        () => checkQueryDefinition({ mongoQuery }),
        /CONSUMER_REVIEW contains on metadata.title is case-insensitive/
      );
    }
    for (const mongoQuery of [{ $unknown: [] }, { field: { unknown: 1 } }, { field: { '>': { contains: 'River' } } }])
      assert.throws(() => checkQueryDefinition({ mongoQuery }), /CONSUMER_REVIEW/);
    for (const sort of [[{ field: { contains: 'River' } }], [{ $unknown: 'ASC' }], [{ field: 'sideways' }]])
      assert.throws(() => checkQueryDefinition({ sort }), /CONSUMER_REVIEW/);
    checkQueryDefinition({ mongoQuery: { 'metadata.title': { '!=': 'x' } }, sort: '[{"metadata.title":"ASC"}]' });
  });
  it('enumerates the full small product and caps larger products deterministically', () => {
    const axes = new Map<string, (string | undefined)[]>([
      ['title', [undefined, 'River']],
      ['year', ['2020', '2021']],
    ]);
    assert.deepEqual(
      [...parameterGrid(axes)],
      [{ year: '2020' }, { title: 'River', year: '2020' }, { year: '2021' }, { title: 'River', year: '2021' }]
    );
    axes.set(
      'other',
      Array.from({ length: 100 }, (_, i) => String(i))
    );
    const first = [...parameterGrid(axes)];
    assert.equal(first.length, 32);
    assert.deepEqual(first, [...parameterGrid(axes)]);
    assert.deepEqual(first.at(-1), { title: 'River', year: '2021', other: '99' });
  });
  it('blocks incompatible parameters independently of witnesses', () => {
    const param = { type: 'string', path: 'metadata.title', required: true };
    for (const queryType of ['contains', 'startsWith', 'endsWith', 'regex'])
      assert.throws(() => checkSemantics({ title: { ...param, queryType } }), /CONSUMER_REVIEW .*metadata.title/);
    for (const type of ['date', 'boolean', 'number', 'array', 'object'])
      assert.throws(() => checkSemantics({ field: { ...param, type } }), /CONSUMER_REVIEW/);
    assert.throws(
      () => checkSemantics({ field: { ...param, required: false, whenUndefined: 'defaultValue', defaultValue: 'x' } }),
      /default or null/
    );
    for (const queryType of [undefined, '!=', '>', '<', '>=', '<=']) checkSemantics({ title: { ...param, queryType } });
  });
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
  it('blocks affected Solr reports before named-query linking without logging filters', () => {
    const solr = { reportSource: 'solr', name: 'plans' };
    for (const part of [
      { solrQuery: { baseQuery: 'q=metaMetadata_type%3Alegacy&fq=PRIVATE' } },
      { filter: [{ property: 'metadata_old_s' }] },
      { columns: [{ template: '<%= data.name %>' }] },
      { columns: [{ exportTemplate: '${data.name}' }] },
    ])
      assert.throws(
        () => checkSolrReport({ ...solr, ...part }, [rule]),
        /CONSUMER_REVIEW Solr report plans .*Migrate manually/
      );
    checkSolrReport({ ...solr, solrQuery: { baseQuery: 'q=metaMetadata_type:unrelated' } }, [rule]);
    checkSolrReport({ reportSource: 'database', columns: [{ template: '<%= data.name %>' }] }, [rule]);
  });
  it('validates all moved paths independently of the reviewed move order', () => {
    const moves: UpgradeRule['moves'] = [
      { source: 'aim_project_name', target: 'projectName', shape: 'string' },
      { source: 'software_equipment', target: 'softwareEquipment', shape: 'string' },
    ];
    for (const order of [moves, [...moves].reverse()]) {
      const reviewed = { ...rule, moves: order };
      for (const text of [false, true]) {
        const encode = (sort: object[]) => (text ? JSON.stringify(sort) : sort);
        const original = {
          sort: encode([{ 'metadata.software_equipment.name': 'ASC' }, { 'metadata.aim_project_name': 'DESC' }]),
        };
        const query = {
          collectionName: 'record',
          sort: encode([{ 'metadata.softwareEquipment.name': 'ASC' }, { 'metadata.projectName': 'DESC' }]),
        };
        validateConsumer(query, original, reviewed);
        assert.throws(
          () => validateConsumer({ ...query, sort: encode([{ 'metadata.unreviewed': 'ASC' }]) }, original, reviewed),
          /CONSUMER_REVIEW/
        );
        for (const { source } of moves) {
          const path = 'metadata.' + source;
          for (const stale of [
            { queryParams: { field: { path } } },
            { mongoQuery: { [path]: true } },
            { resultObjectMapping: { field: 'record.' + path } },
          ])
            assert.throws(() => validateConsumer({ ...query, ...stale }, original, reviewed), /CONSUMER_REVIEW/);
        }
      }
    }
  });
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
  const { renderV4Report, displayDifference, compareCells } = require('../../src/loader/ConsumerOutput');
  const { Reports } = require('../../src/services/ReportsService').Services;
  const { reports: stock } = require('../../../redbox-dev-tools/test/commands/stock-consumers-v4.json');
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
      const { columns } = stock[name];
      const expected = renderV4Report({ columns }, row, options);
      const converted = columns.map((c: any) => ({
        ...c,
        template: c.template && reportTemplate(c.template, false),
        exportTemplate: c.exportTemplate && reportTemplate(c.exportTemplate, true),
      }));
      const service = new Reports();
      assert.deepEqual(service.getDataRows({ columns: converted }, [row], options)[0], expected.csv);
      converted.forEach((c: any, i: number) => {
        if (c.hide) assert.equal(expected.display[i], undefined);
        else assert(!displayDifference(service.getColValue(row, c, options, undefined, true), expected.display[i]));
      });
    });
  it('detects admin date precision loss even when CSV is identical', () => {
    const service = new Reports();
    const timestamp = '2020-01-01T12:34:56.789Z';
    const sample = { ...row, dateCreated: timestamp, metadata: { date_object_modified: timestamp } };
    const columns = [{ property: 'dateCreated' }, { property: 'metadata.date_object_modified' }];
    const report = { columns };
    assert.deepEqual(service.getDataRows(report, [sample], options)[0], renderV4Report(report, sample, options).csv);
    const differences = new Map();
    compareCells(service, { before: report, after: report }, sample, sample, differences);
    assert.deepEqual(Object.fromEntries(differences), { 'column 1 value': 1, 'column 2 value': 1 });
  });
  it('skips hidden admin display but still compares hidden CSV cells', () => {
    const report = {
      columns: [
        { property: 'dateCreated', hide: true },
        { property: 'title', hide: true },
      ],
    };
    const sample = { ...row, title: '+private' };
    const differences = new Map();
    compareCells(new Reports(), { before: report, after: report }, sample, sample, differences);
    assert.deepEqual(Object.fromEntries(differences), { 'column 2 CSV escaping': 1 });
  });
  it('compares sanitized DOM without escaping the legacy display or plain CSV', () => {
    const title = 'CO<sub>2</sub> flux';
    const baseline = renderV4Report({ columns: [{ property: 'title', template: '${data.title}' }] }, { title }, {});
    assert.deepEqual(baseline, { csv: [title], display: [title] });
    assert(displayDifference(title, 'CO&lt;sub&gt;2&lt;/sub&gt; flux'));
    assert(!displayDifference("O'Brien & Land", 'O&#x27;Brien &amp; Land'));
  });
  it('counts cell differences by one-based column and kind without including values', () => {
    const report = { columns: [{ property: 'title' }, { property: 'metadata.name' }, { property: 'oid' }] };
    const counts = new Map();
    const renderer = new Reports();
    for (let i = 0; i < 2; i++)
      compareCells(
        renderer,
        { before: report, after: report },
        { title: '<i>private</i>', metadata: { name: '+private' }, oid: 'old' },
        { title: '&lt;i&gt;private&lt;/i&gt;', metadata: { name: '+private' }, oid: 'new' },
        counts
      );
    assert.deepEqual(Object.fromEntries(counts), {
      'column 1 markup': 2,
      'column 1 value': 2,
      'column 2 CSV escaping': 2,
      'column 3 value': 2,
    });
  });
  it('blocks unsupported expressions and missing multivalue collections', () => {
    for (const col of [
      { property: 'title', template: '<% throw Error() %>' },
      { property: 'metadata.absent', multivalue: true },
    ])
      assert.throws(() => renderV4Report({ columns: [col] }, row, options));
  });
  for (const source of ['contactName', 'projectContact'])
    it('moves contact to ' + source + ' without changing sibling paths', () => {
      const move = { source: 'contact', target: source };
      assert.equal(
        moveConsumerPath('{{record.metadata.contact.name}} {{record.metadata.contactEmail}}', move),
        '{{record.metadata.' + source + '.name}} {{record.metadata.contactEmail}}'
      );
      assert.equal(moveConsumerPath('record.metadata.contactEmail', move), 'record.metadata.contactEmail');
    });
});

describe('consumer path coverage', () => {
  const { auditPaths, moveSort } = require('../../src/loader/ConsumerPaths');
  it('rejects stale references anywhere except verified output aliases', () => {
    for (const field of [
      'filter',
      'queryParams',
      'mongoQuery',
      'sort',
      'resultObjectMapping',
      'relatedRecordFilters',
      'extra',
    ]) {
      assert.throws(
        () => auditPaths({ [field]: JSON.stringify([{ 'metadata.title': 'ASC' }]) }, 'title'),
        /CONSUMER_REVIEW/
      );
    }
    for (const field of ['label', 'property', 'template', 'exportTemplate']) {
      assert.throws(() => auditPaths({ columns: [{ [field]: 'data.metadata.title' }] }, 'title'), /CONSUMER_REVIEW/);
    }
    assert.throws(() => auditPaths({ columns: [{ label: 'metadata.title' }] }, 'title', true));
    assert.throws(() => auditPaths({ filter: { metadata: { title: true } } }, 'title'));
    auditPaths({ columns: [{ property: 'metadata.title' }], filter: 'metadata.titleExtra' }, 'title', true);
  });
  it('rewrites only complete sort paths and rejects collisions or unsupported directions', () => {
    const move = { source: 'title', target: 'planTitle' };
    assert.deepEqual(moveSort([{ 'metadata.title': 'ASC' }, { 'metadata.titleCode': 'DESC' }], move), [
      { 'metadata.planTitle': 'ASC' },
      { 'metadata.titleCode': 'DESC' },
    ]);
    assert.throws(() => moveSort([{ 'metadata.title': 'ASC' }, { 'metadata.planTitle': 'DESC' }], move));
    assert.throws(() => moveSort([{ 'metadata.title': 1 }], move));
  });
});

describe('persisted query impact', () => {
  const rule: UpgradeRule = {
    from: ['rdmp', 'draft', 'oldForm'],
    to: ['managementPlan', 'editing', 'newForm'],
    sourcePackageType: 'rdmp',
    destination: { packageType: 'plan', workflow: { stage: 'editing', stageLabel: 'Editing' } },
    moves: [],
    known: ['title'],
  };
  const criteria = {
    'metaMetadata.type': 'rdmp',
    'metaMetadata.packageType': 'rdmp',
    'metaMetadata.form': 'oldForm',
    'workflow.stage': 'draft',
  };
  it('requires all four reviewed replacements and recognizes the published criteria', () => {
    const result = consumerImpact(criteria, [rule]);
    assert.deepEqual(result.affected, [rule]);
    const next = Object.fromEntries(result.replacements);
    assert.deepEqual(next, {
      'metaMetadata.type': 'managementPlan',
      'metaMetadata.packageType': 'plan',
      'metaMetadata.form': 'newForm',
      'workflow.stage': 'editing',
    });
    assert.deepEqual(consumerImpact(next, [rule]), { affected: [rule], replacements: new Map() });
  });
  it('does not use overridable context placeholders to exclude or rewrite consumers', () => {
    for (const path of Object.keys(criteria)) {
      for (const required of [true, false]) {
        const params = { selection: { path, type: 'string', required } };
        const result = consumerImpact({ [path]: 'other' }, [rule], { queryParams: params });
        assert.deepEqual(result.affected, [rule]);
        assert.equal(result.replacements.size, 0);
      }
      for (const config of [{ brandIdFieldPath: path }, { relatedRecordFilters: [{ localField: path }] }])
        assert.deepEqual(consumerImpact({ [path]: 'other' }, [rule], config).affected, [rule]);
      for (const placeholder of ['', '<%= value %>', '${value}', '{{value}}'])
        assert.deepEqual(consumerImpact({ [path]: placeholder }, [rule]), {
          affected: [rule],
          replacements: new Map(),
        });
    }
    assert.deepEqual(
      consumerImpact({ 'metaMetadata.type': 'other', 'workflow.stage': '' }, [rule], {
        queryParams: { stage: { path: 'workflow.stage' } },
      }).affected,
      []
    );
  });
  it('proves exclusions independently and refuses ambiguous or dynamic context changes', () => {
    for (const key of Object.keys(criteria)) assert.deepEqual(consumerImpact({ [key]: 'other' }, [rule]).affected, []);
    assert.throws(() => consumerImpact({ 'metaMetadata.type': { $in: ['rdmp'] } }, [rule]));
    assert.throws(() =>
      consumerImpact({ 'metaMetadata.type': 'rdmp' }, [rule, { ...rule, to: ['other', 'editing', 'newForm'] }])
    );
  });
});
