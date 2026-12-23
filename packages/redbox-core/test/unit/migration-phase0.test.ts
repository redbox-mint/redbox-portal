import assert from 'node:assert/strict';
import { consoleLogger as logger, handlebarsCompile, jsonataCompile } from '@researchdatabox/sails-ng-common';
import {
  ClientFormConfigVisitor,
  ConstructFormConfigVisitor,
  LegacyFormGraph,
  MigrationOverridesSchema,
  MigrationReportSchema,
  migrationReport,
  migrateFormConfigVerify,
  MigrationV4ToV5FormConfigVisitor,
} from '../../src';
import { verifyMigrationTemplates } from '../../src/visitor/migration-verification';
const Field = require('../resources/v4-migration/field-base.cjs');
const fixtures = require('../resources/v4-migration/fixtures.cjs');

describe('v4.6.1 behavioural reference', () => {
  it('compares legacy subscription output with migrated v5 JSONata', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    const migrated = await visitor.start({ data: fixtures.metadata });
    await migrateFormConfigVerify(migrated, logger);
    const legacy = new Field({
      ...fixtures.metadata.fields[3].definition,
      utilityService: { getPropertyFromObject: (data: any, config: any) => data[config.field] },
    });
    const expression = (name: string, index: number) =>
      jsonataCompile(
        (migrated.componentDefinitions.find(c => c.name === name) as any).expressions[index].config.template
      );
    for (const value of [{ title: 'Example' }, { title: '' }, {}]) {
      legacy.reacted = undefined;
      legacy.fire('first', 'onValueUpdate', value);
      assert.deepEqual(await expression('title', 0).evaluate({ event: { value } }), legacy.reacted?.value);
    }
    assert.equal(await expression('first', 0).evaluate(fixtures.create), 'example');
    // Characterise current unguarded output until the related-record synthesis phase.
    for (const value of fixtures.selectors)
      assert.deepEqual(await expression('first', 1).evaluate({ event: { value } }), value.oid ?? value);
  });

  it('distinguishes null controls, restores all validators and preserves action return semantics', () => {
    const field = new Field(fixtures.visibility);
    field.fire('driver', 'changed', null);
    assert.equal(field.visible, false);
    assert.deepEqual(field.formModel.validators, []);
    assert.equal(field.reacted.value, null);
    field.fire('driver', 'changed', undefined);
    assert.deepEqual(field.formModel.validators, ['required', 'pattern']);
    const sideEffect = new Field({ visibilityCriteria: 'yes', subscribe: { driver: { changed: fixtures.pipeline } } });
    sideEffect.fire('driver', 'changed', 'yes');
    assert.equal(sideEffect.visible, false);
    assert.equal(sideEffect.reacted, undefined);
    const criteria = new Field({
      visibilityCriteria: fixtures.criteria,
      matches: (...args: any[]) => String(args.length === 1),
      subscribe: fixtures.visibility.subscribe,
    });
    criteria.fire('driver', 'changed', 'yes');
    assert.equal(criteria.visible, true);
  });

  it('renames published fields and distinguishes per-entry actions from array actions', () => {
    const source = new Field(fixtures.graph.fields[5].definition);
    source.fire('this', undefined, [{ label: 'Example' }, {}]);
    assert.deepEqual(source.published.value, [{ title: 'Example' }]);
    for (const dataAsArray of [true, false]) {
      const field = new Field({
        shape: (v: any) => (Array.isArray(v) ? 'array' : v.title),
        subscribe: { driver: { changed: [{ action: 'shape', targetProperty: 'result', dataAsArray }] } },
      });
      field.fire('driver', 'changed', source.published.value);
      assert.deepEqual(field.result, dataAsArray ? 'array' : ['Example']);
      assert.equal(field.reacted, undefined);
    }
    const field = new Field({
      fieldMap: { choice: { field: { value: ['no'] } } },
      subscribe: { driver: { changed: [fixtures.update] } },
    });
    field.fire('driver', 'changed', 'yes');
    assert.equal(field.visible, false);
  });
});

