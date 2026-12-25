import assert from 'node:assert/strict';
import { consoleLogger as logger, handlebarsCompile, jsonataCompile } from '@researchdatabox/sails-ng-common';
import {
  ClientFormConfigVisitor,
  ConstructFormConfigVisitor,
  LegacyFormGraph,
  TemplateFormConfigVisitor,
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
  it('uses v4 lookup defaults, target keys and mixed free-text storage', () => {
    const graph = new LegacyFormGraph({
      fields: [
        { fieldNames: ['id', { label: 'metadata.title' }] },
        { storeLabelOnly: true },
        { storeFreeTextAsString: true },
      ].map(definition => ({ class: 'VocabField', definition })),
    });
    const fields = [...graph.fields.values()];
    assert.deepEqual(fields.map(field => field.shape), ['object', 'string', 'unknown']);
    assert.deepEqual(fields[0].vocabKeys, ['id', 'label', 'dc_title']);
  });

  it('distinguishes specialist shapes from an unsupported control with an empty default', () => {
    const classes = ['DataLocation', 'RelatedFileUpload', 'ANDSVocab', 'PublishDataLocationSelector', 'MapField', 'Custom'];
    const graph = new LegacyFormGraph({
      fields: classes.map(name => ({ class: name, definition: { name, defaultValue: '' } })),
    });
    assert.deepEqual([...graph.fields.values()].map(field => field.shape),
      ['array', 'array', 'array', 'array', 'object', 'unknown']);
  });

  it('compares legacy subscription output with migrated v5 JSONata', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    const migrated = await visitor.start({ data: fixtures.metadata });
    await migrateFormConfigVerify(migrated, logger);
    const bus = { events: new Map(), pending: [] };
    const source = new Field(
      {
        name: 'first',
        publish: { onValueUpdate: { modelEventSource: 'valueChanges', fields: [{ title: 'label' }] } },
      },
      bus
    );
    const legacy = new Field(
      {
        ...fixtures.metadata.fields[3].definition,
        utilityService: { getPropertyFromObject: (data: any, config: any) => data[config.field] },
      },
      bus
    );
    const expression = (name: string, index: number) =>
      jsonataCompile(
        (migrated.componentDefinitions.find(c => c.name === name) as any).expressions[index].config.template
      );
    const changes: unknown[] = [];
    legacy.formModel.valueChanges.subscribe((v: unknown) => changes.push(v));
    const title = expression('title', 0);
    const target = (migrated.componentDefinitions.find(c => c.name === 'title') as any).expressions[0].config;
    assert.equal(target.target, 'model.value');
    assert.equal(target.condition, '/first::field.value.changed');
    const model = { value: undefined as unknown };
    const states = [];
    for (const metadata of [{ label: 'Example' }, {}, { label: '' }, { label: 'Next' }]) {
      source.setValue(metadata);
      const value = source.published.value;
      model.value = await title.evaluate({ event: { value }, formData: { title: model.value } });
      assert.equal(legacy.formModel.value, legacy.value);
      states.push([legacy.value, model.value]);
    }
    assert.deepEqual(states, [
      ['Example', 'Example'],
      ['Example', 'Example'],
      ['', ''],
      ['Next', 'Next'],
    ]);
    assert.deepEqual(changes, []);
    legacy.setValue(undefined);
    assert.equal(legacy.formModel.value, undefined);
    assert.deepEqual(changes, [undefined]);
  });

  it('initialises visibility on form load and flushes after the outermost model change', () => {
    const bus = { events: new Map(), pending: [] };
    const source = new Field(
      {
        name: 'toggle',
        value: false,
        subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } },
        publish: { onValueUpdate: { modelEventSource: 'valueChanges' } },
      },
      bus
    );
    const dependent = new Field(
      {
        name: 'dependent',
        visibilityCriteria: true,
        validators: ['required', 'pattern'],
        subscribe: {
          toggle: {
            onValueLoaded: [{ action: 'setVisibility' }],
            onValueUpdate: [{ action: 'setVisibility' }],
          },
        },
      },
      bus
    );
    source.value = Field.setToggle({ value: false }, true);
    source.fire('form', 'onFormLoaded', true);
    assert.equal(source.reacted, undefined);
    assert.equal(source.value, false);
    assert.equal(dependent.visible, false);
    assert.deepEqual(dependent.formModel.validators, []);
    const beforeFlush: boolean[] = [];
    source.formModel.valueChanges.subscribe(() => beforeFlush.push(dependent.visible));
    source.setValue(true);
    assert.equal(dependent.visible, true);
    assert.deepEqual(dependent.formModel.validators, ['required', 'pattern']);
    source.setValue(false);
    assert.deepEqual(beforeFlush, [false, true]);
    assert.equal(dependent.visible, false);
    assert.deepEqual(dependent.formModel.validators, []);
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
  it('reports the disabled rule on the edit link and keeps the hidden view pointer', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    const link = { class: 'LinkValueComponent', definition: { name: 'citation_url', disabledExpression: 'true' } };
    await visitor.start({ data: { name: 'sample', fields: [link] } });
    const [edit, companion] = visitor.graph.resolve('citation_url', 'edit')[0].bindings;
    assert.equal(edit.pointer, '/citation_url-link-value');
    assert.equal(companion.pointer, '/citation_url');
    assert.equal(companion.companion, true);
    assert.equal(migrationReport(visitor.graph).rules[0].pointer, edit.pointer);
  });
  it('reports indexed component and metadata paths for scalar and grouped rows', async () => {
    const title = { class: 'TextField', definition: { name: 'title', disabledExpression: 'true' } };
    const group = {
      class: 'Container',
      compClass: 'GenericGroupComponent',
      definition: { name: 'row', fields: [title] },
    };
    for (const row of [title, group]) {
      const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
      const rows = { class: 'RepeatableContainer', definition: { name: 'rows', fields: [row] } };
      await visitor.start({ data: { name: 'sample', fields: [rows] } });
      const pointer = row === title ? '/rows/0' : '/rows/0/title';
      assert.deepEqual(visitor.graph.resolve('title', 'edit')[0].bindings, [
        { pointer, dataModel: row === title ? ['rows', 0] : ['rows', 0, 'title'], companion: false },
      ]);
      assert.equal(migrationReport(visitor.graph).rules[0].pointer, pointer);
    }
  });
  it('records only the expanded contributor binding', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    await visitor.start({
      data: { name: 'sample', fields: [{ class: 'ContributorField', definition: { name: 'contributor_ci' } }] },
    });
    assert.deepEqual(visitor.graph.resolve('contributor_ci', 'edit')[0].bindings, [
      { pointer: '/contributor_ci', dataModel: ['contributor_ci'], companion: false },
    ]);
  });
  it('resolves nested pointers independently of metadata paths', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    await visitor.start({ data: fixtures.nested });
    const binding = visitor.graph.resolve('contact', 'edit')[0].bindings[0];
    assert.deepEqual(binding.dataModel, ['person', 'email']);
    assert.equal(binding.pointer, '/tabs/about/person/email');
  });
  it('infers v4 control shapes from classes, options and defaults', () => {
    const graph = new LegacyFormGraph({
      fields: [
        { class: 'Toggle' },
        { class: 'SelectionField', definition: { controlType: 'checkbox', options: [{ value: 'one' }] } },
        { class: 'SelectionField', definition: { controlType: 'radio', options: [{ value: false }] } },
        { class: 'SelectionField', definition: { storeValueAndLabel: true } },
        { definition: { defaultValue: [] } },
      ],
    });
    assert.deepEqual(
      [...graph.fields.values()].map(f => f.shape),
      ['boolean', 'array', 'boolean', 'object', 'array']
    );
  });
  it('inherits tab modes for sources, subscribers and diagnostics', () => {
    const form = structuredClone(fixtures.nested);
    const tab = form.fields[0].definition.fields[0];
    tab.editOnly = true;
    tab.definition.fields[0].definition.fields[0].definition.subscribe = {
      driver: { changed: [] },
      missing: { changed: [] },
    };
    form.fields.push({ definition: { name: 'driver', subscribe: { contact: { changed: [] } } } });
    const graph = new LegacyFormGraph(form);
    const driver = graph.resolve('driver', 'view')[0];
    assert.equal(graph.resolve('contact', 'view').length, 0);
    assert.equal(graph.outgoing(driver, 'edit').length, 1);
    assert.equal(graph.outgoing(driver, 'view').length, 0);
    assert.equal(graph.outgoing(graph.resolve('email', 'edit')[0], 'view').length, 0);
    assert.deepEqual([...graph.diagnostics('view').keys()], ['view:/fields/1:contact:changed']);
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
      fields: ['a', 'b', 'b'].map(name => ({
        definition: { name, subscribe: { a: { change: [] }, b: { change: [] } } },
      })),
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
    for (const code of ['{{#if x}}', '{{unregistered title}}', '{{#if downloadPrefix versionLabel}}file{{/if}}'])
      await assert.rejects(check(code, 'handlebars'), /Invalid handlebars/);
    const template = '{{#if title}}{{title}}{{/if}}';
    await check(template, 'handlebars');
    assert.equal(handlebarsCompile(template)({ title: 'A & B' }), 'A &amp; B');
  });
  it('extracts only explicitly typed JSONata conditions', async () => {
    const form = await new ConstructFormConfigVisitor(logger).start({
      formMode: 'edit',
      data: {
        name: 'sample',
        componentDefinitions: [],
        expressions: [
          { config: { condition: 'missing' } },
          { config: { condition: 'explicit', conditionKind: 'jsonata' } },
        ],
      } as any,
    });
    const templates = await new TemplateFormConfigVisitor(logger).start({ form });
    assert.deepEqual(
      templates.map(template => template.value),
      ['explicit']
    );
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
          {
            name: 'group',
            component: { class: 'GroupComponent', config: { componentDefinitions: frame.componentDefinitions } },
            overrides: { formModeClasses: { view: { component: 'ContentComponent', template: '{{#if content}}' } } },
          },
        ],
      }),
      /Invalid handlebars/
    );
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
    await assert.rejects(verify({ expressions: [{ config: { condition: 'missing' } }] }), /Invalid component pointer/);
    await verify({ expressions: [{ config: { condition: 'missing', conditionKind: 'jsonata' } }] });
    const logical = (fieldPath: string) => ({ fieldPathKind: 'logical', fieldPath });
    const behaviours = (config: any) => [{ condition: '::form.definition.ready', actions: [{ config }] }];
    await assert.rejects(verify({ behaviours: behaviours(logical('/title')) }), /must be repeatable/);
    const repeatable = {
      ...frame,
      componentDefinitions: [
        {
          name: 'rows',
          overrides: { formModeClasses: { view: { component: 'RepeatableComponent' } } },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                overrides: { formModeClasses: { view: { component: 'GroupComponent' } } },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        ...frame.componentDefinitions[0],
                        overrides: { formModeClasses: { view: { component: 'SimpleInputComponent' } } },
                      },
                      { name: 'note', component: { class: 'ContentComponent', config: { content: 'Note' } } },
                    ],
                  },
                },
                model: { class: 'GroupModel', config: {} },
              },
            },
          },
          model: { class: 'RepeatableModel', config: {} },
        },
      ],
      behaviours: behaviours({ values: [logical('/rows/title')] }),
    };
    const verifyLogical = (target: string) =>
      verify({ ...repeatable, behaviours: behaviours({ values: [logical(target)] }) });
    await assert.rejects(verifyLogical('/rows'), /must be repeatable/);
    await verifyLogical('/rows/0');
    await verifyLogical('/rows/0/title');
    const setNote = (fieldPathKind: string) =>
      verify({
        ...repeatable,
        behaviours: [
          {
            condition: '::form.definition.ready',
            actions: [
              { class: 'setUIProperty', config: { properties: [{ fieldPathKind, fieldPath: '/rows/0/note' }] } },
            ],
          },
        ],
      });
    await setNote('componentJsonPointer');
    await assert.rejects(setNote('logical'), /Unresolved component pointer/);
    await assert.rejects(verifyLogical('/rows/title'), /Unresolved component pointer/);
    await assert.rejects(verifyLogical('/rows/x/title'), /Unresolved component pointer/);
    await verify({ ...repeatable, behaviours: behaviours({ fieldPath: '/rows' }) });
    for (const reference of [
      (fieldPath: string) => ({ behaviours: behaviours({ fieldPath }) }),
      (fieldId: string) => ({ behaviours: behaviours({ fieldId }) }),
      (path: string) => ({ behaviours: [{ condition: path + '::field.value.changed', actions: [] }] }),
      (path: string) => ({ expressions: [{ config: { condition: path + '::field.value.changed' } }], behaviours: [] }),
    ]) {
      await verify({ ...repeatable, ...reference('/rows/0/title') });
      await assert.rejects(verify({ ...repeatable, ...reference('/rows/title') }), /Unresolved component pointer/);
    }
    await assert.rejects(verify(repeatable), /Unresolved component pointer .*rows\/title/);

    for (const mode of ['edit', 'view']) {
      const selector = { ...frame.componentDefinitions[0], name: 'selector', constraints: { allowModes: [mode] } };
      await assert.rejects(
        verify({
          componentDefinitions: [...frame.componentDefinitions, selector],
          expressions: [{ config: { condition: '/selector::field.value.changed' } }],
        }),
        /Unresolved component pointer .*selector/
      );
    }
    await verify({ expressions: [{ config: { condition: '::form.definition.ready' } }] });
    await verify({
      componentDefinitions: [
        ...frame.componentDefinitions,
        {
          ...frame.componentDefinitions[0],
          name: 'selector',
          constraints: { allowModes: ['edit'] },
          expressions: [{ config: { condition: '/selector::field.value.changed' } }],
        },
      ],
    });
    for (const fieldPath of ['missing', '/title::field.value.changed']) {
      await assert.rejects(
        verify({ behaviours: [{ condition: '::form.definition.ready', actions: [{ config: { fieldPath } }] }] }),
        /Invalid component pointer/
      );
    }
    for (const config of [
      { fieldPath: '/missing' },
      logical('/missing'),
      { values: [logical('/missing')] },
      { properties: [logical('/missing')] },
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
