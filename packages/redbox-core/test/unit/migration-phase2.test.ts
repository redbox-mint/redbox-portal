import { accountPublishers, checkSourceRead } from '../../src/visitor/migration-pipelines';
import assert from 'node:assert/strict';
import { consoleLogger as logger, jsonataCompile } from '@researchdatabox/sails-ng-common';
import { LegacyFormGraph, MigrationV4ToV5FormConfigVisitor, migrateFormConfigVerify, migrationReport } from '../../src';
import { filterSelectorGates } from '../../src/visitor/validator-eligibility';
const { Related, Utility, Repeatable } = require('../resources/v4-migration/actions.cjs');
const { metadata, selectors, nested } = require('../resources/v4-migration/fixtures.cjs');
const text = (name: string, d: any = {}) => ({ class: 'TextField', definition: { name, ...d } });
const get = (field: string) => ({ action: 'utilityService.getPropertyFromObject', field });
const map = {
  action: 'utilityService.getPropertyFromObjectMapping',
  mapping: [{ key: 'yes', value: true }],
  default: false,
};
const evaluate = (expr: string, ctx: any) => jsonataCompile(expr).evaluate(ctx);
async function migrate(fields: any[]) {
  const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
  const form: any = await visitor.start({ data: { name: 'pipeline', fields } });
  // Verify the serialized config used by the CLI so undefined overrides do not erase reusable controls.
  await migrateFormConfigVerify(JSON.parse(JSON.stringify(form)), logger);
  return { form, rules: migrationReport(visitor.graph).rules };
}
const checkbox = (values: any[]) => ({
  class: 'SelectionField',
  compClass: 'SelectionFieldComponent',
  definition: {
    name: 'driver',
    controlType: 'checkbox',
    options: values.map(value => ({ value, label: String(value) })),
  },
});
async function compare(actions: any[], values: any[], options: any = {}) {
  const subscribe = { driver: { [options.source?.publish ? 'onValueUpdate' : 'formModel_$_valueChanges']: actions } };
  const source = text('driver', options.source);
  if (options.checkbox) Object.assign(source, checkbox(options.checkbox));
  if (options.toggle) source.definition.controlType = 'checkbox';
  if (options.toggle) Object.assign(source, { class: 'Toggle', compClass: 'ToggleComponent' });
  const target = text('out', { subscribe, ...options.target });
  if (options.rows)
    Object.assign(target, {
      class: 'RepeatableContainer',
      compClass: 'RepeatableTextfieldComponent',
      definition: { ...target.definition, fields: [text('entry')] },
    });
  const { form, rules } = await migrate([source, target]);
  assert.ok(
    rules.every(r => r.status === 'converted'),
    JSON.stringify(rules)
  );
  const bus = { events: new Map(), pending: [] };
  const driver = new Related(source.definition, bus);
  const Target = options.rows ? Repeatable : Related;
  const legacy = new Target({ ...target.definition, value: options.old ?? 'old', utilityService: new Utility() }, bus);
  // TextField.createFormModel defaults new controls. setValue writes directly to the surviving control.
  if (options.rows) legacy.createFormModel = (value: any) => value || '';
  const formData: any = { out: legacy.value };
  for (const driverValue of values) {
    formData.driver = driverValue;
    driver.setValue(driverValue);
    for (const { config } of form.componentDefinitions[1].expressions ?? []) {
      const value = await evaluate(config.template, { formData, event: { value: 'wrong' } });
      if (config.target === 'field.visible') assert.equal(value, legacy.visible);
      else formData.out = value;
    }
    assert.deepEqual(structuredClone(formData.out), legacy.formModel.value);
  }
}
describe('Phase 2 v4.6.1 ordered subscriptions', () => {
  it('reads dotted numeric array indices and diagnoses length paths', async () => {
    const input = { items: [{ title: 'one' }, { title: 'two' }] };
    await compare([get('items.0.title')], [input, { items: [] }]);
    assert.equal(new Utility().getPropertyFromObject(input, get('items.length')), 2);
    const { rules } = await migrate([
      text('driver'),
      text('out', {
        subscribe: { driver: { formModel_$_valueChanges: [get('items.length')] } },
      }),
    ]);
    assert(rules.some(r => r.status === 'unsupported' && r.reason.includes('length')));
  });
  it('does not project valueSet across a whole array', async () => {
    await compare(
      [{ action: 'setProp', valueSet: true, dataAsArray: true, debug: true }],
      [[{ value: 'bad', checked: true }]]
    );
  });
  it('accounts for publishers after visibility synthesis only for definition subscriptions', async () => {
    const event = 'formModel_$_valueChanges';
    const driver = text('driver', { publish: { [event]: { modelEventSource: 'valueChanges' } } });
    const subscribe = { driver: { [event]: [{ action: 'setVisibility' }] } };
    for (const top of [true, false]) {
      const target = text('out', { visibilityCriteria: 'yes', ...(!top && { subscribe }) });
      const { rules } = await migrate([driver, { ...target, ...(top && { subscribe }) }]);
      assert(
        rules.every(r => r.status === (top ? 'unsupported' : 'converted')),
        JSON.stringify(rules)
      );
    }
    const graph = new LegacyFormGraph({
      fields: [driver, text('out', { subscribe: { driver: { [event]: [get('a'), get('b')] } } })],
    });
    const rules = migrationReport(graph).rules;
    const actions = rules.filter(r => r.kind === 'subscribe');
    const publisher = rules.find(r => r.kind === 'publish')!;
    graph.outcomes.set(actions[0].id, { status: 'converted', reason: 'first' });
    accountPublishers(graph, rules);
    assert(!graph.outcomes.has(publisher.id));
    graph.outcomes.set(actions[1].id, { status: 'converted', reason: 'second' });
    accountPublishers(graph, rules);
    assert.equal(graph.outcomes.get(publisher.id)?.status, 'converted');
  });
  it('coerces final property results using JS array and object semantics', async () => {
    await compare(
      [{ action: 'utilityService.runTemplate', template: '<%= data.tags %>' }],
      [{ tags: ['a', null, 'b'] }, { tags: { id: 1 } }, { tags: [['a', 'b'], {}, null] }, {}]
    );
  });
  it('rejects translated options and silent selector value sources', async () => {
    for (const driver of [checkbox(['@key']), { class: 'RelatedObjectSelector', definition: { name: 'driver' } }]) {
      const { rules, form } = await migrate([
        driver,
        text('out', { subscribe: { driver: { formModel_$_valueChanges: [map] } } }),
      ]);
      assert(rules.some(r => r.status === 'unsupported' && /Translated option|Unsupported v4 event/.test(r.reason)));
      assert(!form.componentDefinitions[1].expressions?.length);
    }
  });
  it('prunes role-only behaviours and properties regardless of name or action order', () => {
    const restricted = { roleGroups: [['admin']] };
    const form: any = {
      behaviours: [
        { ...restricted, actions: [] },
        {
          name: 'custom',
          actions: [{ type: 'other' }, { config: { properties: [restricted, { fieldPath: '/ok' }] } }],
        },
      ],
    };
    filterSelectorGates(form, 'edit', []);
    assert.equal(form.behaviours.length, 1);
    assert.deepEqual(form.behaviours[0].actions[1].config.properties, [{ fieldPath: '/ok' }]);
  });
  it('reads numeric string properties as JS code units', async () => {
    await compare([get('items.0')], [{ items: 'apple' }, { items: '😀' }, { items: 'a' }, { items: '' }]);
  });
  it('rejects contributor reads through a repeatable group template', async () => {
    const row = {
      class: 'Container',
      compClass: 'GenericGroupComponent',
      definition: { name: 'row', fields: [{ class: 'ContributorField', definition: { name: 'ci' } }] },
    };
    for (const action of [
      get('ci.text_full_name'),
      { ...get('0.ci.text_full_name'), dataAsArray: true },
      { action: 'utilityService.runTemplate', template: '<%= data.ci.text_full_name %>' },
    ]) {
      const { rules } = await migrate([
        {
          class: 'RepeatableContainer',
          compClass: 'RepeatableGroupComponent',
          definition: { name: 'rows', fields: [row] },
        },
        text('out', { subscribe: { rows: { formModel_$_valueChanges: [action] } } }),
      ]);
      assert(
        rules.some(r => r.status === 'unsupported' && /nested contributor/.test(r.reason)),
        JSON.stringify(rules)
      );
    }
  });
  it('rejects property and template reads through a nested contributor', async () => {
    const group = structuredClone(nested.fields[0].definition.fields[0].definition.fields[0]);
    group.definition.fields = [{ class: 'ContributorField', definition: { name: 'manager' } }];
    for (const action of [
      get('manager.text_full_name'),
      { action: 'utilityService.runTemplate', template: '<%= data.manager.text_full_name %>' },
    ]) {
      const { form, rules } = await migrate([
        group,
        text('out', { subscribe: { person: { formModel_$_valueChanges: [action] } } }),
      ]);
      assert(rules.some(r => r.status === 'unsupported' && /nested contributor/.test(r.reason)));
      assert(!form.componentDefinitions[1].component.config.disabled);
    }
  });
  it('rejects a nested contributor carried between property actions', async () => {
    const group = structuredClone(nested.fields[0].definition.fields[0].definition.fields[0]);
    group.definition.fields = [{ class: 'ContributorField', definition: { name: 'manager' } }];
    const { rules } = await migrate([
      group,
      text('out', {
        subscribe: { person: { formModel_$_valueChanges: [get('manager'), get('text_full_name')] } },
      }),
    ]);
    assert(rules.some(r => r.status === 'unsupported' && /nested contributor/.test(r.reason)));
  });
  it('coerces the result of a whole-array template fallback like v4', async () => {
    await compare(
      [{ action: 'utilityService.runTemplate', template: '<%= data || "" %>', dataAsArray: true }],
      [['a', 'b'], [], ['a']],
      { checkbox: ['a', 'b'] }
    );
  });
  for (const action of [
    { ...map, mapping: [{ key: 'a', value: 'matched' }], default: 'other', dataAsArray: true },
    { action: 'utilityService.runTemplate', template: '<%= data %>', dataAsArray: true },
  ]) {
    it('matches v4 checkbox array coercion for ' + action.action, async () => {
      await compare([action], [['a'], ['a', null, 2, false], []], { checkbox: ['a', 2, false] });
      for (const value of [{ id: 'a' }, ['a']]) {
        if (action.action === 'utilityService.runTemplate') {
          await compare([action], [[value]], { checkbox: [value] });
          continue;
        }
        const { rules } = await migrate([
          checkbox([value]),
          text('out', { subscribe: { driver: { formModel_$_valueChanges: [action] } } }),
        ]);
        assert(rules.some(r => r.status === 'unsupported' && /array coercion/.test(r.reason)));
      }
    });
  }
  it('reads nested dataModel paths and routes by the component pointer', async () => {
    const subscribe = {
      email: { formModel_$_valueChanges: [{ action: 'utilityService.runTemplate', template: '<%= data %>' }] },
    };
    const { form } = await migrate([...nested.fields, text('target', { subscribe })]);
    const config = form.componentDefinitions[1].expressions[0].config;
    assert.equal(config.condition, '/tabs/about/person/email::field.value.changed');
    const bus = { events: new Map(), pending: [] };
    const driver = new Related({ name: 'email' }, bus);
    const legacy = new Related({ name: 'target', subscribe, utilityService: new Utility() }, bus);
    driver.setValue('nested');
    assert.equal(
      await evaluate(config.template, {
        formData: { email: 'wrong', person: { email: 'nested' } },
        event: { value: 'wrong' },
      }),
      legacy.value
    );
  });
  it('projects publish.fields before per-element filtering and preserves previous values', async () => {
    await compare(
      [get('id')],
      [
        [{ grant: ['a'] }, { grant: [0] }, {}, { grant: ['b'] }],
        [{ grant: ['a'] }],
        [],
        [{ grant: ['c'] }],
        [null],
        null,
        { grant: ['new'] },
        {},
      ],
      { source: { publish: { onValueUpdate: { modelEventSource: 'valueChanges', fields: [{ id: 'grant[0]' }] } } } }
    );
  });
  it('distinguishes whole arrays, per-entry concatenation and array-valued properties', async () => {
    const cat = { action: 'utilityService.concatenate', fields: ['first', 'last'], delim: ' ' };
    const rows = [
      { first: 'A', last: 'B' },
      { first: 'C', last: 'D' },
    ];
    await compare([cat], [rows, {}, []]);
    await compare([{ ...cat, dataAsArray: true }], [rows, []]);
    await compare(
      [{ ...cat, delim: ' | ' }],
      [
        { first: ['A', 'B'], last: 'C' },
        { first: 'a', last: [] },
        { first: [], last: 'b' },
      ]
    );
    await compare([{ ...map, field: 'key', mapping: [{ key: 'A,B', value: 'match' }] }], [{ key: ['A', 'B'] }]);
  });
  it('diagnoses property concatenation because missing slots must survive', async () => {
    const action = { action: 'utilityService.getPropertyFromObjectConcat', field: ['a', 'b'] };
    assert.deepEqual(new Utility().getPropertyFromObjectConcat({ b: ['B'] }, action), [undefined, 'B']);
    const { rules } = await migrate([
      text('driver'),
      text('out', { subscribe: { driver: { formModel_$_valueChanges: [action] } } }),
    ]);
    assert(rules.some(r => r.status === 'unsupported' && /undefined positions/.test(r.reason)));
  });
  it('retains the template row on an empty projection', async () => {
    await compare([get('names')], [{ names: [] }], { rows: true, old: ['one', 'two'] });
  });
  it('keeps singleton array results nested after filtering', async () => {
    await compare([get('x')], [[{ x: ['abc'] }], [{}, { x: ['abc'] }], [{ x: ['a'] }, { x: ['b'] }]]);
  });
  it('diagnoses a silent assignment to a valueChanges publisher', async () => {
    const { rules, form } = await migrate([
      text('a'),
      text('b', {
        subscribe: { a: { formModel_$_valueChanges: [get('b')] } },
        publish: { onValueUpdate: { modelEventSource: 'valueChanges' } },
      }),
      text('c', { subscribe: { b: { onValueUpdate: [get('c')] } } }),
    ]);
    assert.ok(rules.some(r => r.status === 'unsupported' && /Silent v4 assignment/.test(r.reason)));
    assert.equal(form.componentDefinitions[1].expressions?.length ?? 0, 0);
  });
  for (const projected of [true, false]) {
    it(`rejects grant property reads ${projected ? 'with' : 'without'} publish.fields`, async () => {
      const name = 'foaf:fundedBy_vivo:Grant';
      const fieldNames = ['dc_title', 'grant_number', 'foaf_name', 'dc_identifier', 'known_ids', 'repository_name'];
      const lookup = {
        vocabId: 'Research Activities',
        sourceType: 'mint',
        fieldNames,
        searchFields: 'grant_number,dc_title',
        titleFieldArr: ['grant_number', 'repository_name', 'dc_title'],
        stringLabelToField: 'dc_title',
      };
      const source = {
        class: 'RepeatableContainer',
        compClass: 'RepeatableVocabComponent',
        definition: {
          name,
          fields: [{ class: 'VocabField', definition: lookup }],
          publish: {
            onValueUpdate: {
              modelEventSource: 'valueChanges',
              ...(projected && { fields: [{ grant_number: 'grant_number[0]' }, { dc_title: 'dc_title' }] }),
            },
          },
        },
      };
      const target = {
        class: 'HiddenValue',
        compClass: 'HiddenValueComponent',
        definition: {
          name: 'grant_number_name',
          subscribe: {
            [name]: {
              onValueUpdate: [
                { action: 'utilityService.concatenate', fields: ['grant_number', 'dc_title'], delim: ' - ' },
              ],
            },
          },
        },
      };
      const { form, rules } = await migrate([source, target]);
      assert.ok(
        rules.some(
          r =>
            r.status === 'unsupported' &&
            r.kind === 'subscribe' &&
            r.reason.includes(
              `Unsupported ${projected ? 'publish.fields projection' : 'property read'} from typeahead ${name} to grant_number_name`
            )
        )
      );
      const [driver, output] = form.componentDefinitions;
      assert.equal(output.expressions?.length ?? 0, 0);
      const config = driver.component.config.elementTemplate.component.config;
      const baseline = await migrate([{ ...source, definition: { name, fields: source.definition.fields } }]);
      assert.deepEqual(config, baseline.form.componentDefinitions[0].component.config.elementTemplate.component.config);
      assert.equal(config.valueMode, 'value');
      assert.equal(config.optionObjectFields, undefined);
    });
  }
  it('checks projected option keys instead of raw paths or default keys', () => {
    const config = { valueMode: 'optionObject', optionObjectFields: { email: 'contact.email' } };
    const check = (key: string) =>
      checkSourceRead(
        { name: 'driver', raw: text('driver') } as any,
        { name: 'out', raw: text('out') } as any,
        { class: 'TypeaheadInputComponent', config },
        'property read',
        key
      );
    check('email');
    assert.throws(() => check('contact'), /missing property contact/);
    assert.throws(() => check('label'), /missing property label/);
  });
  it('checks stored lookup properties in expressions and subscriptions', async () => {
    for (const storeLabelOnly of [true, false]) {
      const driver = {
        class: 'VocabField',
        compClass: 'VocabFieldComponent',
        definition: {
          name: 'person',
          sourceType: 'query',
          vocabQueryId: 'lookup-contributor',
          titleFieldName: 'displayName',
          storeLabelOnly,
        },
      };
      for (const key of ['displayName', 'label', 'value', 'sourceType']) {
        const { form, rules } = await migrate([
          driver,
          text('out', { disabledExpression: `<%= person.${key} === "Ada" %>` }),
        ]);
        assert.equal(rules.find(r => r.kind === 'disabledExpression')?.status, 'unsupported', JSON.stringify(rules));
        assert(!form.componentDefinitions[1].expressions?.length);
      }
      for (const action of [get('email'), { action: 'setProp', valueSet: true }]) {
        const { form, rules } = await migrate([
          driver,
          text('out', { subscribe: { person: { formModel_$_valueChanges: [action] } } }),
        ]);
        const rule = rules.find(r => r.kind === 'subscribe');
        assert.equal(rule?.status, 'unsupported', JSON.stringify(rules));
        assert.match(rule!.reason, storeLabelOnly ? /scalar value/ : /missing property (email|checked)/);
        assert.equal(form.componentDefinitions[1].expressions?.length ?? 0, 0);
      }
    }
  });
  for (const controlType of ['dropdown', 'radio']) {
    it(`rejects object reads from a scalar ${controlType}`, async () => {
      const driver = {
        class: 'SelectionField',
        compClass: 'SelectionFieldComponent',
        definition: {
          name: 'fruit',
          controlType,
          storeValueAndLabel: true,
          options: [
            { value: 'a', label: 'Apple' },
            { value: 'b', label: 'Berry' },
          ],
        },
      };
      for (const action of [
        get('label'),
        { action: 'setProp', valueSet: true },
        { action: 'utilityService.runTemplate', template: '<%= data.label %>' },
      ]) {
        const target = text('out', { value: 'Apple', subscribe: { fruit: { formModel_$_valueChanges: [action] } } });
        const { form, rules } = await migrate([driver, target]);
        assert.ok(
          rules.some(r => r.kind === 'subscribe' && r.status === 'unsupported' && /storeValueAndLabel/.test(r.reason)),
          JSON.stringify(rules)
        );
        assert.equal(form.componentDefinitions[1].expressions?.length ?? 0, 0);
      }
    });
  }
  it('reads migrated contributor controls in the v4.6.1 default draft subscriptions', async () => {
    for (const [name, target] of [
      ['contributor_ci', 'dataowner_name'],
      ['contributor_data_manager', 'dataLicensingAccess_manager'],
    ]) {
      const source = {
        class: 'ContributorField',
        definition: {
          name,
          required: true,
          forceLookupOnly: true,
          publish: { onValueUpdate: { modelEventSource: 'valueChanges' } },
        },
      };
      const subscriber = (field: string, output: string) =>
        text(output, {
          subscribe: {
            [name]: { onValueUpdate: [{ action: 'utilityService.concatenate', fields: [field], delim: '' }] },
          },
        });
      const tabs = structuredClone(nested.fields[0]);
      tabs.definition.fields[0].definition.fields = [source];
      const { form, rules } = await migrate([
        tabs,
        subscriber('text_full_name', target),
        subscriber('email', 'dataowner_email'),
        subscriber('orcid', 'identifier'),
        subscriber('username', 'unsupported'),
      ]);
      const person = { name: 'Ada', email: 'ada@example.org', orcid: '123' };
      for (const [index, expected] of Object.values(person).entries()) {
        const config = form.componentDefinitions[index + 1].expressions[0].config;
        assert.equal(await evaluate(config.template, { formData: { [name]: person } }), expected);
      }
      assert.ok(rules.some(r => r.status === 'unsupported' && /contributor property username/.test(r.reason)));
    }
  });
  it('rejects the v4.6.1 dataRecord draft import with unmapped contributor fields', async () => {
    const fieldNames = [
      { text_full_name: 'text_full_name' },
      { full_name_honorific: 'text_full_name_honorific' },
      { email: 'Email[0]' },
      { given_name: 'Given_Name[0]' },
      { family_name: 'Family_Name[0]' },
      { honorific: 'Honorific[0]' },
      { full_name_family_name_first: 'dc_title' },
    ];
    const { form, rules } = await migrate([
      {
        class: 'RecordMetadataRetriever',
        compClass: 'RecordMetadataRetrieverComponent',
        definition: { name: 'rdmpGetter' },
      },
      {
        class: 'RepeatableContributor',
        compClass: 'RepeatableContributorComponent',
        definition: {
          name: 'contributors',
          fields: [{ class: 'ContributorField', definition: { fieldNames } }],
          subscribe: { rdmpGetter: { onValueUpdate: [get('contributors')] } },
        },
      },
    ]);
    assert(
      rules.some(r => r.status === 'unsupported' && /contributor property full_name_honorific/.test(r.reason)),
      JSON.stringify(rules)
    );
    assert(!form.componentDefinitions[1].expressions?.length);
  });
  it('imports dataRecord draft contributors into non-split controls', async () => {
    const { form } = await migrate([
      text('rdmpGetter', { publish: { onValueUpdate: { modelEventSource: 'valueChanges' } } }),
      {
        class: 'RepeatableContributor',
        compClass: 'RepeatableContributorComponent',
        definition: {
          name: 'contributors',
          fields: [{ class: 'ContributorField', definition: {} }],
          subscribe: { rdmpGetter: { onValueUpdate: [get('contributors')] } },
        },
      },
    ]);
    const template = form.componentDefinitions[1].expressions[0].config.template;
    const contributors = [{ text_full_name: 'Ada', email: 'ada@example.org', orcid: '123' }, { name: 'Grace' }];
    assert.deepEqual(structuredClone(await evaluate(template, { formData: { rdmpGetter: { contributors } } })), [
      { name: 'Ada', email: 'ada@example.org', orcid: '123' },
      { name: 'Grace' },
    ]);
    await assert.rejects(evaluate(template, { formData: { rdmpGetter: { contributors: [{ given_name: 'Ada' }] } } }), {
      message: 'Unsupported contributor property given_name',
    });
  });
  it('merges the first row and initialises new controls in the v4.6.1 dataPublication supplements import', async () => {
    // Edit controls from form-config/publication/tab-supplements-1.0.js.
    const definition = {
      name: 'related_publications',
      forceClone: ['fields'],
      fields: [
        {
          class: 'Container',
          compClass: 'GenericGroupComponent',
          definition: {
            name: 'related_publication',
            fields: [
              text('related_title', { groupName: 'related_publication' }),
              { ...text('related_url', { groupName: 'related_publication' }), editOnly: true },
              {
                class: 'LinkValueComponent',
                viewOnly: true,
                definition: { name: 'related_url', groupName: 'related_publication' },
              },
              { class: 'TextArea', definition: { name: 'related_notes', groupName: 'related_publication' } },
            ],
          },
        },
      ],
      subscribe: { dataRecordGetter: { onValueUpdate: [get('related_publications')] } },
    };
    const { form } = await migrate([
      {
        class: 'RecordMetadataRetriever',
        compClass: 'RecordMetadataRetrieverComponent',
        definition: { name: 'dataRecordGetter' },
      },
      { class: 'RepeatableContainer', compClass: 'RepeatableGroupComponent', definition },
    ]);
    const template = form.componentDefinitions[1].expressions[0].config.template;
    const old = [{ related_title: 'old', related_notes: 'keep' }, { related_notes: 'discard' }];
    const legacy = new Repeatable(
      { ...definition, value: structuredClone(old), utilityService: new Utility() },
      {
        events: new Map(),
        pending: [],
      }
    );
    // Container.setValue writes each supplied child control. addElem creates a fresh group.
    legacy.setValueAtElem = (index: number, entry: any) => {
      const row = (legacy.formModel.value[index] ??= {});
      for (const key of Object.keys(entry ?? {})) row[key] = entry[key];
    };
    // Container.createFormModel passes each child value to FieldBase.createFormModel.
    legacy.createFormModel = (entry: any) =>
      Object.fromEntries(
        definition.fields[0].definition.fields
          .filter((field: { class: string; viewOnly?: boolean }) => !field.viewOnly)
          .map(({ definition: { name } }) => [name, entry?.[name] || ''])
      );
    let rows = old;
    for (const related_publications of [
      [null],
      [{ related_title: 'new', related_url: 'url' }, { related_title: 'second' }],
      [{ related_notes: null }, { related_title: 'second', related_notes: null }],
      [{ related_title: 'first' }, { related_title: false, related_url: 0, related_notes: 'notes' }],
      [],
    ]) {
      const dataRecordGetter = { related_publications };
      legacy.fire('dataRecordGetter', 'onValueUpdate', dataRecordGetter);
      rows = structuredClone(
        await evaluate(template, { event: { value: dataRecordGetter }, formData: { related_publications: rows } })
      );
      assert.deepEqual(rows, legacy.formModel.value);
    }
  });
  it('defaults only new text rows in v4.6.1 dataRecord and dataPublication keyword imports', async () => {
    await compare([get('finalKeywords')], [{ finalKeywords: ['first', null] }, { finalKeywords: [null, false, 0] }], {
      rows: true,
      old: ['old'],
    });
  });
  it('keeps all keywords for missing dataRecord metadata and only the first for null', async () => {
    await compare([get('finalKeywords')], [{}, { finalKeywords: null }], { rows: true, old: ['one', 'two'] });
  });
  it('diagnoses contributor projections that need split names', async () => {
    const { rules } = await migrate([
      text('driver'),
      {
        class: 'RepeatableContributor',
        compClass: 'RepeatableContributorComponent',
        definition: {
          name: 'creators',
          fields: [{ class: 'ContributorField', definition: { splitNames: true } }],
          subscribe: { driver: { formModel_$_valueChanges: [get('creators')] } },
        },
      },
    ]);
    assert.ok(
      rules.some(r => r.status === 'unsupported' && /setMissingFields/.test(r.reason)),
      JSON.stringify(rules)
    );
  });
  it('matches empty setProp translations and rejects unresolved keys', async () => {
    await compare([{ action: 'setProp', valueSet: true }], [false, true, 0, '', 'ok', { value: false }]);
    await compare([{ action: 'setProp', valueCase: [{ val: 'a', set: false }] }], ['a']);
    const { form } = await migrate([
      text('driver'),
      text('out', {
        subscribe: { driver: { formModel_$_valueChanges: [{ action: 'setProp', valueSet: true }] } },
      }),
    ]);
    const template = form.componentDefinitions[1].expressions[0].config.template;
    await assert.rejects(evaluate(template, { formData: { driver: '@key' } }), { message: /translation key/ });
    for (const variant of [
      { valueCase: [{ val: 'a', set: '@key' }] },
      { valueTest: ['a'], props: [{ key: 'value', val: '@key' }] },
    ]) {
      const { rules } = await migrate([
        text('driver'),
        text('out', { subscribe: { driver: { formModel_$_valueChanges: [{ action: 'setProp', ...variant }] } } }),
      ]);
      assert.ok(rules.some(r => r.status === 'unsupported' && /translation key/.test(r.reason)));
    }
  });
  it('reads migrated contributor names when copying and matching merge rows', async () => {
    const people = (name: string, extra = {}) => ({
      class: 'RepeatableContributor',
      compClass: 'RepeatableContributorComponent',
      definition: { name, fields: [{ class: 'ContributorField', definition: {} }], ...extra },
    });
    const merge = (key: string) =>
      migrate([
        people('driver'),
        people('out', {
          subscribe: {
            driver: {
              formModel_$_valueChanges: [
                {
                  action: 'utilityService.getMergedObjectArrayAsArray',
                  fieldsToMatch: [key],
                  fieldsToSet: ['text_full_name', 'email'],
                  templateObject: {},
                  dataAsArray: true,
                  includeFieldInFnCall: true,
                },
              ],
            },
          },
        }),
      ]);
    const ada = { name: 'Ada', email: 'ada@example.org' };
    for (const key of ['email', 'text_full_name']) {
      const { form, rules } = await merge(key);
      assert.ok(
        rules.every(r => r.status === 'converted'),
        JSON.stringify(rules)
      );
      const template = form.componentDefinitions[1].expressions[0].config.template;
      for (const out of [[{}], [ada]]) {
        const rows = await evaluate(template, { formData: { driver: [ada, ada], out } });
        assert.deepEqual(structuredClone(rows), [ada]);
      }
    }
    const { rules } = await merge('username');
    assert.ok(rules.some(r => r.status === 'unsupported' && /contributor property username/.test(r.reason)));
  });
  it('merges whole arrays with duplicate suppression and blank-row reuse', async () => {
    await compare(
      [
        {
          action: 'utilityService.getMergedObjectArrayAsArray',
          fieldsToMatch: ['id'],
          fieldsToSet: ['id', 'title'],
          templateObject: { default: true },
          dataAsArray: true,
          includeFieldInFnCall: true,
        },
      ],
      [
        [[{ id: 1, title: 'one' }], [{ id: 2, title: 'two' }]],
        [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }, null, { id: 'b', title: 'C' }],
      ],
      { old: [{}] }
    );
  });
  for (const enabled of [false, true]) {
    it('matches v4 empty match keys and template output with options ' + enabled, async () => {
      await compare(
        [
          {
            action: 'utilityService.getMergedObjectArrayAsArray',
            fieldsToMatch: ['id'],
            fieldsToSet: ['id'],
            templateObject: {},
            dataAsArray: true,
            includeFieldInFnCall: true,
            fieldsToMatchMustNotBeEmpty: enabled,
          },
        ],
        [[{ id: 'a' }, { id: '' }], [{ id: 'b' }]],
        { old: [{ id: '' }] }
      );
      await compare(
        [{ action: 'utilityService.runTemplate', template: '<%= data.title %>', returnUndefinedOnEmpty: enabled }],
        [{ title: 'keep' }, {}]
      );
    });
  }
  it('rejects unrecognised action options and guards array indexes', async () => {
    const { rules } = await migrate([
      text('driver'),
      text('out', { subscribe: { driver: { formModel_$_valueChanges: [{ ...get('title'), unexpected: true }] } } }),
    ]);
    assert(rules.some(r => r.status === 'unsupported' && /unexpected/.test(r.reason)));
    await compare([get('workspaces[0].id')], [{ workspaces: { id: 'abc' } }, { workspaces: [{ id: 'ok' }] }]);
    assert.equal(
      new Utility().runTemplate({}, { template: '<%= moment.utc(0).year() %> <%= numeral(1234).format("0,0") %>' }),
      '1970 1,234'
    );
  });
  it('passes undefined to trailing actions and honours returnData', async () => {
    for (const returnData of [false, true])
      await compare([{ action: 'setVisibility', returnData }, map], ['yes', 'no'], {
        target: { visibilityCriteria: 'yes' },
      });
    await compare([{ action: 'setVisibility' }, { action: 'setValue' }], ['yes'], {
      target: { visibilityCriteria: 'yes' },
    });
    await compare([{ action: 'setVisibility', returnData: true }], ['yes', 'no'], {
      target: { visibilityCriteria: 'yes' },
    });
  });
  it('applies the first targetProperty instead of reactEvent', async () => {
    await compare([{ ...map, targetProperty: 'visible' }], ['yes', 'no']);
  });
  it('evaluates a simple runTemplate and setValue', async () => {
    await compare(
      [{ action: 'utilityService.runTemplate', template: '<%= data.title %>' }, { action: 'setValue' }],
      [{ title: 'ok' }, { title: false }, {}]
    );
  });
  it('resets and repopulates repeatable rows', async () => {
    await compare([{ action: 'reset', dataAsArray: true }], [['x', 'y'], ['z'], [], null], {
      rows: true,
      old: ['old'],
    });
  });
  it('handles setProp cases, checked values, clear and visibility', async () => {
    await compare(
      [{ action: 'setProp', valueCase: [{ val: 'a', set: 'A' }] }],
      ['a', 'other', { value: 'a', checked: false }]
    );
    await compare([{ action: 'setProp', valueSet: true }], ['b', { value: 'c' }]);
    await compare(
      [{ action: 'setProp', valueTest: ['a'], valueFalse: ['b'], props: [{ key: 'value', val: 'ok', clear: true }] }],
      ['a', 'other', 'b', { value: 'a', checked: true }, { value: 'a', checked: false }]
    );
    await compare(
      [
        {
          action: 'setProp',
          valueTest: [true],
          valueFalse: [false],
          props: [{ key: 'visible', val: true }],
        },
      ],
      [false, true, false],
      { toggle: true }
    );
  });
  it('rejects unsafe pipelines without emitting partial effects', async () => {
    for (const action of [
      { action: 'setProp', defer: true },
      { action: 'utilityService.runTemplate', template: '<% if (data) { %>x<% } %>' },
      { ...get('name'), targetProperty: 'unknown' },
    ]) {
      const { form, rules } = await migrate([
        text('driver'),
        text('out', { subscribe: { driver: { formModel_$_valueChanges: [{ action: 'setVisibility' }, action] } } }),
      ]);
      assert.ok(rules.every(r => r.status === 'unsupported'));
      assert.equal(form.componentDefinitions[1].expressions?.length ?? 0, 0);
    }
  });
});

