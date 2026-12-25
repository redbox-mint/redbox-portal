import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RecordContract, ContractNode } from '@researchdatabox/redbox-core';
import { compareField, transform } from '../../src/hook-migration/records';
import { runInNewContext } from 'node:vm';
import { inventoryScript, liveEvidence } from '../../src/hook-migration/live-inventory';

describe('compatibility evidence', () => {
  it('compares nested array items, partial nodes, narrowing and missing bindings', () => {
    const text = { kind: 'scalar', scalarType: 'string', nullable: true } as const;
    const field = {
      name: 'title',
      shape: 'string' as const,
      path: '/fields/0',
      bindings: [{ pointer: '/title', dataModel: ['title'], companion: false }],
      component: 'TextField',
      required: false,
      options: undefined,
      repeatableDescendant: false,
      rowTemplate: false,
      checkbox: false,
      presentation: false,
    };
    function contract(properties: Record<string, ContractNode>) {
      return {
        root: { kind: 'object', properties },
        validatorSummaries: [],
        diagnostics: [],
        completeness: 'complete',
      } as unknown as RecordContract;
    }
    const check = (properties: Record<string, ContractNode>) =>
      compareField(field, contract(properties), [field]).change;
    const lookup = { ...field, component: 'VocabField' };
    const labels = contract({ title: text });
    assert.equal(compareField(lookup, labels, [lookup]).change, 'unchanged');
    for (const shape of ['object', 'unknown'] as const) {
      const projected = { ...lookup, shape, vocabKeys: ['dc_title'] };
      assert.equal(compareField(projected, labels, [projected]).change, 'unresolved');
    }
    const map = { ...field, component: 'MapField', shape: 'object' as const };
    const geo = compareField(
      map,
      contract({
        title: { kind: 'object', properties: {}, nullable: true, unknownProperties: 'allow' } as ContractNode,
      }),
      [map]
    );
    assert.equal(geo.change, 'unresolved');
    assert.equal(geo.uncheckedPath, 'features.0.geometry.coordinates');
    assert.equal(check({ title: text }), 'unchanged');
    assert.equal(check({ title: { ...text, enum: ['allowed'] } }), 'narrowed');
    assert.equal(check({ title: { ...text, scalarType: 'boolean' } }), 'reshaped');
    assert.equal(compareField({ ...field, shape: 'unknown' }, contract({ title: text }), [field]).change, 'unresolved');
    const location = { ...field, component: 'DataLocation', shape: 'array' as const };
    assert.equal(
      compareField(location, contract({ title: { kind: 'array', items: text, nullable: false } }), [location]).change,
      'reshaped'
    );
    assert.equal(check({}), 'missing');
    assert.equal(check({ title: { kind: 'any', nullable: true } }), 'unresolved');
    const moved = compareField({ ...field, name: 'old' }, contract({ title: text }), [field]);
    assert.equal(moved.change, 'moved');
    const record = { old: 'private' };
    const decisions = [{ ...moved, reviewed: true, evidence: 'example' }];
    assert.deepEqual(transform(record, decisions), { title: 'private' });
    assert.deepEqual(record, { old: 'private' });
    assert.throws(() => transform({ ...record, title: 'existing' }, decisions), /MOVE_COLLISION/);
    const parent = { ...field, name: 'rows', shape: 'array' as const };
    const child = {
      ...field,
      path: '/fields/0/fields/0',
      bindings: [{ pointer: '/rows/0/title', dataModel: ['rows', 0, 'title'], companion: false }],
    };
    const nested = contract({
      rows: {
        kind: 'array',
        nullable: false,
        items: { kind: 'object', nullable: false, properties: { title: text }, unknownProperties: 'declared' },
      },
    });
    const array = contract({ rows: { kind: 'array', nullable: false, items: text } });
    const repeat = { ...parent, bindings: [{ pointer: '/rows', dataModel: ['rows'], companion: false }] };
    const template = {
      ...field,
      name: undefined,
      bindings: [],
      rowTemplate: true,
      path: '/fields/0/definition/fields/0',
    };
    assert.equal(compareField(repeat, array, [repeat, template]).change, 'unchanged');
    assert.equal(compareField(template, array, [repeat, template]).change, 'unchanged');
    assert.equal(compareField(repeat, array, [repeat, { ...template, shape: 'boolean' }]).change, 'reshaped');
    assert.equal(
      compareField(
        { ...repeat, checkbox: true, options: ['lost'] },
        contract({ rows: { kind: 'array', nullable: false, items: { ...text, enum: ['allowed'] } } }),
        []
      ).change,
      'narrowed'
    );
    assert.equal(compareField(child, nested, [parent, child]).change, 'unchanged');
    assert.equal(compareField({ ...child, shape: 'boolean' }, nested, [parent, child]).change, 'reshaped');
  });

  it('keeps a failed namespace and private routes out of the rest of the capture', async () => {
    const secret = '0123456789abcdef'.repeat(2);
    const paths = ['/:branding/:portal/record/delete(/*)', '/:branding/:portal/webhook/' + secret + '/apiKey/:private'];
    const db = {
      version: () => '9.0.4',
      getSiblingDB: () => db,
      getCollectionInfos: () => [
        { name: 'a', type: 'collection' },
        { name: 'report', type: 'view' },
        { name: 'z', type: 'collection' },
      ],
      getCollection: (name: string) => ({
        getIndexes: () => {
          if (name === 'a') throw Error(secret);
          return [];
        },
        countDocuments: () => 1,
      }),
      role: { find: () => ({ toArray: () => [{ _id: 1, name: 'Admin' }] }) },
      pathrule: { find: () => ({ toArray: () => paths.map(path => ({ path, role: 1 })) }) },
    };
    let output = '';
    await runInNewContext(inventoryScript(), {
      db,
      process: { env: { REDBOX_SOURCE_VERSION: '4.6.1' } },
      print: (s: string) => (output = s),
    });
    assert(!output.includes(secret));
    const report = JSON.parse(output);
    assert.equal(report.rules[0].path, paths[0]);
    assert.equal(report.rules[1].path, '/:branding/:portal/webhook/redacted/redacted/redacted');
    assert.equal(report.missing.filter((code: string) => code === 'path-redacted').length, 3);
    assert.deepEqual(report.views[0], { store: 'portal', name: 'report' });
    assert.equal(report.collections[0].error, 'collection-read');
    assert.equal(report.collections[1].count, 1);
  });

  it('rejects arbitrary inventory data and flags incomplete, stale or mismatched captures', () => {
    const root = mkdtempSync(join(tmpdir(), 'capture-'));
    const file = join(root, 'inventory.json');
    const input = {
      version: 1,
      server: '9.0.4',
      sourceVersion: '4.6.1',
      capturedAt: '2025-01-01T00:00:00.000Z',
      brands: [],
      collections: [],
      rules: [],
      records: [],
      jobs: [],
      missing: ['storage.record'],
      attachments: { store: 'fs', count: 0, bytes: 0 },
    };
    try {
      writeFileSync(file, JSON.stringify(input));
      assert.deepEqual(liveEvidence(file, '4.6.0', Date.parse('2025-01-03')).issues, [
        'STALE_INVENTORY',
        'SOURCE_VERSION_REVIEW',
        'MISSING_STORE',
        'INCOMPLETE_INVENTORY',
      ]);
      writeFileSync(file, JSON.stringify({ ...input, metadata: 'private' }));
      assert.throws(() => liveEvidence(file), /^Error: Invalid live inventory$/);
    } finally {
      unlinkSync(file);
      rmdirSync(root);
    }
  });
});
