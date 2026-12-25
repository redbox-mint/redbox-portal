import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RecordContract, ContractNode } from '@researchdatabox/redbox-core';
import { compareField, transform } from '../../src/hook-migration/records';
import { liveEvidence } from '../../src/hook-migration/live-inventory';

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
    assert.equal(check({ title: text }), 'unchanged');
    assert.equal(check({ title: { ...text, enum: ['allowed'] } }), 'narrowed');
    assert.equal(check({ title: { ...text, scalarType: 'boolean' } }), 'reshaped');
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
    assert.equal(compareField(child, nested, [parent, child]).change, 'unchanged');
    assert.equal(compareField({ ...child, shape: 'boolean' }, nested, [parent, child]).change, 'reshaped');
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
