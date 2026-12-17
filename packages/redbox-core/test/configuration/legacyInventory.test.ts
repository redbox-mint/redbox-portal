import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { ConfigurationError, loadPortalConfiguration } from '../../src/configuration';
import { baselineConfigurationFixtures } from './legacyInventoryTypes';

const evidence = resolve(__dirname, '../../../../test/fixtures/sails-retirement');
const inventory = JSON.parse(readFileSync(resolve(evidence, 'configuration-inventory.json'), 'utf8'));
const ledger = JSON.parse(readFileSync(resolve(evidence, 'configuration-acceptance.json'), 'utf8'));
const env = { REDBOX_SESSION_SECRET: 'configuration-inventory-synthetic-secret' };
const load = (config: Record<string, unknown>) =>
  loadPortalConfiguration({
    env,
    extensions: { providers: [{ name: 'baseline-inventory', root: '.', declaration: { apiVersion: 1, config } }] },
  });

// Historical scan published in 41049a6e0bd891c0ec16867034807cebb1a20673.
// Inventory blob 19fb309e561de0f747c0eca60282aa804e3649af, acceptance blob bdb097ce5c2437f457f42beff52222e4fb1de1b4.
// The original lists omit 240 core TypeScript files at 2a5a45947. Typing diagnostics describe the scan only.
// Pin the sanitized records in order, including reasons, references, source locators and historical dispositions.
function verifySnapshot(source: unknown, acceptance: unknown) {
  const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
  assert.equal(digest(source), 'e421ddc4fbedfa1e66d63ca22e23675f6d026fe4a3d5b7e29f1005747e8325f1');
  assert.equal(digest(acceptance), '743ee16a05b85cc99712739828f7eb927a2dc2da518f112667ca4cf60e77c789');
}

const retained = ledger.fixtures.filter((row: { classification: string }) => row.classification === 'retained');
const reusableIndex = retained.findIndex((row: { index: number }) => row.index === 109);
function runtimeConfig(index: number): Record<string, unknown> {
  const { name, sample } = inventory.fixtures[index];
  return { [name]: sample };
}

function expectedLiteral(index: number) {
  const config = runtimeConfig(index);
  if (index !== 109) return config;
  // The shared frame forbids model and layout on a reusable usage. Keep both on the runtime input.
  const definitions = structuredClone(inventory.fixtures[index].sample);
  const usage = definitions['contributor-permissions'][0].component.config.elementTemplate;
  assert.equal(usage.component.class, 'ReusableComponent');
  assert.equal(usage.model.class, 'GroupModel');
  assert.equal(usage.layout.class, 'DefaultLayout');
  assert(Object.hasOwn(definitions, usage.overrides.reusableFormName));
  delete usage.model;
  delete usage.layout;
  return { reusableFormDefinitions: definitions };
}

