import { missingOperations, readScenarios } from '../../src/hook-migration/record-runtime';
import { migrationSource, validFormId, upgradeSchema } from '../../src/hook-migration/upgrade';
import { LegacyFormGraph } from '@researchdatabox/redbox-core/dist/visitor/migration-contracts';
import { summaryFields } from '../../src/hook-migration/legacy-fields';
import { domainOf } from '../../src/hook-migration/value-domain';
import { strict as assert } from 'node:assert';
import { readFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RecordContract, ContractNode } from '@researchdatabox/redbox-core';
import { compareField } from '../../src/hook-migration/records';
import { runInNewContext } from 'node:vm';
import { inventoryScript, liveEvidence } from '../../src/hook-migration/live-inventory';

describe('compatibility evidence', () => {
  function samples(component: string, definition: Record<string, unknown>) {
    const graph = new LegacyFormGraph({ fields: [{ class: component, definition: { name: 'field', ...definition } }] });
    return domainOf(summaryFields(graph)[0]);
  }

  it('samples omitted and explicit v4.6.1 defaults identically for every supported component', () => {
    const defaults: Record<string, Record<string, unknown>> = {
      TextField: { controlType: 'textbox', type: '' },
      TextArea: { value: '' },
      Toggle: { type: 'checkbox', value: false },
      SelectionField: { controlType: '', storeValueAndLabel: false },
      VocabField: {
        disableEditAfterSelect: true,
        restrictToSelection: false,
        storeLabelOnly: false,
        storeFreeTextAsString: false,
        stringLabelToField: 'dc_title',
        fieldNames: [],
      },
      DataLocation: {
        value: [],
        defaultSelect: 'confidential',
        dataTypes: ['url', 'physical', 'file', 'attachment'].map(value => ({ value })),
      },
    };
    for (const [component, explicit] of Object.entries(defaults)) {
      const base = component === 'SelectionField' ? { options: [{ value: 'a' }, { value: 'b' }] } : {};
      const omitted = samples(component, base);
      assert(omitted.length > 0, component);
      assert.deepEqual(omitted, samples(component, { ...base, required: false, ...explicit }), component);
    }
    const lookup = { storeLabelOnly: true };
    const cleared = (options: Record<string, unknown>) =>
      samples('VocabField', { ...lookup, ...options }).find(sample => sample.kind === 'cleared')!.value;
    assert.equal(cleared({}), null);
    assert.equal(cleared({ disableEditAfterSelect: true }), null);
    assert.deepEqual(Object.keys(cleared({ disableEditAfterSelect: false }) as object), []);
    assert.equal(cleared({ disableEditAfterSelect: false, forceLookupOnly: true }), null);
  });

  it('samples only reachable empty selections', () => {
    for (const controlType of ['radio', 'dropdown']) {
      const options = [{ value: 'private' }, { value: 'public' }];
      const selected = { controlType, options, defaultValue: 'private' };
      assert(!samples('SelectionField', selected).some(s => s.value === ''));
      assert(samples('SelectionField', { controlType, options }).some(s => s.kind === 'initial' && s.value === ''));
      assert(
        samples('SelectionField', { ...selected, options: [...options, { value: '' }] }).some(s => s.value === '')
      );
    }
    assert(
      samples('SelectionField', { controlType: 'checkbox', options: [{ value: 'a' }] }).some(
        s => s.kind === 'cleared' && Array.isArray(s.value) && !s.value.length
      )
    );
  });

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
    const { transformReviewedRecord } = require('@researchdatabox/redbox-core');
    const move = (metadata: Record<string, unknown>) => transformReviewedRecord(
      { metadata, metaMetadata: { type: 'plan', form: 'form' }, workflow: { stage: 'draft' } },
      [{ from: ['plan', 'draft', 'form'], to: ['plan', 'draft', 'form'], known: ['title'],
        moves: [{ source: moved.source[0], target: moved.target[0], shape: moved.shape }] }]
    ).metadata;
    assert.deepEqual(move(record), { title: 'private' });
    assert.deepEqual(record, { old: 'private' });
    assert.throws(() => move({ ...record, title: 'existing' }), /RECORD_MOVE_REVIEW/);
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

describe('reviewed upgrade constraints', () => {
  const rule: import('@researchdatabox/redbox-core').UpgradeRule = {
    from: ['legacy', 'draft', 'draft'],
    to: ['rdmp', 'draft', 'draft'],
    moves: [{ source: 'old', target: 'title', shape: 'string' }],
    known: ['title'],
  };

  it('rejects chained contexts, ambiguous moves and unrelated consumer patches', () => {
    const plan = { identity: { name: 'demo' }, upgrade: { consumers: [] } } as any;
    assert.throws(() => migrationSource(plan, [rule, { ...rule, from: rule.to }]), /AMBIGUOUS_CONTEXT/);
    assert.throws(() => migrationSource(plan, [{ ...rule, moves: [...rule.moves, ...rule.moves] }]), /AMBIGUOUS_MOVE/);
    plan.upgrade.consumers.push({ model: 'report', key: 'test', field: 'columns', source: 'other', target: 'title' });
    assert.throws(() => migrationSource(plan, [rule]), /CONSUMER_REVIEW/);
  });

  it('accepts only data-only role probes and redacts malformed input', () => {
    const dir = mkdtempSync(join(tmpdir(), 'roles-'));
    const file = join(dir, 'scenarios.json');
    const probe = {
      type: 'rdmp',
      from: 'draft',
      to: 'review',
      operation: 'submit-review',
      allowed: 'Researcher',
      denied: 'Guest',
      locked: 'reserved',
      invalid: 'title',
    };
    try {
      writeFileSync(file, JSON.stringify([probe]));
      assert.deepEqual(readScenarios(file), [probe]);
      const names = { type: '2026 Study.v2', from: 'Draft 1', to: '2.peer review' };
      const roles = ['Chief Investigator', 'Research & Development (AU)'];
      for (const [allowed, denied] of [[roles[0], roles], [roles, roles[0]]]) {
        const scenario = { ...probe, ...names, allowed, denied };
        writeFileSync(file, JSON.stringify([scenario]));
        assert.deepEqual(readScenarios(file), [scenario]);
      }
      const dotted = { ...probe, operation: 'save.draft', to: undefined };
      writeFileSync(file, JSON.stringify([dotted]));
      const cases = readScenarios(file);
      assert.equal(cases[0].operation, 'save.draft');
      const steps = { draft: { config: { form: 'draft' } } };
      const policies = { 'save.draft': {} };
      assert.equal(missingOperations('rdmp', steps, {}, policies, []).length, 1);
      assert.deepEqual(missingOperations('rdmp', steps, {}, policies, cases), []);
      const multi = { ...probe, allowed: ['Researcher', 'Admin'], denied: ['Guest', 'Viewer'] };
      writeFileSync(file, JSON.stringify([multi]));
      assert.deepEqual(readScenarios(file), [multi]);
      const peers = { ...probe, denied: probe.allowed, deniedActorSource: 'firstEditor', actorSource: 'creator' };
      writeFileSync(file, JSON.stringify([peers]));
      assert.deepEqual(readScenarios(file), [peers]);
      for (const actorSource of ['creator', 'firstEditor']) {
        writeFileSync(file, JSON.stringify([{ ...probe, actorSource }]));
        assert.equal(readScenarios(file)[0].actorSource, actorSource);
      }
      for (const extra of [
        { operation: '.draft' },
        { operation: 'save:draft' },
        { operation: 'constructor' },
        { operation: 'a'.repeat(65) },
        { allowed: [] },
        { allowed: ['Chief Investigator', 'Chief Investigator'] },
        { denied: 'Chief\nInvestigator' },
        { denied: ['Guest', '  '] },
        { allowed: ' Admin' },
        { denied: 'constructor' },
        { allowed: '../Admin' },
        { from: 'draft.__proto__' },
        { to: 'review/other' },
        { type: 'token' },
        { locked: 'Chief Investigator' },
        { denied: ['Guest', 'Guest'] },
        { allowed: ['Admin', '__proto__'] },
        { actorSource: 'PRIVATE_SENTINEL' },
        { locked: '__proto__' },
        { url: 'PRIVATE_SENTINEL' },
        { invalid: 'token' },
      ]) {
        writeFileSync(file, JSON.stringify([{ ...probe, ...extra }]));
        assert.throws(
          () => readScenarios(file),
          e => e instanceof Error && e.message === 'RECORD_SCENARIOS_REVIEW'
        );
      }
    } finally {
      unlinkSync(file);
      rmdirSync(dir);
    }
  });
});

describe('runtime operation coverage', () => {
  const draft = {
    type: 'rdmp',
    from: 'draft',
    to: 'review',
    operation: 'submit-review',
    allowed: 'Researcher',
    denied: 'Guest',
    locked: 'reserved',
    invalid: 'title',
  };
  const review = { ...draft, from: 'review', to: 'final', operation: 'submit-final' };
  const finalSave = { ...review, from: 'final', to: undefined };
  const button = ({ operation, to }: typeof draft) => ({
    class: 'SaveButtonComponent',
    config: { operation, targetStep: to },
  });
  const steps = Object.fromEntries(['draft', 'review', 'final'].map(form => [form, { config: { form } }]));
  const forms = {
    draft: { componentDefinitions: [button(draft)] },
    review: { componentDefinitions: [button(review)] },
    final: { validationOperations: { 'submit-final': { allowedTargetSteps: ['final'] } } },
  };
  it('requires the final transition even with a probe for the same record type', () => {
    assert.match(JSON.stringify(missingOperations('rdmp', steps, forms, {}, [draft])), /submit-final/);
    assert.deepEqual(missingOperations('rdmp', steps, forms, {}, [draft, review, finalSave]), []);
  });
  it('requires an in-place save even when the operation restricts targets', () => {
    assert.deepEqual(missingOperations('rdmp', steps, forms, {}, [draft, review]), [
      JSON.stringify(['rdmp', 'final', 'submit-final', null]),
    ]);
    assert.match(JSON.stringify(missingOperations('rdmp', steps, forms, { publish: {} }, [draft, review])), /publish/);
  });
  it('requires explicit create coverage independently of a named update', () => {
    const update = { ...draft, to: undefined, operation: 'update' };
    const starting = { draft: { ...steps.draft, starting: true } };
    const create = { create: { mode: 'shadow' } };
    for (const missing of [
      missingOperations('rdmp', starting, { draft: {} }, create, [update]),
      missingOperations('rdmp', starting, { draft: { validationOperations: create } }, {}, [update]),
    ])
      assert.match(JSON.stringify(missing), /create/);
    assert.deepEqual(
      missingOperations('rdmp', starting, { draft: {} }, create, [{ ...update, operation: 'create' }]),
      []
    );
  });
  it('requires an unnamed target submission when the button omits its operation', () => {
    const submit = { ...draft, operation: undefined };
    const componentDefinitions = [{ class: 'SaveButtonComponent', config: { targetStep: submit.to } }];
    const linked = { draft: { componentDefinitions } };
    assert.equal(missingOperations('rdmp', steps, linked, {}, [draft]).length, 1);
    assert.deepEqual(missingOperations('rdmp', steps, linked, {}, [submit]), []);
  });
  it('requires guarded pairs even without a button or named operation', () => {
    const guards = { draft: { review: true }, review: { draft: { roles: ['Admin'] } } };
    const reverse = { ...review, to: 'draft', operation: undefined };
    const forward = { ...draft, operation: undefined };
    assert.equal(missingOperations('rdmp', steps, forms, {}, [draft, review, finalSave], guards).length, 2);
    assert.deepEqual(
      missingOperations('rdmp', steps, forms, {}, [draft, forward, review, finalSave, reverse], guards),
      []
    );
  });
  it('accepts an update-only probe and stock dotted form IDs', () => {
    const update = { ...draft, to: undefined, operation: 'update' };
    assert.deepEqual(missingOperations('rdmp', { draft: steps.draft }, { draft: {} }, {}, [update]), []);
    const explicit = { draft: { validationOperations: { update: {} } } };
    assert.deepEqual(missingOperations('rdmp', { draft: steps.draft }, explicit, {}, [update]), []);
    assert.match(
      JSON.stringify(
        missingOperations('rdmp', { draft: steps.draft }, explicit, {}, [{ ...update, operation: undefined }])
      ),
      /update/
    );
    const id = 'dataRecord-1.0-draft';
    assert(validFormId(id));
    assert(!validFormId('../draft'));
    const context = ['rdmp', 'draft', id];
    assert(
      upgradeSchema.safeParse({
        fingerprint: '0'.repeat(64),
        contexts: [{ from: context, to: context }],
        consumers: [],
      }).success
    );
  });
  it('uses the browser entry points for all saves, including first-save transitions', () => {
    const source = readFileSync(join(__dirname, '../../templates/record-runtime.cjs'), 'utf8');
    assert.doesNotMatch(source, /RecordsService\.(?:create|updateMeta)\(/);
    assert.match(source, /'getForm'/);
    assert.match(source, /oid \? 'update' : 'create'/);
    assert.match(source, /targetStep: to/);
  });
});

describe('shadow diagnostic output', () => {
  it('prints counts and requires enforce even for a clean diagnostic pass', async () => {
    const { Command } = require('commander');
    const { registerHookMigration } = require('../../src/commands/migrate-hook');
    const verification = require('../../src/hook-migration/verify');
    const original = verification.verify;
    const write = process.stdout.write;
    const exit = process.exitCode;
    try {
      for (const shadow of [[], [{ operation: 'update', rule: 'required', count: 2 }]]) {
        let output = '';
        process.stdout.write = (chunk: string | Uint8Array) => {
          output += chunk;
          return true;
        };
        verification.verify = async (...args: unknown[]) => {
          assert.equal(args[5], true);
          return { shadow, runtimeChecked: false };
        };
        const program = new Command();
        registerHookMigration(program);
        await program.parseAsync(
          [
            'migrate-hook',
            'verify',
            '--plan',
            'plan.json',
            '--integration',
            '--records',
            'samples',
            '--diagnostic-shadow',
          ],
          { from: 'user' }
        );
        assert.equal(process.exitCode, 2);
        assert(output.includes('ENFORCE_REQUIRED'));
        assert(output.includes('shadow ' + JSON.stringify(shadow)));
        assert(!output.includes('enforced record checks passed'));
      }
    } finally {
      verification.verify = original;
      process.stdout.write = write;
      process.exitCode = exit;
    }
  });
});

describe('untouched form submissions', () => {
  const { untouchedBody, MetadataDrift } = require('../../templates/record-runtime.cjs');
  const dropdown = (value: unknown, options: string[], placeholder = '') => ({
    name: 'visibility',
    model: { config: { value } },
    component: { class: 'DropdownInputComponent', config: { options: options.map(value => ({ value })), placeholder } },
  });

  it('uses resolved values, blank choices, placeholders and first-option defaults', () => {
    const submit = (field: unknown) => untouchedBody({ componentDefinitions: [field] }).visibility;
    assert.equal(submit(dropdown('existing', ['first'])), 'existing');
    assert.equal(submit(dropdown(undefined, ['first', ''])), '');
    assert.equal(submit(dropdown(null, ['first'], 'Select')), '');
    assert.equal(submit(dropdown('', ['first'])), 'first');
    assert.equal(submit(dropdown(undefined, [])), null);
  });

  it('flattens enabled controls through model-less tabs, groups and accordion panels', () => {
    const note = 'redbox:retentionPeriod_dc:date_skos:note';
    const container = (name: string, config: object) => ({ name, component: { config } });
    const pane = (...componentDefinitions: unknown[]) => container('pane', { componentDefinitions });
    const field = (value: unknown) => ({ ...dropdown(value, ['']), name: note });
    for (const value of [undefined, 'heritage']) {
      const group = container('group', {
        componentDefinitions: [
          field(value),
          container('inactive', { disabled: true, componentDefinitions: [dropdown('hidden', [])] }),
          container('', { componentDefinitions: [dropdown('unnamed', [])] }),
        ],
      });
      const accordion = container('accordion', { panels: [pane(group)] });
      const tabs = container('tabs', { tabs: [{}, pane(accordion), pane(field('duplicate'))] });
      const submitted = untouchedBody({ componentDefinitions: [tabs] });
      assert.deepEqual(submitted, { [note]: value ?? '' });
      const before = value === undefined ? {} : { [note]: value };
      assert.deepEqual(new MetadataDrift(before, submitted).fields, value === undefined ? [note] : []);
    }
  });

  it('retains the boundary of a modeled container', () => {
    const value = { visibility: 'saved' };
    const group = {
      name: 'details',
      component: { config: { componentDefinitions: [dropdown(undefined, [''])] } },
      model: { config: { value } },
    };
    assert.deepEqual(untouchedBody({ componentDefinitions: [group] }), { details: value });
  });

  it('omits disabled and presentation controls and reports only changed field names', () => {
    const disabled = { ...dropdown('private', []), name: 'locked' };
    Object.assign(disabled.model.config, { disabled: true });
    const stored = untouchedBody({
      componentDefinitions: [
        disabled,
        { name: 'status' },
        dropdown(undefined, ['']),
        { name: 'title', model: { config: { value: 'resolved' } }, component: { config: {} } },
      ],
    });
    assert.deepEqual(stored, { title: 'resolved', visibility: '' });
    const drift = new MetadataDrift({ title: 'private', removed: true }, stored);
    assert.deepEqual(drift.fields, ['removed', 'title', 'visibility']);
    assert.equal(drift.message, 'RECORD_METADATA_DRIFT');
    assert(!JSON.stringify(drift).includes('private'));
    assert.deepEqual(new MetadataDrift(stored, structuredClone(stored)).fields, []);
  });
});