describe('Phase 2 related records', () => {
  const publish = { action: 'publishMetadata' };
  const second = {
    class: 'RecordMetadataRetriever',
    compClass: 'RecordMetadataRetrieverComponent',
    definition: { name: 'storage', subscribe: { first: { onValueUpdate: [get('workspaces[0].id'), publish] } } },
  };
  const refresh = {
    class: 'PublishDataLocationRefresh',
    compClass: 'PublishDataLocationRefreshComponent',
    definition: { name: 'refresh', subscribe: { form: { onFormLoaded: [{ action: 'getRelatedRecordId' }] } } },
  };
  const locations = text('locations', {
    subscribe: {
      storage: { onValueUpdate: [get('dataLocations')] },
      refresh: { onValueUpdate: [get('dataLocations')] },
    },
  });
  const run = (b: any, ctx: any) => evaluate(b.processors[0].config.template, ctx);
  it('rejects a plain TextField as a related event source', async () => {
    const { rules, form } = await migrate(structuredClone(metadata.fields));
    assert(rules.some(r => r.status === 'unsupported' && /RelatedObjectSelector/.test(r.reason)));
    assert(!form.behaviours?.length);
  });
  it('renders metadata payload properties like v4 runTemplate', async () => {
    const fields = structuredClone(metadata.fields);
    fields[1].class = 'RelatedObjectSelector';
    const action = { action: 'utilityService.runTemplate', template: '<%= data.tags %>' };
    fields[3].definition.subscribe.first.onValueUpdate = [action];
    const { form } = await migrate(fields);
    const expression = form.componentDefinitions.find((item: any) => item.name === 'title').expressions[0];
    for (const tags of [['one', null, 'two'], { name: 'Ada' }, [['nested'], 3], null]) {
      const value = { tags };
      assert.equal(
        await evaluate(expression.config.template, { event: { value }, formData: {} }),
        new Utility().runTemplate(value, action)
      );
    }
  });
  it('reimports updated keywords when the same linked record is selected again', async () => {
    const fields = structuredClone(metadata.fields);
    fields[1].class = 'RelatedObjectSelector';
    fields.push({
      class: 'RepeatableContainer',
      compClass: 'RepeatableTextfieldComponent',
      definition: {
        name: 'finalKeywords',
        fields: [text('entry')],
        subscribe: { first: { onValueUpdate: [get('finalKeywords')] } },
      },
    });
    const { form } = await migrate(fields);
    const [ready, selected] = form.behaviours;
    assert.equal(ready.actions[1].config.reimportOnReselect, undefined);
    assert.equal(selected.actions[0].config.reimportOnReselect, true);
    const keywords = form.componentDefinitions.find((f: any) => f.name === 'finalKeywords');
    const formData = { selector: { oid: 'one' }, finalKeywords: [] as string[] };
    for (const title of ['old', 'new']) {
      const oid = await run(selected, { formData });
      assert.equal(oid, 'one');
      const value = { oid, title, finalKeywords: [title] };
      formData.selector = structuredClone(await evaluate(selected.actions[1].config.valueTemplate, { value }));
      formData.finalKeywords = structuredClone(
        await evaluate(keywords.expressions[0].config.template, { event: { value }, formData })
      );
      assert.deepEqual(formData, { selector: { oid, title }, finalKeywords: [title] });
    }
  });
  it('executes the create, selection, chain and manual refresh paths against the legacy bus', async () => {
    const fields = [...structuredClone(metadata.fields), second, refresh, locations];
    fields[1].class = 'RelatedObjectSelector';
    const { form, rules } = await migrate(fields);
    assert.ok(
      rules.every(r => r.status === 'converted'),
      JSON.stringify(rules)
    );
    const [ready, selected, chain, click] = form.behaviours;
    assert.deepEqual(
      form.behaviours.map((b: any) => b.runOnFormReady),
      [true, false, false, false]
    );
    assert.equal(
      form.componentDefinitions.some(
        (c: any) => c.name === 'url' || c.expressions?.some((e: any) => e.config.operation === 'fetchMetadata')
      ),
      false
    );
    const event = { sourceId: 'form.definition.ready', fieldId: '/selector' };
    const context = { event, runtimeContext: { oid: '', requestParams: { oid: ['one', 'two'] } } };
    assert.equal(await evaluate(ready.condition, context), true);
    for (const runtimeContext of [
      { ...context.runtimeContext, oid: 'saved' },
      { oid: '', requestParams: { oid: '  ' } },
      { oid: '', requestParams: { oid: 123 } },
    ])
      assert.equal(await evaluate(ready.condition, { event, runtimeContext }), false);
    const records: any = { one: { workspaces: [{ id: 'two' }], title: 'First' }, two: { dataLocations: ['A'] } };
    const bus = { events: new Map(), pending: [] },
      calls: string[] = [];
    const legacy = fields.map(f => {
      const field = new Related(
        {
          ...f.definition,
          utilityService: new Utility(),
          recordsService: {
            getRecordMeta: async (id: string) => {
              calls.push(id);
              return structuredClone(records[id]);
            },
          },
        },
        bus
      );
      field.onValueUpdate = field.getEventEmitter('onValueUpdate', 'this');
      return field;
    });
    legacy[0].publishParameterValue('one');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['one', 'two']);
    const value = await run(ready, context);
    const selector = await evaluate(ready.actions[0].config.valueTemplate, { value });
    assert.equal(ready.actions[1].config.fieldId, event.fieldId);
    assert.equal(await run(selected, { formData: { selector } }), calls[0]);
    legacy[2].fire('selector', 'relatedObjectSelected', 'one');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.splice(2), ['one', 'two']);
    assert.equal(await run(selected, { formData: { selector: { redboxOid: ' one ' } } }), 'one');
    assert.equal(await run(selected, { formData: { selector: ' one ' } }), 'one');
    assert.equal(selected.actions[0].config.fieldId, '/first');
    assert.deepEqual(
      structuredClone(
        await evaluate(selected.actions[1].config.valueTemplate, { value: { ...records.one, oid: 'one' } })
      ),
      { oid: 'one', title: 'First' }
    );
    for (const cleared of [null, ...selectors]) {
      const value = await run(selected, { formData: { selector: cleared } });
      assert.equal(value, '');
      assert.equal(
        await evaluate(form.componentDefinitions.find((f: any) => f.name === 'title').expressions[0].config.template, {
          event: { value },
          formData: { title: 'unchanged' },
        }),
        'unchanged'
      );
      assert.equal(await evaluate(selected.actions[1].config.valueTemplate, { value }), null);
    }
    assert.equal(await run(chain, { event: { value: records.one } }), calls[1]);
    assert.equal(chain.actions[0].config.fieldId, '/storage');
    assert.equal(await run(chain, { event: { value: {} } }), '');
    const expressions = form.componentDefinitions.find((f: any) => f.name === 'locations').expressions;
    assert.equal(expressions.length, 2);
    assert.deepEqual(
      await evaluate(expressions[0].config.template, { event: { value: records.two } }),
      legacy[6].value
    );
    legacy[5].fieldMap = { _rootComp: { relatedRecordId: 'two' } };
    legacy[5].options = {};
    Object.assign(legacy[5].formModel, { patchValue: () => {}, markAsTouched: () => {}, markAsDirty: () => {} });
    legacy[5].fire('form', 'onFormLoaded', {});
    records.two.dataLocations = ['fresh'];
    legacy[5].getAttachments({ preventDefault: () => {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await run(click, { formData: { selector: { oid: 'two' } } }), calls[2]);
    assert.equal(await run(click, context), 'one');
    assert.equal(await run(click, { ...context, formData: { selector: null } }), '');
    assert.equal(click.actions[0].config.fieldId, '/refresh');
    assert.deepEqual(
      await evaluate(expressions[1].config.template, { event: { value: records.two } }),
      legacy[6].value
    );
  });
  it('prunes restricted behaviours in order and rejects cyclic or missing getter sources', async () => {
    const fields = structuredClone(metadata.fields);
    fields[1].class = 'RelatedObjectSelector';
    fields[0].roles = ['admin'];
    const { form } = await migrate(fields);
    const view = { behaviours: [...form.behaviours] } as any;
    filterSelectorGates(view, 'view', ['admin']);
    assert.deepEqual(view.behaviours, []);
    filterSelectorGates(form, 'edit', []);
    assert.deepEqual(
      form.behaviours.map((b: any) => b.name),
      ['fetchOnRelatedObjectSelected-selector']
    );
    const cyclic = structuredClone(second);
    cyclic.definition.name = 'first';
    (cyclic.definition as any).subscribe = {
      storage: { onValueUpdate: [publish] },
      unknown: { onValueUpdate: [publish] },
    };
    const result = await migrate([cyclic, second]);
    assert.equal(result.form.behaviours?.length ?? 0, 0);
    assert.ok(result.rules.every(r => r.status === 'unsupported' && /cycle|Unresolved/.test(r.reason)));
  });
});