describe('migration verification and contracts', () => {
  it('constructs and delivers both modes to the client visitor with sample view metadata', async () => {
    const sinon = require('sinon');
    const construct = sinon.spy(ConstructFormConfigVisitor.prototype, 'start');
    const client = sinon.spy(ClientFormConfigVisitor.prototype, 'start');
    try {
      const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
      const form = await visitor.start({
        data: { name: 'sample', fields: [{ class: 'TextField', definition: { name: 'title' } }] },
      });
      await migrateFormConfigVerify(form, logger);
      for (const spy of [construct, client])
        assert.deepEqual(
          spy.args.map(([options]: any[]) => options.formMode),
          ['edit', 'view']
        );
      assert.equal(construct.args[1][0].record.title, 'Example');
    } finally {
      construct.restore();
      client.restore();
    }
  });
  it('keeps the renamed heading and its hidden view companion distinct', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    const form = await visitor.start({
      data: {
        name: 'sample',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            viewOnly: true,
            definition: { name: 'title', type: 'h1' },
          },
        ],
      },
    });
    const [heading, companion] = visitor.graph.resolve('title', 'view')[0].bindings;
    assert.equal(heading.pointer, '/' + form.componentDefinitions[0].name);
    assert.equal(companion.pointer, '/title');
    assert.equal(companion.companion, true);
    assert.notEqual(heading.pointer, companion.pointer);
  });
  it('resolves nested pointers independently of metadata paths', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    await visitor.start({ data: fixtures.nested });
    const binding = visitor.graph.resolve('contact', 'edit')[0].bindings[0];
    assert.deepEqual(binding.dataModel, ['person', 'email']);
    assert.equal(binding.pointer, '/tabs/about/person/email');
  });
  it('tracks modes, chains, collisions, cycles, explicit undefined and redaction', () => {
    const graph = new LegacyFormGraph(fixtures.graph);
    assert.equal(graph.resolve('pair', 'edit').length, 1);
    assert.equal(graph.resolve('pair', 'view')[0].raw.viewOnly, true);
    const outgoing = graph.outgoing(graph.resolve('driver', 'edit')[0], 'edit');
    assert.equal(outgoing.length, 2);
    assert.deepEqual(outgoing[0].publishFields, [{ title: 'label' }]);
    assert.equal(graph.resolve('row', 'edit')[0].repeatableDescendant, true);
    assert.equal(graph.resolve('dependent', 'edit')[0].hasVisibilityCriteria, true);
    assert(graph.edges.some(e => e.source === 'first' && e.target.name === 'second'));
    assert([...graph.diagnostics('view').values()].includes('Unresolved source'));
    const report = migrationReport(graph, { version: 1 }, true);
    assert.equal(report.rules.length, graph.edges.length + 4);
    assert(report.rules.every(r => !('snippet' in r)));
    assert(report.warnings.some(w => w.message.includes('server validation')));
    assert(!MigrationReportSchema.safeParse({ ...report, rules: [{ status: 'unknown' }] }).success);
    assert(!MigrationOverridesSchema.safeParse({ version: 1, typo: true }).success);
    assert(MigrationOverridesSchema.safeParse({ version: 1, expressions: { '/a': { visibility: 'true' } } }).success);
    const cycle = new LegacyFormGraph({
      fields: ['a', 'b', 'b'].map(name => ({ name, subscribe: { a: { change: [] }, b: { change: [] } } })),
    });
    assert([...cycle.diagnostics('edit').values()].includes('Dependency cycle'));
    assert([...cycle.diagnostics('edit').values()].includes('Ambiguous source'));
  });
  it('checks extracted JSONata, eager Handlebars syntax and registered helpers', async () => {
    const check = (value: string, kind: 'handlebars' | 'jsonata' = 'jsonata') =>
      verifyMigrationTemplates([{ key: ['sample'], kind, value }]);
    for (const code of ['$missing(1)', '($eval := 1; true)', '$jsonata("x")', '('])
      await assert.rejects(check(code), /Invalid jsonata/);
    await check('($f := function($x){$trim($x)}; $f(" a "))');
    await check('$guessNameParts("Example")');
    for (const code of ['{{#if x}}', '{{unregistered title}}'])
      await assert.rejects(check(code, 'handlebars'), /Invalid handlebars/);
    const template = '{{#if title}}{{title}}{{/if}}';
    await check(template, 'handlebars');
    assert.equal(handlebarsCompile(template)({ title: 'A & B' }), 'A &amp; B');
  });
  it('rejects dangling pointers and malformed form validators through the public verifier', async () => {
    const frame: any = {
      name: 'sample',
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
      ],
    };
    const verify = (extra: any) => migrateFormConfigVerify({ ...frame, ...extra }, logger);
    await assert.rejects(
      verify({
        componentDefinitions: [
          { name: 'bad', component: { class: 'ContentComponent', config: { template: '{{#if x}}' } } },
        ],
      }),
      /Invalid handlebars/
    );
    await assert.rejects(
      verify({ behaviours: [{ conditionKind: 'jsonata', condition: '$bad()' }] }),
      /Invalid jsonata/
    );
    await assert.rejects(
      verify({ validators: [{ class: 'jsonata-expression', config: { expression: '$unknown()' } }] }),
      /Invalid jsonata/
    );
    await assert.rejects(
      verify({
        expressions: [{ config: { conditionKind: 'jsonpointer', condition: '/missing::field.value.changed' } }],
      }),
      /Unresolved component/
    );
    for (const config of [
      { fieldPath: '/missing' },
      { fieldId: '/missing' },
      { values: [{ fieldPath: '/missing' }] },
    ]) {
      await assert.rejects(
        verify({ behaviours: [{ condition: '/title::field.value.changed', actions: [{ config }] }] }),
        /Unresolved component/
      );
    }
  });
});
