import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  consoleLogger as logger,
  jsonataCompile,
  formValidatorsSharedDefinitions,
} from '@researchdatabox/sails-ng-common';
import { projectViewMetadata } from '../../src/ViewFormMetadata';
import { reusableFormDefinitions } from '../../src/config';
import {
  ConstructFormConfigVisitor,
  ClientFormConfigVisitor,
  MigrationV4ToV5FormConfigVisitor,
  migrationReport,
  migrateFormConfigVerify,
} from '../../src';
import { translate, access, truth } from '../../src/visitor/lodash-to-jsonata';
const Field = require('../resources/v4-migration/field-base.cjs');
const fixtures = require('../resources/v4-migration/fixtures.cjs');
const _ = require('lodash');
const text = (name: string, def: any = {}) => ({ class: 'TextField', definition: { name, ...def } });
const publishOnLoad = () => ({ subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } } });
const choice = (def: any = {}) => ({
  class: 'SelectionField',
  compClass: 'SelectionFieldComponent',
  definition: { name: 'choice', options: [{ value: 'yes', label: 'Yes' }], ...def },
});
const subscribe = (key: string, event?: string) => ({
  [key]: Object.fromEntries(
    (event ? [event] : ['onValueLoaded', 'formModel_$_valueChanges']).map(name => [
      name,
      [{ action: 'setVisibility', dataAsArray: true }],
    ])
  ),
});
const fn = (template: string) => ({
  type: 'function',
  action: 'utilityService.runTemplate',
  passCriteria: true,
  template: '<%= ' + template + ' %>',
});
const utilityService = { runTemplate: (data: any, c: any) => _.template(c.template)({ data }) };
const inputs = [
  undefined,
  null,
  '',
  '  ',
  false,
  true,
  0,
  1,
  '0',
  '1',
  '1.',
  '0x1',
  '.0',
  [null],
  [1],
  [],
  {},
  { title: 'Example' },
  [{ title: 'Example' }],
  ['irds'],
  ['birds'],
  'birds',
  'rhd',
  { nested: { item: 'yes' } },
];
async function migrate(fields: any[], overrides: any = { version: 1 }) {
  const v = new MigrationV4ToV5FormConfigVisitor(logger);
  v.overrides = overrides;
  const form = JSON.parse(JSON.stringify(await v.start({ data: { name: 'phase1', fields } })));
  await migrateFormConfigVerify(structuredClone(form), logger);
  return { form, items: form.componentDefinitions, report: migrationReport(v.graph) };
}
async function viewOf(form: any, record: any, userRoles = ['Admin']) {
  const constructed = await new ConstructFormConfigVisitor(logger).start({
    data: structuredClone(form),
    formMode: 'view',
    record,
    reusableFormDefs: reusableFormDefinitions,
  });
  return (await new ClientFormConfigVisitor(logger).start({
    form: constructed,
    formMode: 'view',
    userRoles,
    reusableFormDefs: reusableFormDefinitions,
  })) as any;
}
describe('Phase 1 behavioural migration', () => {
  it('normalises unset Toggle values for visibility and required validation on existing records', async () => {
    const { items, form } = await migrate([
      { class: 'Toggle', compClass: 'ToggleComponent', definition: { name: 'driver', ...publishOnLoad() } },
      text('answer', { required: true, visibilityCriteria: false, subscribe: subscribe('driver') }),
    ]);
    const visible = jsonataCompile(items[1].expressions[0].config.template);
    const valid = jsonataCompile(form.validators[0].config.expression);
    for (const metadata of [{}, { driver: null }, { driver: '' }, { driver: false }, { driver: true }]) {
      assert.equal(await visible.evaluate({ formData: metadata }), !metadata.driver);
      assert.equal(await visible.evaluate({ runtimeContext: { record: { metadata } } }), !metadata.driver);
      assert.equal(await valid.evaluate(metadata), !!metadata.driver);
    }
  });
  it('keeps a required dropdown blank on load', async () => {
    const { items } = await migrate([choice({ required: true })]);
    assert.equal(items[0].component.config.options[0].value, '');
    assert(items[0].model.config.validators.some((v: any) => v.class === 'required'));
  });
  for (const controlType of ['checkbox', 'radio']) {
    it('blocks conditional required for a ' + controlType + ' load driver', async () => {
      const driver = choice({
        ...publishOnLoad(),
        controlType,
        options: [{ value: controlType === 'radio' ? true : 'yes' }],
      });
      const actions = [{ action: 'setRequired' }];
      const { items, report, form } = await migrate([
        driver,
        text('answer', {
          required: true,
          subscribe: { choice: { onValueLoaded: actions, formModel_$_valueChanges: actions } },
        }),
      ]);
      assert(report.rules.some(r => r.weakensValidation && r.id.includes('/subscribe/choice/')));
      assert(items[1].model.config.validators.some((v: any) => v.class === 'required'));
      assert(!form.validators?.length);
    });
    it('keeps static validation for normalised ' + controlType + ' load values', async () => {
      const driver = choice({
        ...publishOnLoad(),
        controlType,
        options: [{ value: controlType === 'radio' ? true : 'yes' }],
      });
      const { items, report, form } = await migrate([
        driver,
        text('answer', { required: true, visibilityCriteria: fn('!data'), subscribe: subscribe('choice') }),
      ]);
      assert(
        report.rules.some(r => r.weakensValidation && /normalises/.test(r.reason)),
        JSON.stringify(report.rules)
      );
      assert(items[1].model.config.validators.some((v: any) => v.class === 'required'));
      assert(!form.validators?.length);
      assert(!items[1].expressions?.length);
    });
  }
  it('diagnoses dropdown criteria sensitive to an unset value becoming an empty option', async () => {
    const driver = choice({
      ...publishOnLoad(),
      options: [
        { value: '', label: 'Choose' },
        { value: 'yes', label: 'Yes' },
      ],
    });
    for (const [visibilityCriteria, safe] of [
      [undefined, false],
      [null, false],
      ['', false],
      [fn('data === undefined'), false],
      [fn('data == false'), false],
      ['yes', true],
      [fn('data === "yes"'), true],
      [fn('!data'), true],
    ] as const) {
      const { items, form, report } = await migrate([
        driver,
        text('answer', { required: true, visibilityCriteria, subscribe: subscribe('choice') }),
      ]);
      assert.equal(
        report.rules.some(r => r.status === 'unsupported' && /Dropdown without/.test(r.reason)),
        !safe
      );
      assert.equal(!!items[1].expressions?.length, safe);
      assert.equal(!!form.validators?.length, safe);
    }
  });
  it('requires a valueChanges publisher for standalone Toggle onValueUpdate visibility', async () => {
    for (const published of [false, true]) {
      const driver = {
        class: 'Toggle',
        compClass: 'ToggleComponent',
        definition: {
          name: 'driver',
          ...(published && { publish: { onValueUpdate: { modelEventSource: 'valueChanges' } } }),
        },
      };
      const target = text('target', {
        visibilityCriteria: true,
        subscribe: subscribe('driver', 'onValueUpdate'),
      });
      const { items, form, report } = await migrate([driver, target]);
      assert.equal(items[1].expressions?.length ?? 0, 0);
      assert(!form.validators?.length);
      if (published) assert(report.rules.some(r => /valueNotNull/.test(r.reason)));
      assert.equal(
        report.rules.some(rule => rule.status === 'unsupported' && /Inactive in v4/.test(rule.reason)),
        !published
      );
    }
  });
  it('excludes edit-only links from Guest view metadata', async () => {
    const { form } = await migrate([
      { class: 'LinkValueComponent', editOnly: true, definition: { name: 'secret' } },
      text('public'),
    ]);
    const saved = { secret: 'private', public: 'visible' };
    assert.deepEqual(projectViewMetadata(saved, await viewOf(form, saved, ['Guest'])), { public: 'visible' });
  });
  it('uses only outer roles for access', async () => {
    const { items, report } = await migrate([{ ...text('secret', { roles: ['Admin'] }), roles: ['Guest'] }]);
    assert.deepEqual(items[0].constraints.authorization.allowRoles, ['Guest']);
    assert(report.rules.some(r => r.status === 'unsupported' && r.reason.includes('definition.roles')));
  });
  it('matches JavaScript UTF-16 length in expressions', async () => {
    const expr = translate('<%= data.title.length %>', ([, ...path]) => access('$', path));
    for (const title of ['😀', 'a😀😀', 'a'])
      assert.equal(await jsonataCompile(expr).evaluate({ title }), title.length);
  });
  it('converts edit-only validation and blocks child role filters inside a populated group', async () => {
    const group = structuredClone(fixtures.nested.fields[0].definition.fields[0].definition.fields[0]);
    group.definition.fields = [{ ...text('restricted', { groupName: 'person', required: true }), editOnly: true }];
    const converted = await migrate([group]);
    assert(!converted.report.rules.some(r => r.weakensValidation));
    group.definition.fields = [{ ...text('restricted', { groupName: 'person', required: true }), roles: ['Admin'] }];
    const { report } = await migrate([group]);
    assert(report.rules.some(r => r.weakensValidation && /Populated/.test(r.reason)));
  });
  it('preserves target and ancestor roles and modes for hoisted validators', async () => {
    const rule = { visibilityCriteria: true, subscribe: subscribe('driver'), required: true };
    const group = structuredClone(fixtures.nested.fields[0].definition.fields[0].definition.fields[0]);
    group.roles = ['Researcher'];
    group.definition.fields = [{ ...text('restricted', { ...rule, groupName: 'person' }), roles: ['Admin'] }];
    const { form, report } = await migrate([
      text('driver', publishOnLoad()),
      group,
      { ...text('view', rule), viewOnly: true },
    ]);
    assert(report.rules.some(r => r.weakensValidation && /Populated/.test(r.reason)));
    for (const userRoles of [['Guest'], ['Admin'], ['Researcher'], ['Admin', 'Researcher']]) {
      const constructed = await new ConstructFormConfigVisitor(logger).start({
        data: structuredClone(form),
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });
      const client = await new ClientFormConfigVisitor(logger).start({
        form: constructed,
        formMode: 'edit',
        userRoles,
      });
      assert.deepEqual(
        client.validators?.map(v => v.targetField?.dataModel),
        userRoles.length === 2 ? [['person', 'restricted']] : []
      );
    }
  });
  it('diagnoses change-only validators that stay cleared across unrelated edits', async () => {
    const target = text('target', {
      required: true,
      visibilityCriteria: 'yes',
      subscribe: subscribe('email', 'formModel_$_valueChanges'),
    });
    const legacy = new Field({ ...target.definition, validators: ['required'] });
    legacy.fire('email', 'formModel_$_valueChanges', 'no');
    legacy.fire('unrelated', 'formModel_$_valueChanges', 'edited');
    assert.deepEqual(legacy.formModel.validators, []);
    const { form, report, items } = await migrate([...fixtures.nested.fields, target]);
    assert(report.rules.some(r => r.status === 'unsupported' && /Change-only.*target.*email/.test(r.reason)));
    assert(!form.validators?.length);
    assert(!items[1].expressions?.length);
    assert.equal(items[1].model.config.validators[0].class, 'required');
  });

  it('diagnoses an initially hidden required target that stays hidden at load', async () => {
    const target = text('answer', {
      visible: false,
      required: true,
      visibilityCriteria: 'yes',
      subscribe: subscribe('choice'),
    });
    const legacy = new Field({ ...target.definition, validators: ['required'] });
    legacy.fire('choice', 'onValueLoaded', 'no');
    assert.equal(legacy.visible, false);
    assert.deepEqual(legacy.formModel.validators, ['required']);
    const { form, report, items } = await migrate([choice(publishOnLoad()), target]);
    assert(report.rules.some(r => r.status === 'unsupported' && /Initially hidden.*answer.*choice/.test(r.reason)));
    assert(!form.validators?.length);
    assert.equal(items[1].model.config.validators[0].class, 'required');
  });

  for (const ready of [true, false]) {
    it('converts initially hidden targets without validators, ready=' + ready, async () => {
      const { items, report } = await migrate([
        text('driver', ready ? publishOnLoad() : {}),
        text('answer', { visible: false, visibilityCriteria: true, subscribe: subscribe('driver') }),
      ]);
      assert(report.rules.every(r => r.status === 'converted'));
      assert.equal(items[1].expressions[0].config.runOnFormReady, ready);
    });
    it('preserves validators below a session-dependent group, ready=' + ready, async () => {
      const group = structuredClone(fixtures.nested.fields[0].definition.fields[0].definition.fields[0]);
      Object.assign(group.definition, { visible: !ready, visibilityCriteria: true, subscribe: subscribe('driver') });
      group.definition.fields = [text('answer', { minLength: 2, groupName: 'person' })];
      const { form, report } = await migrate([text('driver', ready ? publishOnLoad() : {}), group]);
      assert(report.rules.every(r => r.status === 'converted'));
      assert(!form.validators?.length);
    });
  }
  it('treats literal templates as text and only executes a single interpolation in root scope', async () => {
    for (const disabledExpression of ['true', ' true ', '!oid', '_.isEmpty(relatedRecordId)', '<%- !oid %>']) {
      const { items } = await migrate([text('target', { disabledExpression })]);
      const runtimeContext = { oid: '' };
      assert.equal(
        await jsonataCompile(items[0].expressions[0].config.template).evaluate({ runtimeContext }),
        Field.isDisabled(disabledExpression, runtimeContext) === 'disabled'
      );
    }
    for (const disabledExpression of ['<%= driver %>', '<%= formData.driver %>', '<%= oid %><%= oid %>', '<%= !oid']) {
      const { report } = await migrate([text('driver'), text('target', { disabledExpression })]);
      assert(report.rules.some(r => r.status === 'unsupported'));
    }
    const target = text('target', {
      visibilityCriteria: { ...fn('data'), template: 'data == "yes"' },
      subscribe: subscribe('driver'),
    });
    const legacy = new Field({ ...target.definition, utilityService });
    legacy.fire('driver', 'onValueLoaded', 'yes');
    const { items } = await migrate([text('driver', publishOnLoad()), target]);
    assert.equal(
      await jsonataCompile(items[1].expressions[0].config.template).evaluate({ formData: { driver: 'yes' } }),
      legacy.visible
    );
  });
  it('rejects an override that cannot represent session-dependent validation', async () => {
    const target = text('target', {
      required: true,
      visibilityCriteria: true,
      subscribe: subscribe('driver', 'formModel_$_valueChanges'),
    });
    await assert.rejects(
      migrate([text('driver'), target], { version: 1, expressions: { '/target': { visibility: 'true' } } }),
      /session-dependent/
    );
  });
  it('does not route subscriptions by id', async () => {
    const { report, items } = await migrate([
      text('email', { id: 'contact' }),
      text('target', { subscribe: subscribe('contact'), visibilityCriteria: true }),
    ]);
    assert(report.rules.every(r => r.status === 'unsupported'));
    assert(!items[1].expressions?.length);
  });
  it('keeps a required target visible after a publisher suppresses null', async () => {
    const bus = { events: new Map(), pending: [] };
    const driver = text('driver', { publish: { onValueUpdate: { modelEventSource: 'valueChanges' } } });
    const target = text('target', {
      required: true,
      visibilityCriteria: 'yes',
      subscribe: subscribe('driver', 'onValueUpdate'),
    });
    const source = new Field(driver.definition, bus);
    const legacy = new Field({ ...target.definition, validators: ['required'] }, bus);
    source.formModel.setValue('yes');
    source.formModel.setValue(null);
    assert.equal(legacy.visible, true);
    assert.deepEqual(legacy.formModel.validators, ['required']);
    const { items, report } = await migrate([driver, target]);
    assert(report.rules.some(r => /valueNotNull/.test(r.reason)));
    assert.equal(items[1].model.config.validators[0].class, 'required');
  });
  it('compares disabled templates to the rendered true string', async () => {
    const disabledExpression = '<%= user.roles.includes("admin") ? "true" : "false" %>';
    const { items } = await migrate([text('target', { disabledExpression })]);
    for (const roles of [['Guest'], ['admin']]) {
      const user = { roles };
      assert.equal(
        await jsonataCompile(items[0].expressions[0].config.template).evaluate({ runtimeContext: { user } }),
        _.template(disabledExpression)({ user }) === 'true'
      );
    }
  });
  for (const kind of ['visibility', 'disabled']) {
    it('rejects nested contributor properties in ' + kind + ' criteria', async () => {
      const group = structuredClone(fixtures.nested.fields[0].definition.fields[0].definition.fields[0]);
      group.definition.fields = [{ class: 'ContributorField', definition: { name: 'manager' } }];
      const { report } = await migrate([
        group,
        text(
          'target',
          kind === 'visibility'
            ? { visibilityCriteria: fn('!_.isEmpty(data.manager.text_full_name)'), subscribe: subscribe('person') }
            : { disabledExpression: '<%= !_.isEmpty(formData.person.manager.text_full_name) %>' }
        ),
      ]);
      assert(
        report.rules.some(
          r => r.status === 'unsupported' && (kind === 'disabled' ? /root member/ : /nested contributor/).test(r.reason)
        )
      );
    });
    it('maps contributor properties in ' + kind + ' criteria', async () => {
      const target = (name: string, key: string) =>
        text(
          name,
          kind === 'visibility'
            ? { visibilityCriteria: fn(`!_.isEmpty(data.${key})`), subscribe: subscribe('person') }
            : { disabledExpression: `<%= !_.isEmpty(formData.person.${key}) %>` }
        );
      const { items, report } = await migrate([
        { class: 'ContributorField', definition: { name: 'person' } },
        target('target', 'text_full_name'),
        target('unknown', 'username'),
      ]);
      if (kind === 'disabled') {
        assert(report.rules.every(r => r.status === 'unsupported' && /root member/.test(r.reason)));
        return;
      }
      assert(report.rules.some(r => r.status === 'unsupported' && /contributor property username/.test(r.reason)));
      for (const name of ['Ada', '']) {
        const result = await jsonataCompile(items[1].expressions[0].config.template).evaluate({
          formData: { person: { name } },
        });
        assert.equal(result, !!name);
      }
    });
  }
  it('does not project object properties over arrays', async () => {
    const target = text('target', { visibilityCriteria: fn('data.title === "ok"'), subscribe: subscribe('driver') });
    const { items } = await migrate([text('driver'), target]);
    const legacy = new Field({ ...target.definition, utilityService });
    for (const driver of [[{ title: 'ok' }], { title: 'ok' }]) {
      legacy.fire('driver', 'onValueLoaded', driver);
      assert.equal(
        await jsonataCompile(items[1].expressions[0].config.template).evaluate({ formData: { driver } }),
        legacy.visible
      );
    }
  });
  for (const criteria of [fn('data === []'), fn('data == []'), fn('data !== ({})'), { ...fn('data'), json: true }]) {
    it('reports unsupported ' + JSON.stringify(criteria), async () => {
      const { report, items } = await migrate([
        text('driver'),
        text('target', { visibilityCriteria: criteria, subscribe: subscribe('driver') }),
      ]);
      assert(report.rules.every(r => r.status === 'unsupported' && /literal|json: true/.test(r.reason)));
      assert(!items[1].expressions?.length);
    });
  }
  it('rejects visibility comparisons against translated radio values', async () => {
    const driver = choice({ controlType: 'radio', options: [{ value: '@ethics-type-human', label: 'Human' }] });
    const target = text('target', { visibilityCriteria: 'Human Ethics Application', subscribe: subscribe('choice') });
    const { report, items } = await migrate([driver, target]);
    assert(
      report.rules.length && report.rules.every(r => r.status === 'unsupported' && /Translated option/.test(r.reason))
    );
    assert(!items[1].expressions?.length);
  });
  it('rejects templates reading a stored option object from a scalar dropdown', async () => {
    const target = text('target', { visibilityCriteria: fn('data.value === "yes"'), subscribe: subscribe('choice') });
    const { report, items } = await migrate([choice({ storeValueAndLabel: true }), target]);
    assert(
      report.rules.length && report.rules.every(r => r.status === 'unsupported' && /storeValueAndLabel/.test(r.reason))
    );
    assert(!items[1].expressions?.length);
  });
  it('rejects per-element updateVisibility from a checkbox selection', async () => {
    const target = text('target', { subscribe: { choice: { formModel_$_valueChanges: [fixtures.update] } } });
    const { report, items } = await migrate([choice({ controlType: 'checkbox' }), target]);
    assert(report.rules.length && report.rules.every(r => r.status === 'unsupported' && /Per-element/.test(r.reason)));
    assert(!items[1].expressions?.length);
  });
  it('retains required when updateVisibility writes the visible property', async () => {
    const target = text('target', {
      required: true,
      subscribe: { choice: { formModel_$_valueChanges: [fixtures.update] } },
    });
    const legacy = new Field({ ...target.definition, validators: ['required'] });
    legacy.fieldMap.choice = { field: { value: 'no' } };
    legacy.fire('choice', 'formModel_$_valueChanges', true);
    const { items, form } = await migrate([text('choice'), target]);
    assert.equal(legacy.visible, false);
    assert.deepEqual(
      items[1].model.config.validators.map((v: any) => v.class),
      [...legacy.formModel.validators, 'jsonata-expression']
    );
    assert(!form.validators?.length);
  });
  it('rejects empty required vocabulary objects only when visible', async () => {
    const { form } = await migrate([
      text('driver', publishOnLoad()),
      {
        class: 'VocabField',
        compClass: 'VocabFieldComponent',
        definition: {
          name: 'term',
          required: true,
          visibilityCriteria: true,
          subscribe: subscribe('driver'),
          sourceType: 'query',
          vocabQueryId: 'lookup-contributor',
        },
      },
    ]);
    const expression = jsonataCompile(form.validators[0].config.expression);
    for (const term of [{}, false, 0, true, 1, [], ['term'], '', 'text', { label: 'value' }])
      for (const driver of [true, false])
        assert.equal(await expression.evaluate({ term, driver }), !driver || !_.isEmpty(term));
  });
  for (const extra of [{ splitNames: true }, { activeValidators: { email: ['required', 'email'] } }]) {
    it('reports custom contributor validation ' + JSON.stringify(extra), async () => {
      const { report } = await migrate([
        text('driver', publishOnLoad()),
        {
          class: 'ContributorField',
          definition: {
            name: 'ci',
            required: true,
            ...extra,
            visibilityCriteria: true,
            subscribe: subscribe('driver'),
          },
        },
      ]);
      assert(report.rules.some(r => r.status === 'unsupported' && r.reason.includes('Contributor')));
    });
  }
  it('imports the built core without loading TypeScript', function () {
    if (!require('fs').existsSync('dist/index.js')) this.skip();
    execFileSync(process.execPath, [
      '-e',
      `require('./dist');require('node:assert')(!require.cache[require.resolve('typescript')])`,
    ]);
  });
  for (const expression of [
    'data != null && data.length === 0',
    '_.includes(data, 1)',
    '!data',
    '_.isEmpty(data)',
    'data != "rhd"',
    'data != undefined && data != ""',
    'data === false',
    'data == 1',
    'data == 0',
    'data == null',
    'data == false',
    'data == ""',
    'data == "1"',
    '_.includes(data,"irds")',
    '_.includes(["irds","birds"],data)',
    'data && data.title === "Example"',
  ]) {
    it('matches Lodash for ' + expression, async () => {
      const js = _.template('<%= !!(' + expression + ') %>');
      const template = jsonataCompile(truth(translate(`<%= ${expression} %>`, keys => access('$', keys))));
      for (const data of inputs)
        assert.equal(await template.evaluate({ data }), js({ data }) === 'true', JSON.stringify(data));
    });
  }
  it('quotes unusual keys and rejects statement blocks, arbitrary calls and dynamic indices', async () => {
    const expr = translate('<%= data["ip-external-involvement"]["a`b"] === "yes" %>', keys => access('$', keys));
    assert.equal(await jsonataCompile(expr).evaluate({ data: { 'ip-external-involvement': { 'a`b': 'yes' } } }), true);
    for (const bad of ['x(); y()', 'unknown(data)', 'data[x]'])
      assert.throws(() => translate(`<%= ${bad} %>`, () => '$'));
  });
  it('reads nested group data in edit and projected view metadata, distinguishing initial visible and false criteria', async () => {
    const criteria = [false, true, 'rhd', 1, { ...fn('data != "rhd"'), includeFieldInFnCall: true }];
    const fields = criteria.map((visibilityCriteria, i) =>
      text('target' + i, { visibilityCriteria, subscribe: subscribe('email') })
    );
    const nested = structuredClone(fixtures.nested.fields);
    nested[0].definition.fields[0].definition.fields[0].definition.fields[0].definition.subscribe = {
      form: { onFormLoaded: [{ action: 'publishValueLoaded' }] },
    };
    const { items, form } = await migrate([...nested, ...fields]);
    const saved = { person: { email: 'rhd' } };
    const view = await viewOf(form, saved);
    const projected = projectViewMetadata(saved, view);
    assert.deepEqual(projected, saved);
    assert.equal(view.componentDefinitions[1].expressions[0].config.runInViewMode, true);
    for (const [i, f] of fields.entries()) {
      const target = items[i + 1];
      const legacy = new Field({ ...f.definition, utilityService });
      assert.equal(target.component.config.visible, true);
      assert.equal(target.layout.config.visible, true);
      const [expression] = target.expressions;
      const { condition, target: property, template, runOnFormReady, runInViewMode } = expression.config;
      assert.equal(condition, '/tabs/about/person/email::field.value.changed');
      assert.equal(property, 'field.visible');
      assert(runInViewMode && runOnFormReady);
      const compiled = jsonataCompile(template);
      for (const email of inputs) {
        legacy.fire('email', 'onValueLoaded', email);
        const metadata = { person: { email } };
        for (const env of [{ formData: metadata }, { formData: {}, runtimeContext: { record: { metadata } } }])
          assert.equal(await compiled.evaluate({ ...env, value: 'wrong' }), legacy.visible, JSON.stringify([i, email]));
      }
    }
  });
  for (const [reason, subscription, visibilityCriteria] of [
    [
      'Multi-source',
      { ...subscribe('a', 'formModel_$_valueChanges'), ...subscribe('b', 'formModel_$_valueChanges') },
      [
        { ...fn('data === "yes"'), fieldName: 'a' },
        { ...fn('!_.isEmpty(data)'), fieldName: 'b' },
      ],
    ],
    ['form.onValueChange', subscribe('form', 'onValueChange'), fn('data.a === "yes"')],
    ['Load-only', subscribe('a', 'onValueLoaded'), true],
    ['Load-only updateVisibility', { choice: { onValueLoaded: [fixtures.update] } }, undefined],
    ['updateVisibility source differs', { a: { formModel_$_valueChanges: [fixtures.update] } }, undefined],
    ['supplies only data.oid', subscribe('form', 'onFormLoaded'), fn('data.a === "yes"')],
    ['Load-only', subscribe('form', 'onFormLoaded'), fn('!_.isEmpty(data.oid)')],
  ] as const) {
    it('reports unsupported visibility for ' + reason, async () => {
      const target = text('target', {
        subscribe: subscription,
        ...(visibilityCriteria !== undefined && { visibilityCriteria }),
      });
      const { items, report } = await migrate([text('a'), text('b'), text('choice'), target]);
      assert(report.rules.length && report.rules.every(r => r.status === 'unsupported' && r.reason.includes(reason)));
      assert(!items[3].expressions?.length);
    });
  }
  it('matches updateVisibility membership against the named field', async () => {
    const target = text('target', { subscribe: { choice: { formModel_$_valueChanges: [fixtures.update] } } });
    const { items } = await migrate([text('choice'), target]);
    const legacy = new Field(target.definition);
    assert.equal(items[1].expressions[0].config.runOnFormReady, false);
    const expr = jsonataCompile(items[1].expressions[0].config.template);
    for (const value of ['yes!', ['yes!'], ['yes'], null, undefined]) {
      legacy.fieldMap.choice = { field: { value } };
      legacy.fire('choice', 'formModel_$_valueChanges', true);
      assert.equal(await expr.evaluate({ formData: { choice: value } }), legacy.visible);
    }
  });
  it('waits for changes when mixed visibility subscriptions have no load publisher', async () => {
    const { items } = await migrate([
      text('driver'),
      text('target', { visibilityCriteria: true, subscribe: subscribe('driver') }),
    ]);
    const { config } = items[1].expressions[0];
    assert.equal(config.condition, '/driver::field.value.changed');
    assert.equal(config.runOnFormReady, false);
    assert.equal(config.runInViewMode, false);
  });
  it('clears and restores validators on load and changes, including non-required constraints', async () => {
    const source = text('driver', {
      subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } },
    });
    const target = text('target', {
      visibilityCriteria: true,
      subscribe: { driver: { ...subscribe('driver').driver, formModel_$_valueChanges: [{ action: 'setVisibility' }] } },
      required: true,
      minLength: 2,
      maxLength: 10,
      pattern: '[a-z]+',
      email: true,
    });
    const { form, items, report } = await migrate([source, target]);
    assert(report.rules.every(r => r.status === 'converted'));
    const bus = { events: new Map(), pending: [] };
    const driver = new Field(source.definition, bus),
      legacy = new Field(
        { ...target.definition, validators: ['required', 'minLength', 'maxLength', 'pattern', 'email'] },
        bus
      );
    assert.deepEqual(items[1].model.config.validators, []);
    assert.equal(form.validators.length, 5);
    assert.equal(items[1].expressions.length, 1);
    driver.fire('form', 'onFormLoaded', true);
    for (const enabled of [false, true, false]) {
      if (enabled !== legacy.visible) driver.fire('driver', 'formModel_$_valueChanges', enabled);
      for (const v of form.validators) {
        assert.deepEqual(v.targetField, { dataModel: ['target'] });
        const invalid: any = { required: '', minLength: 'a', maxLength: '12345678901', pattern: '123', email: 'bad' };
        assert.equal(
          await jsonataCompile(v.config.expression).evaluate({
            driver: enabled,
            target: invalid[v.config.description.split(' ')[0]],
          }),
          legacy.formModel.validators.length === 0
        );
      }
    }
  });
  it('retains ordinary child validators and diagnoses repeatable validator hooks', async () => {
    const rule = { visible: true, visibilityCriteria: true, subscribe: subscribe('driver') };
    const tabs = structuredClone(fixtures.nested.fields[0]);
    const panel = tabs.definition.fields[0],
      group = panel.definition.fields[0];
    for (const field of [tabs, panel, group]) Object.assign(field.definition, rule);
    group.definition.fields[0].definition.required = true;
    const rows = {
      class: 'RepeatableContainer',
      compClass: 'RepeatableTextfieldComponent',
      definition: { ...rule, name: 'rows', fields: [text('entry', { required: true })] },
    };
    const { form, items, report } = await migrate([text('driver', publishOnLoad()), tabs, rows]);
    const tab = items[1],
      content = tab.component.config.tabs[0];
    for (const item of [tab, content, content.component.config.componentDefinitions[0]]) {
      assert.equal(item.component.config.visible, true);
      const expr = jsonataCompile(item.expressions[0].config.template);
      for (const driver of [true, false])
        assert.equal(await expr.evaluate({ runtimeContext: { record: { metadata: { driver } } } }), driver);
    }
    const view = await viewOf(form, { driver: true, person: { email: 'test' }, rows: ['ok'] });
    const [, accordion] = view.componentDefinitions;
    assert.equal(accordion.component.class, 'AccordionComponent');
    const panelView = accordion.component.config.panels[0];
    for (const node of [accordion, panelView, panelView.component.config.componentDefinitions[0]])
      assert.equal(node.expressions[0].config.runInViewMode, true);
    assert(!form.validators?.length);
    assert(report.rules.some(r => r.weakensValidation && /Repeatable visibility/.test(r.reason)));
    assert(!items[2].expressions?.length);
    for (const Container of [Field, Field.RepeatableContainer]) {
      const child = new Field({ name: 'entry', validators: ['required'] });
      const parent = new Container({ ...rule, fields: [child] });
      parent.fire('driver', 'onValueLoaded', false);
      assert.equal(parent.visible, false);
      assert.deepEqual(child.formModel.validators, Container === Field ? ['required'] : []);
      parent.fire('driver', 'formModel_$_valueChanges', true);
      assert.deepEqual(child.formModel.validators, ['required']);
    }
  });
  it('preserves contributor access independently of project role options', async () => {
    for (const required of [true, false]) {
      const { form } = await migrate([
        text('always'),
        {
          class: 'ContributorField',
          roles: ['Admin'],
          editOnly: true,
          definition: { name: 'ci', required, roles: [{ value: 'pi', label: 'PI' }] },
        },
      ]);
      for (const [formMode, role, allowed] of [
        ['edit', 'Guest', false],
        ['edit', 'Admin', true],
        ['view', 'Admin', false],
      ] as const) {
        const constructed = await new ConstructFormConfigVisitor(logger).start({
          data: structuredClone(form),
          formMode,
          reusableFormDefs: reusableFormDefinitions,
        });
        const client = await new ClientFormConfigVisitor(logger).start({
          form: constructed,
          formMode,
          userRoles: [role],
        });
        assert.equal(
          client.componentDefinitions.some((c: any) => c.name === 'ci'),
          allowed,
          JSON.stringify({ required, formMode, role })
        );
      }
    }
    const invalid = await migrate([text('invalid', { roles: [{ value: 'Admin' }] })]);
    assert(invalid.report.rules.some(r => r.reason.includes('definition.roles')));
  });
  it('leaves optional contributor rows blank and reports only unmapped validator keys', async () => {
    for (const required of [false, true]) {
      const { items, report } = await migrate([
        {
          class: 'ContributorField',
          definition: { name: 'ci', required, activeValidators: { email: ['required', 'email'], role: ['required'] } },
        },
      ]);
      const unsupported = report.rules.find(r => r.status === 'unsupported' && r.reason.includes('role'));
      assert(unsupported);
      assert(!unsupported.reason.includes('email'));
      const children = items[0].component.config.componentDefinitions;
      for (const name of ['name', 'email']) {
        const child = children.find((c: any) => c.name === name);
        assert.equal(
          child.model.config.validators?.filter((v: any) => v.class === 'required').length ?? 0,
          Number(required)
        );
      }
    }
  });
  it('rejects invalid outer roles on fields and groups', async () => {
    for (const roles of [[], 'Admin', [null], ['']]) {
      for (const field of [
        text('private'),
        {
          class: 'Container',
          compClass: 'GenericGroupComponent',
          definition: { name: 'group', fields: [text('private')] },
        },
      ])
        await assert.rejects(migrate([{ ...field, roles }]), /Unsupported outer roles/);
    }
  });
  it('reports an unmapped project role selector', async () => {
    const { report } = await migrate([
      { class: 'ContributorField', definition: { name: 'ci', showRole: true, roles: [{ value: 'pi' }] } },
    ]);
    assert(report.rules.some(r => r.status === 'unsupported' && r.reason.includes('showRole')));
  });
  // RepeatableContributor fields extracted verbatim from v4.6.1:form-config/<name>.js.
  for (const [name, field] of Object.entries<any>(require('../resources/v4-migration/contributors.json'))) {
    it('validates each optional contributor independently in ' + name, async () => {
      const { form } = await migrate([structuredClone(field)]);
      assert.equal(form.validators.length, 2);
      for (const [row, valid] of [
        [{}, true],
        [{ name: 'Alice' }, false],
        [{ text_full_name: 'Alice', email: '' }, false],
        [{ name: 'Alice', email: 'bad' }, false],
        [{ name: 'Alice', email: 'a@example.org' }, true],
      ] as const) {
        const results = await Promise.all(
          form.validators.map((v: any) => jsonataCompile(v.config.expression).evaluate({ contributors: [{}, row, {}] }))
        );
        assert.equal(results.every(Boolean), valid, JSON.stringify(row));
      }
      const invalid = structuredClone(field);
      invalid.definition.fields[0].definition.activeValidators.email = ['bogus'];
      await assert.rejects(migrate([invalid]), /Unknown contributor validator/);
    });
  }
  for (const driver of [
    text('driver'),
    { class: 'TextArea' },
    { class: 'HiddenValue' },
    choice({ controlType: 'radio' }),
    choice({ controlType: 'dropdown' }),
    {
      class: 'VocabField',
      compClass: 'VocabFieldComponent',
      definition: { sourceType: 'query', vocabQueryId: 'lookup-contributor' },
    },
  ] as any[]) {
    it(
      'preserves validation on blank load/change for ' + driver.class + ' ' + (driver.definition?.controlType ?? ''),
      async () => {
        for (const defaultValue of [undefined, 'yes']) {
          const definition = { ...driver.definition, name: 'driver', value: '', defaultValue, ...publishOnLoad() };
          const legacy = new Field(definition);
          const events: unknown[] = [];
          for (const event of ['onValueLoaded', 'formModel.valueChanges'])
            legacy.getEventEmitter(event, 'this').subscribe((v: unknown) => events.push(v));
          legacy.publishValueLoaded();
          legacy.setValue('');
          assert.deepEqual(events, [defaultValue, '']);
          const { items, report } = await migrate([
            { ...driver, definition },
            text('out', { required: true, visibilityCriteria: defaultValue, subscribe: subscribe('driver') }),
          ]);
          assert(
            report.rules.some(r => r.status === 'unsupported' && /on load/.test(r.reason)),
            JSON.stringify(report.rules)
          );
          assert.deepEqual(
            items[1].model.config.validators.map((v: any) => v.class),
            ['required', 'jsonata-expression']
          );
          assert(!items[1].expressions?.length);
          if (defaultValue) assert.equal(items[0].model.config.defaultValue, defaultValue);
        }
      }
    );
  }
  it('retains static validation when DateTime drives visibility', async () => {
    const { report, items } = await migrate([
      { class: 'DateTime', definition: { name: 'driver', ...publishOnLoad() } },
      text('out', { required: true, visibilityCriteria: fn('_.isEmpty(data)'), subscribe: subscribe('driver') }),
    ]);
    assert(report.rules.some(r => r.weakensValidation && /DateTime/.test(r.reason)));
    assert.equal(items[1].model.config.validators[0].class, 'required');
    assert(!items[1].expressions?.length);
  });
  it('blocks changed paths for reusable controls, repeatable rows and validation drivers', async () => {
    const { creators, embargo } = require('../resources/v4-migration/publication.json');
    const renamed = { version: 1, fields: { '/fields/0': 'authors' } };
    const [driver, target] = structuredClone(embargo);
    target.class = 'TextField';
    delete target.compClass;
    for (const fields of [
      [structuredClone(creators)],
      [
        text('driver', publishOnLoad()),
        text('out', { required: true, visibilityCriteria: 'yes', subscribe: subscribe('driver') }),
      ],
      [driver, target],
    ]) {
      const { report } = await migrate(fields, renamed);
      assert(
        report.rules.some(r => r.weakensValidation && /path changed|model path/.test(r.reason)),
        JSON.stringify(report.rules)
      );
    }
    const { report } = await migrate([
      { class: 'ContributorField', definition: { name: 'author', groupName: 'missing' } },
    ]);
    assert(report.rules.some(r => r.weakensValidation && /model path/.test(r.reason)));
  });
  it('blocks unsupported required controls both static and gated', async () => {
    for (const extra of [{}, { visibilityCriteria: 'yes', subscribe: subscribe('driver') }]) {
      for (const field of [
        choice({ controlType: 'radio', options: [{ value: true }, { value: false }, { value: 1 }] }),
        { class: 'DateTime', definition: { name: 'date' } },
        { class: 'Toggle', definition: { name: 'enabled' } },
      ]) {
        Object.assign(field.definition, extra, { required: true });
        const { items, report } = await migrate([text('driver', publishOnLoad()), field]);
        assert(report.rules.some(r => r.weakensValidation && /boolean, number|DateTime|Toggle/.test(r.reason)));
        assert.deepEqual(
          items[1].model.config.validators.map((v: any) => v.class),
          ['required']
        );
      }
    }
  });
  it('matches FieldBase default selection for empty and non-string values', async () => {
    for (const value of [undefined, '', [], {}, 0, false])
      for (const defaultValue of [undefined, false, 0, [], {}, 'fallback']) {
        const definition = { value, defaultValue, required: true };
        const legacy = new Field(definition);
        const { items } = await migrate([text('answer', definition)]);
        assert.deepEqual(items[0].model.config.defaultValue ?? '', legacy.formModel.value);
      }
  });
  it('rejects visibility when all optional contributor validators have already moved to the form', async () => {
    const { items, report } = await migrate([
      text('driver', publishOnLoad()),
      {
        class: 'ContributorField',
        definition: {
          name: 'ci',
          activeValidators: { email: ['required', 'email'], orcid: ['orcid'] },
          visibilityCriteria: 'yes',
          subscribe: subscribe('driver'),
        },
      },
    ]);
    assert(!items[1].expressions?.length);
    assert(report.rules.some(r => r.kind === 'visibilityCriteria' && r.status === 'unsupported'));
  });
  it('matches the v4 MarkdownTextArea and Toggle constructor resets on blank loads', async () => {
    for (const [type, reset] of [
      ['MarkdownTextArea', ''],
      ['Toggle', false],
    ] as const) {
      const definition = { name: 'driver', value: '', ...publishOnLoad() };
      const legacy = new Field(definition);
      // field-textfield.component.ts resets undefined to '', field-simple.ts uses options.value || false.
      legacy.value = type === 'MarkdownTextArea' ? (legacy.value ?? '') : definition.value || false;
      legacy.getEventEmitter('onValueLoaded', 'this').subscribe((value: unknown) => assert.equal(value, reset));
      legacy.publishValueLoaded();
      const { form } = await migrate([
        { class: type, compClass: type + 'Component', definition },
        text('out', { required: true, visibilityCriteria: reset, subscribe: subscribe('driver') }),
      ]);
      assert.equal(await jsonataCompile(form.validators[0].config.expression).evaluate({ driver: reset }), false);
    }
  });
  it('keeps static validation when empty text has different load and change predicates', async () => {
    const driver = new Field({ name: 'driver', value: '' });
    const events: unknown[] = [];
    for (const event of ['onValueLoaded', 'formModel.valueChanges'])
      driver.getEventEmitter(event, 'this').subscribe((value: unknown) => events.push(value));
    driver.publishValueLoaded();
    driver.setValue('');
    assert.deepEqual(events, [undefined, '']);
    for (const visibilityCriteria of [undefined, '', fn('data === undefined')]) {
      const { items, report } = await migrate([
        text('driver', publishOnLoad()),
        text('out', { required: true, visibilityCriteria, subscribe: subscribe('driver') }),
      ]);
      assert(report.rules.some(r => r.status === 'unsupported' && r.reason.includes('Empty text')));
      assert.deepEqual(
        items[1].model.config.validators.map((v: any) => v.class),
        ['required', 'jsonata-expression']
      );
    }
  });
  it('retains validators for unsupported toggle drivers and diagnoses subscriptions without criteria', async () => {
    for (const criteria of [{ visibilityCriteria: true }, {}]) {
      const { items, report } = await migrate([
        text('out', { required: true, ...criteria, subscribe: subscribe('driver') }),
        {
          class: 'Toggle',
          compClass: 'ToggleComponent',
          definition: { name: 'driver', valueCheck: true, checkedWhen: 'yes', ...publishOnLoad() },
        },
      ]);
      assert(report.rules.some(r => r.id.includes('/subscribe/driver/') && r.status === 'unsupported'));
      assert.deepEqual(
        items[0].model.config.validators.map((v: any) => v.class),
        ['required', 'jsonata-expression']
      );
    }
  });
  it('retracts rejected publishers without invalidating an independent sibling guard', async () => {
    const target = { required: true, visibilityCriteria: 'show', subscribe: subscribe('driver') };
    const { items, report } = await migrate([
      text('driver', {
        ...publishOnLoad(),
        publish: { formModel_$_valueChanges: { modelEventSource: 'valueChanges' } },
      }),
      text('rejected', { ...target, validators: [{ class: 'requiredTrue' }] }),
      text('sibling', target),
    ]);
    assert(report.rules.some(r => r.kind === 'publish' && r.status === 'unsupported'));
    assert(report.rules.some(r => r.id.endsWith('/subscribe/form/onFormLoaded/0') && r.status === 'unsupported'));
    assert(!items[1].expressions?.length);
    assert.equal(items[2].expressions.length, 1);
    assert.deepEqual(items[2].model.config.validators, []);
  });
  it('retains static validation through a chain of forward-referenced unsupported drivers', async () => {
    const { items, report } = await migrate([
      text('out', { required: true, visibilityCriteria: 'yes', subscribe: subscribe('middle') }),
      text('middle', {
        required: true,
        visibilityCriteria: true,
        subscribe: { ...publishOnLoad().subscribe, ...subscribe('driver') },
      }),
      {
        class: 'Toggle',
        compClass: 'ToggleComponent',
        definition: { name: 'driver', valueCheck: true, checkedWhen: 'yes', ...publishOnLoad() },
      },
    ]);
    for (const item of items.slice(0, 2))
      assert.deepEqual(
        item.model.config.validators.map((v: any) => v.class),
        ['required', 'jsonata-expression']
      );
    assert(!items[0].expressions?.length);
    assert.equal(report.rules.filter(r => r.kind === 'visibilityCriteria' && r.status === 'unsupported').length, 2);
  });
  it('diagnoses change-only setProp visibility on a validated target', async () => {
    const action = {
      action: 'setProp',
      valueTest: [true],
      valueFalse: [false],
      props: [{ key: 'visible', val: true }],
    };
    const { items, report } = await migrate([
      { class: 'Toggle', compClass: 'ToggleComponent', definition: { name: 'driver' } },
      text('out', { required: true, subscribe: { driver: { formModel_$_valueChanges: [action] } } }),
    ]);
    assert(report.rules.some(r => r.kind === 'subscribe' && r.status === 'unsupported'));
    assert.deepEqual(
      items[1].model.config.validators.map((v: any) => v.class),
      ['required', 'jsonata-expression']
    );
  });
  it('verifies static string patterns and rejects lossy RegExp serialization', async () => {
    const { items } = await migrate([text('code', { pattern: '[a-z]+' })]);
    assert.equal(items[0].model.config.validators[0].config.description, '[a-z]+');
    await assert.rejects(migrate([text('code', { pattern: /^abc$/i })]), /Unsupported RegExp/);
  });
  it('gates reusable contributor validators without mutating the shared definitions', async () => {
    const rule = { visibilityCriteria: true, subscribe: subscribe('driver') };
    const { form, items } = await migrate([
      text('driver', publishOnLoad()),
      { class: 'ContributorField', definition: { name: 'ci', required: true, ...rule } },
    ]);
    assert.equal(items[1].component.class, 'GroupComponent');
    assert.deepEqual(items[1].model.config.validators, []);
    assert.equal(form.validators.length, 4);
    const group = form.validators.find((v: any) => v.targetField.dataModel.length === 1);
    for (const driver of [true, false])
      assert.equal(await jsonataCompile(group.config.expression).evaluate({ driver }), !driver);
    const required = form.validators.filter((v: any) => v.config.description.startsWith('required'));
    assert.deepEqual(
      required
        .filter((v: any) => v !== group)
        .map((v: any) => v.targetField.dataModel[1])
        .sort(),
      ['email', 'name']
    );
    for (const ci of [
      { text_full_name: '', email: '' },
      { text_full_name: 'Alice', email: 'a@example.org' },
      { name: 'Alice', email: '' },
      { name: '', email: 'a@example.org' },
      { name: 'Alice', email: 'a@example.org' },
    ]) {
      for (const driver of [false, true]) {
        const results = await Promise.all(
          required.map((v: any) => jsonataCompile(v.config.expression).evaluate({ ci, driver }))
        );
        assert.equal(results.every(Boolean), !driver || !!((ci.name ?? ci.text_full_name) && ci.email));
      }
    }
    assert(!form.validators.some((v: any) => v.targetField.dataModel[1] === 'orcid'));
    const email = form.validators.find((v: any) => v.targetField.dataModel[1] === 'email');
    const expression = jsonataCompile(email.config.expression);
    const shared: any = formValidatorsSharedDefinitions.find(v => v.class === 'email');
    const validate = shared.create({ class: 'email', message: shared.message });
    for (const value of ['', 'bad', 'test@example.org']) {
      const ci = { email: value };
      assert.equal(await expression.evaluate({ driver: false, ci }), true);
      assert.equal(await expression.evaluate({ driver: true, ci }), validate({ value }) === null);
    }
    const { items: plain } = await migrate([{ class: 'ContributorField', definition: { name: 'ci' } }]);
    assert.equal(plain[0].component.class, 'ReusableComponent');
  });
  for (const restriction of ['nested group', 'restricted ancestor', 'restricted target']) {
    it('prunes selector gates for ' + restriction, async () => {
      const nested = restriction !== 'restricted target';
      const selector = { class: 'RelatedObjectSelector', definition: { name: 'selector' } };
      const target = text('target', { disabledExpression: '<%= _.isEmpty(relatedRecordId) %>' });
      const tabs = structuredClone(fixtures.nested.fields[0]);
      const group = tabs.definition.fields[0].definition.fields[0];
      if (nested) Object.assign(target.definition, { groupName: 'person' });
      group.definition.fields = [target];
      if (restriction !== 'nested group') Object.assign(nested ? group : target, { roles: ['WorkflowManager'] });
      const { form, report } = await migrate([selector, nested ? tabs : target]);
      assert.equal(report.rules[0].status, 'converted');
      for (const userRoles of [[], ['WorkflowManager']]) {
        const constructed = await new ConstructFormConfigVisitor(logger).start({
          data: structuredClone(form),
          formMode: 'edit',
          reusableFormDefs: reusableFormDefinitions,
        });
        const client = await new ClientFormConfigVisitor(logger).start({
          form: constructed,
          formMode: 'edit',
          userRoles,
        });
        assert.equal(client.behaviours?.length, restriction === 'nested group' ? 1 : userRoles.length);
      }
      assert.equal((await viewOf(form, {})).behaviours.length, 0);
    });
  }
  it('shares a fail-closed selector processor and supports selector disambiguation', async () => {
    const disabledExpression = '<%= _.isEmpty(relatedRecordId) %>';
    const selector = { class: 'RelatedObjectSelector', definition: { name: 'selector' } };
    const fields = [selector, text('a', { required: true, disabledExpression }), text('b', { disabledExpression })];
    const { form, report } = await migrate(fields);
    assert(report.warnings.some(w => w.message.includes('Angular')));
    assert.equal(form.behaviours.length, 1);
    const [gate] = form.behaviours;
    assert.equal(gate.condition, '/selector::field.value.changed');
    assert(!Object.hasOwn(gate, 'runOnFormReady'));
    assert.deepEqual(
      gate.actions[0].config.properties.map((p: any) => p.fieldPath),
      ['/a', '/b']
    );
    const processor = jsonataCompile(gate.processors[0].config.template);
    for (const selector of [undefined, null, '', ...fixtures.selectors, 'ok', { oid: 'ok' }, { redboxOid: 'ok' }]) {
      const raw = typeof selector === 'object' ? (selector?.oid ?? selector?.redboxOid) : selector;
      assert.equal(await processor.evaluate({ formData: { selector } }), _.isEmpty(raw?.trim()));
    }
    const pair = [...fields, { ...selector, definition: { name: 'other' } }];
    assert((await migrate(pair)).report.rules.every(r => r.status === 'unsupported'));
    assert.equal(
      (await migrate(pair, { version: 1, selectors: { '/a': '/other', '/b': '/other' } })).form.behaviours[0].condition,
      '/other::field.value.changed'
    );
  });
  it('retains unknown validator definitions unchanged for manual migration', async () => {
    const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
    const custom = { class: 'custom', config: { rule: 'legacy' } };
    const fields = [
      text('driver', publishOnLoad()),
      text('target', {
        required: true,
        validators: [custom],
        visibilityCriteria: 'yes',
        subscribe: subscribe('driver'),
      }),
    ];
    // A custom validator needs a portal definition before full form verification.
    const form: any = await visitor.start({ data: { name: 'custom', fields } });
    assert.deepEqual(form.componentDefinitions[1].model.config.validators.slice(0, 2), [{ class: 'required' }, custom]);
    assert(!form.validators?.length);
    assert(migrationReport(visitor.graph).rules.some(r => r.status === 'unsupported' && /validators/.test(r.reason)));
  });
  it('accounts for overrides, unrecognised validators, label comparisons and invalid templates', async () => {
    const fields = [
      text('driver', { options: [{ value: 'y', label: 'Yes' }] }),
      text('target', {
        visibilityCriteria: 'Yes',
        subscribe: subscribe('driver'),
        validators: [{ class: 'requiredTrue' }],
        disabledExpression: 'missing',
      }),
    ];
    const { report } = await migrate(fields);
    assert(report.warnings.some(w => w.id.endsWith('/label')));
    assert(report.rules.some(r => r.status === 'unsupported' && r.reason.includes('validator')));
    const override = { version: 1, expressions: { '/target': { disabled: '$d.driver = "y"' } } };
    const { items, report: replaced } = await migrate(fields, override);
    assert(replaced.rules.some(r => r.status === 'overridden'));
    const expression = items[1].expressions.find((e: any) => e.config.target === 'field.disabled');
    assert.equal(await jsonataCompile(expression.config.template).evaluate({ formData: { driver: 'y' } }), true);
    for (const expr of [{ disabled: '$unknown()' }, { value: 'true' }, { disabled: 'false', value: 'true' }])
      await assert.rejects(migrate(fields, { version: 1, expressions: { '/target': expr } }));
  });
  it('uses runtime user and oid and reports unsupported signatures, drivers and row scope', async () => {
    const { items, report } = await migrate([
      text('driver'),
      text('target', { disabledExpression: '<%= !oid || _.includes(user.roles,"admin") %>' }),
      text('bad', { visibilityCriteria: { ...fn('!data'), passCriteria: false }, subscribe: subscribe('driver') }),
      { ...text('private'), editOnly: true },
      text('denied', { subscribe: subscribe('private'), visibilityCriteria: true }),
      text('unknown', { disabledExpression: '<%= !missing %>' }),
      {
        class: 'RepeatableContainer',
        compClass: 'RepeatableTextfieldComponent',
        definition: {
          name: 'rows',
          fields: [text('row', { subscribe: subscribe('driver'), visibilityCriteria: true })],
        },
      },
    ]);
    const compiled = jsonataCompile(items[1].expressions[0].config.template);
    for (const oid of ['', 'oid'])
      for (const roles of [['admin'], []])
        assert.equal(
          await compiled.evaluate({ runtimeContext: { oid, user: { roles } } }),
          !oid || roles.includes('admin')
        );
    assert(report.rules.slice(1).every(r => r.status === 'unsupported'));
    for (const reason of ['passCriteria', 'restricted', 'row scope'])
      assert(report.rules.some(r => r.reason.includes(reason)));
  });
});