describe('complete source-derived baseline configuration inventory', () => {
  it('accounts for every source path, fixture, expression, environment read and excluded file', () => {
    assert.equal(inventory.baseline, 'a49366803164429f9d8bdd249dadcdf856c9d13e');
    assert.equal(ledger.baseline, inventory.baseline);
    assert.equal(new Set(inventory.scannedFiles).size, 3511);
    assert.equal(inventory.scannedFiles.length, 3511);
    assert.equal(inventory.entries.length, 5796);
    assert.equal(
      inventory.entries.reduce((sum: number, entry: { provenance: unknown[] }) => sum + entry.provenance.length, 0),
      11152
    );
    assert.equal(inventory.fixtures.length, 474);
    assert.equal(ledger.strictShapes.length, 4054);
    assert.equal(ledger.typingDiagnostics.length, 10);
    assert.equal(retained.length, 195);
    for (const name of ['unresolved', 'environmentReads', 'excludedFiles']) {
      for (const [index, row] of inventory[name].entries()) {
        for (const key of Object.keys(row)) assert.deepEqual(ledger[name][index][key], row[key]);
      }
    }
    for (const [index, fixture] of ledger.fixtures.entries()) {
      assert.equal(fixture.index, index);
      const source = inventory.fixtures[index];
      for (const key of ['file', 'line', 'name']) assert.equal(source[key], fixture[key]);
      assert.equal(Object.hasOwn(source, 'sample'), fixture.classification === 'retained');
    }
    verifySnapshot(inventory, ledger);
    assert.equal(ledger.entries.length, inventory.entries.length);
    assert.equal(ledger.fixtures.length, inventory.fixtures.length);
    assert.equal(ledger.unresolved.length, inventory.unresolved.length);
    assert.equal(ledger.environmentReads.length, inventory.environmentReads.length);
    assert.equal(ledger.excludedFiles.length, inventory.excludedFiles.length);
    for (const [index, cell] of ledger.entries.entries()) {
      assert.deepEqual(cell.path, inventory.entries[index].path);
      assert(cell.classification && cell.reason, cell.path.join('.'));
      assert(inventory.entries[index].provenance.length, cell.path.join('.'));
      if (cell.classification === 'retained') assert(cell.schema && cell.typed, cell.path.join('.'));
      if (cell.classification === 'migrated' || cell.classification === 'retired')
        assert.equal(cell.references.length, 2);
    }
    for (const cell of ledger.fixtures) assert(cell.classification && cell.reason, String(cell.index));
    for (const cell of [...ledger.unresolved, ...ledger.environmentReads, ...ledger.excludedFiles])
      assert(cell.owner && cell.disposition, cell.file);
    for (const cell of ledger.strictShapes) assert.equal(cell.references.length, 2);
    assert(ledger.strictShapes.some((cell: { path: string[] }) => cell.path.join('.') === 'api.max_requests'));
    assert.equal(baselineConfigurationFixtures.length, ledger.counts.fixtures.retained);
    assert.equal(ledger.typingBacklog.length, 5);
    for (const cell of ledger.typingBacklog) {
      assert.equal(cell.classification, 'B');
      assert(cell.baseline.file && cell.baseline.line && cell.baseline.declaration);
    }
    for (const cell of ledger.typingDiagnostics) {
      assert.equal(cell.classification, 'B');
      assert(ledger.typingBacklog.some((backlog: { key: string }) => backlog.key === cell.key));
    }
  });

  it('detects removed, substituted and reclassified historical records', () => {
    const entries = inventory.entries.slice();
    entries[0] = entries[1];
    assert.throws(() => verifySnapshot({ ...inventory, entries }, ledger), assert.AssertionError);
    assert.throws(
      () => verifySnapshot(inventory, { ...ledger, fixtures: ledger.fixtures.slice(1) }),
      assert.AssertionError
    );
    const fixtures = ledger.fixtures.slice();
    fixtures[109] = { ...fixtures[109], classification: 'inactive' };
    assert.throws(() => verifySnapshot(inventory, { ...ledger, fixtures }), assert.AssertionError);
  });

  for (const [typedIndex, fixture] of retained.entries()) {
    const typed = baselineConfigurationFixtures[typedIndex];
    it(`accepts baseline fixture ${fixture.index}: ${fixture.file} [${fixture.name}]`, async () => {
      const config = runtimeConfig(fixture.index);
      const before = structuredClone(config);
      assert.deepEqual(typed, expectedLiteral(fixture.index));
      assert(Object.isFrozen(await load(config)));
      assert.deepEqual(config, before);
      assert.deepEqual(typed, expectedLiteral(fixture.index));
    });
  }

  for (const mode of ['edit', 'view']) {
    it(`expands fixture 109 identically with and without redundant usage fields in ${mode} mode`, async () => {
      assert(mode === 'edit' || mode === 'view');
      const original = runtimeConfig(109);
      const normalized = baselineConfigurationFixtures[reusableIndex];
      assert.deepEqual(normalized, expectedLiteral(109));
      const before = structuredClone([original, normalized]);
      const render = async (config: Record<string, unknown>) => {
        const { reusableFormDefinitions: definitions } = await load(config);
        const result = await new ConstructFormConfigVisitor(nothingLogger).start({
          data: { name: 'institution', componentDefinitions: [definitions['contributor-permissions'][0]] },
          formMode: mode,
          reusableFormDefs: definitions,
        });
        assert.equal(result.componentDefinitions.length, 1);
        return result;
      };
      assert.deepEqual(await render(original), await render(normalized));
      assert.deepEqual([original, normalized], before);
    });
  }

  for (const [name, config] of Object.entries({
    'API numeric string': { api: { max_requests: '20' } },
    'SVG numeric string': { record: { form: { svgMaxBytes: '1024' } } },
    'prehydrate numeric string': { form: { prehydrate: { maxVocabSelections: '50' } } },
    'native session numeric string': { redboxSession: { ttl: '3600' } },
    'SMTP numeric string': { emailnotification: { settings: { serverOptions: { port: '1025' } } } },
    'native boolean string': { redboxSession: { stringify: 'false' } },
    'structured URL': { server: { publicUrl: { value: 'https://example.invalid' } } },
    'Mongo Map key': { storage: { mongodb: { indices: [{ key: new Map([['redboxOid', 1]]) }] } } },
    'Mongo entry array key': { storage: { mongodb: { indices: [{ key: [['redboxOid', 1]] }] } } },
    'unregistered executable': { api: { additionalClientConfig: { evaluate: () => true } } },
  })) {
    it(`documents and rejects ${name}`, async () => {
      await assert.rejects(load(config), ConfigurationError);
    });
  }
});
