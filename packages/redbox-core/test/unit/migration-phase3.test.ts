import assert from 'node:assert/strict';
import { consoleLogger as logger } from '@researchdatabox/sails-ng-common';
import {
  ConstructFormConfigVisitor,
  MigrationV4ToV5FormConfigVisitor,
  migrateFormConfigVerify,
  migrationReport,
  linkMigrationWorkflow,
} from '../../src';
const Field = require('../resources/v4-migration/field-base.cjs');
const text = (name: string, d: any = {}) => ({ class: 'TextField', definition: { name, ...d } });
async function migrate(fields: any[], options: any = {}, overrides: any = { version: 1 }) {
  const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
  visitor.overrides = overrides;
  const form = JSON.parse(JSON.stringify(await visitor.start({ data: { name: 'draft', fields, ...options } })));
  await migrateFormConfigVerify(form, logger);
  return { form, graph: visitor.graph, report: migrationReport(visitor.graph, overrides) };
}
describe('Phase 3 v4.6.1 validation and components', () => {
  it('intersects destination transition roles with button roles', async () => {
    const source = await migrate([
      { class: 'SaveButton', roles: ['Editor', 'Admin'], definition: { name: 'send', targetStep: 'review' } },
    ]);
    const dest = await migrate([], { name: 'dest' });
    linkMigrationWorkflow(
      [source, dest],
      [{ name: 'review', config: { form: 'dest', authorization: { transitionRoles: ['Admin', 'Reviewer'] } } }],
      {}
    );
    assert.deepEqual(source.form.componentDefinitions[0].constraints.authorization.allowRoles, ['Admin']);
    assert.deepEqual(dest.form.validationOperations['submit-review'].roles, ['Admin']);
  });
  it('never emits unrestricted buttons for empty transition role intersections', async () => {
    for (const transitionRoles of [[], ['Reviewer']]) {
      const source = await migrate([
        { class: 'SaveButton', roles: ['Editor'], definition: { name: 'send', targetStep: 'review' } },
      ]);
      const dest = await migrate([], { name: 'dest' });
      linkMigrationWorkflow(
        [source, dest],
        [{ name: 'review', config: { form: 'dest', authorization: { transitionRoles } } }],
        {}
      );
      assert(!source.form.componentDefinitions.some((item: any) => item.component.config?.targetStep === 'review'));
      assert(
        migrationReport(source.graph).rules.some(
          r => r.status === 'unsupported' && /no common transition role/.test(r.reason)
        )
      );
    }
  });
  for (const [name, mapped] of [
    ['CustomConsent', 'Toggle'],
    ['CustomDate', 'DateTime'],
  ]) {
    it('blocks required ' + name + ' mapped to ' + mapped, async () => {
      const { report } = await migrate(
        [{ class: name, definition: { name: 'item', required: true } }],
        {},
        { version: 1, classes: { [name]: mapped } }
      );
      assert(report.rules.some(r => r.weakensValidation && r.reason.includes('Required ' + mapped)));
    });
  }
  it('reports ignored selector required and DateTime storage without blocking', async () => {
    const { form, report } = await migrate([
      { class: 'RelatedObjectSelector', definition: { name: 'record', required: true } },
      { class: 'DateTime', definition: { name: 'date', valueFormat: 'DD/MM/YYYY', timePickerOpts: {} } },
    ]);
    assert(!form.componentDefinitions[0].model.config.validators.some((v: any) => v.class === 'required'));
    assert(!report.rules.some(r => r.weakensValidation));
    assert(report.rules.some(r => r.status === 'unsupported' && /ignored required/.test(r.reason)));
    assert(report.rules.some(r => r.status === 'unsupported' && /DD.MM.YYYY.*timePickerOpts.*ISO/.test(r.reason)));
  });
  it('keeps the initial row blocker when a getter writes a target property', async () => {
    const { report } = await migrate([
      text('driver'),
      {
        class: 'RepeatableContainer',
        compClass: 'RepeatableTextfieldComponent',
        definition: {
          name: 'rows',
          fields: [text('entry', { required: true })],
          subscribe: {
            driver: {
              onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'x', targetProperty: 'value' }],
            },
          },
        },
      },
    ]);
    assert(report.rules.some(r => r.weakensValidation && r.reason.includes('initial v4 row')));
  });
  it('ignores outer subscriptions and publishers when deciding whether to remove required', async () => {
    const load = { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } };
    for (const action of ['setRequired', 'setVisibility']) {
      const subscribe = { driver: { onValueLoaded: [{ action }], formModel_$_valueChanges: [{ action }] } };
      const target = { required: true, ...(action === 'setVisibility' && { visibilityCriteria: 'show' }) };
      for (const fields of [
        [text('driver', { subscribe: load }), { ...text('answer', target), subscribe }],
        [{ ...text('driver'), subscribe: load }, text('answer', { ...target, subscribe })],
      ]) {
        const { form, report } = await migrate(fields);
        assert(form.componentDefinitions[1].model.config.validators.some((v: any) => v.class === 'required'));
        assert(
          report.rules.some(
            r => r.status === 'unsupported' && !r.weakensValidation && r.reason.includes('not used in v4')
          )
        );
      }
    }
    const { graph, report } = await migrate([
      { ...text('driver'), publish: { onValueUpdate: { modelEventSource: 'valueChanges' } } },
    ]);
    assert.equal(graph.fields.get('/fields/0')?.publishesValueUpdate, false);
    assert.match(report.rules[0].reason, /not used in v4/);
  });
  it('reacts to arrays of void results unless the whole array is passed to the action', async () => {
    for (const dataAsArray of [true, false]) {
      const subscribe = { driver: { formModel_$_valueChanges: [{ action: 'setVisibility', dataAsArray }] } };
      const { report } = await migrate([
        {
          class: 'RepeatableContainer',
          compClass: 'RepeatableTextfieldComponent',
          definition: { name: 'driver', fields: [text('entry')] },
        },
        { class: 'DateTime', definition: { name: 'end', adjustStartRange: true, subscribe } },
      ]);
      assert.equal(
        report.rules.some(r => r.weakensValidation && r.reason.includes('adjustStartRange')),
        !dataAsArray
      );
    }
  });
  it('leaves controls editable where v4 ignored readOnly', async () => {
    for (const name of ['TextArea', 'DateTime', 'VocabField']) {
      const { form, report } = await migrate([
        {
          class: name,
          definition: { name: 'answer', readOnly: true, sourceType: 'query', vocabQueryId: 'lookup-contributor' },
        },
      ]);
      assert(!form.componentDefinitions[0].component.config.readonly);
      assert(report.rules.some(r => !r.weakensValidation && r.reason.includes('ignored readOnly')));
    }
  });
  it('reports unsupported radio readOnly', async () => {
    const { report } = await migrate([
      {
        class: 'SelectionField',
        compClass: 'SelectionFieldComponent',
        definition: { name: 'choice', controlType: 'radio', readOnly: true, options: [{ value: 'yes', label: 'Yes' }] },
      },
    ]);
    assert(report.rules.some(r => r.reason.includes('Unsupported readOnly on SelectionField')));
  });
  it('reports zero-row options and only blocks them for validated rows', async () => {
    for (const key of ['allowZeroRows', 'hideWhenZeroRows']) {
      for (const required of [true, false]) {
        const { report } = await migrate([
          {
            class: 'RepeatableContainer',
            compClass: 'RepeatableTextfieldComponent',
            definition: {
              name: 'rows',
              [key]: true,
              minimumEntries: 1,
              maximumEntries: 0,
              fields: [text('entry', { required })],
            },
          },
        ]);
        const issue = report.rules.find(r => r.reason.includes(key));
        assert(issue && !issue.reason.includes('limits'));
        assert.equal(!!issue.weakensValidation, required);
      }
    }
  });
  it('keeps a saved true load live when a Toggle has no update publisher', async () => {
    const source = {
      class: 'Toggle',
      definition: {
        name: 'driver',
        value: true,
        subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } },
      },
    };
    for (const action of ['setRequired', 'setRequiredAndClearValueOnFalse']) {
      const target = text('out', {
        subscribe: { driver: { onValueLoaded: [{ action }], onValueUpdate: [{ action }] } },
      });
      const bus = { events: new Map(), pending: [] };
      const driver = new Field(structuredClone(source.definition), bus);
      const legacy = new Field(structuredClone(target.definition), bus);
      driver.setValue(Field.setToggle(source.definition, true));
      driver.fire('form', 'onFormLoaded', {});
      assert.equal(legacy.required, true);
      const { report } = await migrate([source, target]);
      assert.deepEqual(
        report.rules.filter(r => r.weakensValidation).map(r => r.id),
        ['/fields/1/definition/subscribe/driver/onValueLoaded/0']
      );
    }
  });
  it('does not assume criteria and arbitrary methods are silent', async () => {
    for (const d of [
      { visibilityCriteria: { action: 'publishValueUpdated' } },
      { visibilityCriteria: [{ action: 'custom' }] },
      { subscribe: { form: { onFormLoaded: [{ action: 'onValueUpdate.emit' }] } } },
    ]) {
      const { report } = await migrate([
        text('driver', d),
        text('out', { subscribe: { driver: { onValueUpdate: [{ action: 'setRequired' }] } } }),
      ]);
      assert(report.rules.some(r => r.id.includes('/driver/') && r.weakensValidation));
    }
  });
  it('separates range reactions from void actions and dead updates', async () => {
    const subscribe = {
      driver: { onValueUpdate: [{}] },
      form: {
        onValueChange: [{ action: 'setRequiredIfDependenciesHaveValue' }],
        onFormLoaded: [{ action: 'publishValueLoaded' }],
        other: [{ action: 'setVisibility' }],
      },
    };
    const { report } = await migrate([
      text('driver'),
      {
        class: 'DateTime',
        definition: { name: 'end', adjustStartRange: true, requiredIfHasValue: ['driver', 'end'], subscribe },
      },
    ]);
    assert(!report.rules.some(r => r.reason.includes('adjustStartRange')));
    assert(
      report.rules.some(
        r => r.weakensValidation && r.reason.includes('requiredIfHasValue') && r.recipe.includes('requiredIfHasValue')
      )
    );
  });
  it('preserves native readonly after constructing default and publication text controls', async () => {
    const names = ['raidUrl', 'dataowner_name', 'dataLicensingAccess_manager', 'citation_generated'];
    const { form } = await migrate(names.map(name => text(name, { type: 'text', readOnly: true, required: true })));
    const constructed = await new ConstructFormConfigVisitor(logger).start({ data: form, formMode: 'edit' });
    const controls = constructed.componentDefinitions.filter(field => names.includes(field.name));
    for (const field of controls) {
      assert.equal(field.component.config.readonly, true, field.name);
      assert(field.model.config.validators.some(v => v.class === 'required'));
    }
    assert.equal(controls.length, names.length);
    const { report } = await migrate([{ class: 'Toggle', definition: { name: 'flag', readOnly: true } }]);
    assert(report.rules.some(r => r.reason.includes('Unsupported readOnly')));
  });
  it('flags explicit repeatable limits', async () => {
    for (const key of ['minimumEntries', 'maximumEntries']) {
      const { report } = await migrate([
        {
          class: 'RepeatableContainer',
          compClass: 'RepeatableTextfieldComponent',
          definition: { name: 'rows', [key]: 2, fields: [text('entry')] },
        },
      ]);
      assert(report.rules.some(r => r.weakensValidation && r.reason.includes(key)));
    }
  });
  it('classifies indexed actions, property writes and unknown validation effects', async () => {
    const actions = [
      { action: 'setRequiredCustom' },
      { action: 'enableValidators' },
      { action: 'toggleConditionalValidation' },
      { action: 'custom' },
      { action: 'utilityService.runTemplate', includeFieldInFnCall: true, template: '<%= data %>' },
      { action: 'utilityService.runTemplate', template: '<%= field.setRequired(true) %>' },
      { action: 'setAnotherProperty', propertyPath: 'title', template: '<%= data.field.setRequired(true) %>' },
      ...['required', 'validators', 'activeValidators', 'requiredIfHasValue'].flatMap(key => [
        { action: 'setProp', props: { first: { key } } },
        { action: 'setAnotherProperty', propertyPath: 'nested.' + key },
        { action: 'setValue', targetProperty: 'nested[' + key + ']' },
        { action: 'utilityService.runTemplate', targetProperty: key },
      ]),
    ];
    const { report } = await migrate([
      text('source'),
      text('out', {
        subscribe: { source: { formModel_$_valueChanges: { ...actions } } },
      }),
    ]);
    assert.equal(report.rules.filter(r => r.weakensValidation).length, actions.length);
    const inactive = await migrate([
      text('source'),
      text('out', {
        subscribe: { source: { onValueUpdate: [{ action: 'setProp', props: { x: { key: 'required' } } }] } },
      }),
    ]);
    assert(inactive.report.rules.some(r => !r.weakensValidation && /Inactive in v4/.test(r.reason)));
  });
  it('keeps loaded and status events live and exempts only silent updates', async () => {
    const action = { action: 'setProp', valueTest: ['yes'], props: [{ key: 'required', val: true }] };
    const target = text('out', {
      subscribe: { driver: { onValueLoaded: [action] } },
    });
    const bus = { events: new Map(), pending: [] };
    const driver = new Field({ name: 'driver', value: 'yes' }, bus);
    const legacy = new Field(structuredClone(target.definition), bus);
    driver.publishValueLoaded();
    assert.equal(legacy.required, true);
    for (const event of ['onValueLoaded', 'formModel_$_statusChanges']) {
      const out = text('out', { subscribe: { driver: { [event]: [action] } } });
      const { report } = await migrate([text('driver'), out]);
      assert(report.rules.some(r => r.weakensValidation && r.id.includes(event)));
    }
    for (const method of ['publishValueUpdated', 'publishProcessedValueUpdated']) {
      const source = text('driver', { subscribe: { form: { onFormLoaded: [{ action: method }] } } });
      const out = text('out', { subscribe: { driver: { onValueUpdate: [action] } } });
      assert((await migrate([source, out])).report.rules.some(r => r.id.includes('/driver/') && r.weakensValidation));
    }
  });
  it('gates unsupported visibility templates with a mutable field argument', async () => {
    const visibilityCriteria = {
      type: 'function',
      action: 'utilityService.runTemplate',
      passCriteria: true,
      includeFieldInFnCall: true,
      template: '<%= field.setRequired(true) %>',
    };
    const { report } = await migrate([text('out', { visibilityCriteria })]);
    assert(report.rules.some(r => r.kind === 'visibilityCriteria' && r.weakensValidation));
  });
  it('reports pass-through reactions and date minimum changes', async () => {
    for (const actions of [
      [],
      {},
      [{}],
      [{ action: 'utilityService.runTemplate', template: '<%= data %>' }],
      [{ action: 'utilityService.getPropertyFromObject', field: 'date' }],
    ]) {
      const subscribe = { driver: { formModel_$_valueChanges: actions } };
      const target = { class: 'DateTime', definition: { name: 'end', adjustStartRange: true, subscribe } };
      const { report } = await migrate([text('driver'), target]);
      assert(
        report.rules.some(
          r => r.weakensValidation && r.reason.includes('adjustStartRange') && r.recipe.includes('bsFullConfig.minDate')
        )
      );
      if (!Object.keys(actions).length) {
        const legacy = new Field({ name: 'out', subscribe });
        legacy.fire('driver', 'formModel.valueChanges', 'date');
        assert.equal(legacy.reacted.value, 'date');
        const plain = await migrate([text('driver'), text('out', { subscribe })]);
        assert(plain.report.rules.some(r => !r.weakensValidation && r.reason.includes('pass-through reactEvent')));
      }
    }
    const empty = await migrate([text('driver'), text('out', { subscribe: { driver: {} } })]);
    assert(!empty.report.rules.some(r => r.weakensValidation));
  });
  it('rejects conflicting modes and retains vocabulary validation for a string false flag', async () => {
    await assert.rejects(migrate([{ ...text('out'), viewOnly: true, editOnly: true }]), /Conflicting/);
    const { form, graph } = await migrate([
      {
        class: 'VocabField',
        compClass: 'VocabFieldComponent',
        viewOnly: 'false',
        definition: { name: 'term', required: true, sourceType: 'query', vocabQueryId: 'lookup-contributor' },
      },
    ]);
    assert(graph.fields.get('/fields/0')?.modes.includes('edit'));
    assert(form.componentDefinitions[0].model.config.validators.length || form.validators.length);
  });
  it('preserves omissions with inner roles and allows explicit omission of protected fields', async () => {
    const field = { ...text('private', { roles: ['Admin'] }), needsEditAccess: true };
    await assert.rejects(migrate([field, field]), /needsEditAccess.*fields\/0.*fields\/1/);
    const resolved = await migrate([field], {}, { version: 1, editOnly: ['/fields/0'] });
    assert.deepEqual(resolved.form.componentDefinitions[0].constraints.allowModes, ['edit']);
    const { report } = await migrate([field], {}, { version: 1, omissions: ['/fields/0'] });
    assert.equal(report.rules[0].status, 'overridden');
  });
  for (const mode of ['splitNames', 'freeText'])
    it('gates ' + mode + ' session state and accepts removed optional validators', async () => {
      const { graph, report } = await migrate([
        {
          class: 'ContributorField',
          definition: {
            name: 'person',
            [mode]: true,
            activeValidators: { email: ['required'] },
          },
        },
        {
          class: 'ContributorField',
          definition: { name: 'other', splitNames: true, activeValidators: { email: null } },
        },
        { class: 'ContributorField', definition: { name: 'empty', splitNames: true, activeValidators: { email: [] } } },
      ]);
      const gap = report.rules.filter(r => r.weakensValidation);
      assert.equal(gap.length, 1);
      assert(gap[0].reason.includes('session'));
      const accepted = migrationReport(graph, {
        version: 1,
        validationOverrides: { [gap[0].id]: 'Accept saved-name semantics' },
      });
      assert(accepted.rules.some(r => r.id === gap[0].id && r.status === 'overridden' && !r.weakensValidation));
    });
  it('replaces unsupported subscription actions and rejects unused value overrides', async () => {
    const out = text('out', { subscribe: { driver: { formModel_$_valueChanges: [{ action: 'custom' }] } } });
    const value = 'formData.driver';
    const overrides = { version: 1, expressions: { '/out': { value } } };
    const original = await migrate([text('driver'), out]);
    assert(original.report.rules.some(r => r.id.includes('/subscribe/driver/') && r.status === 'unsupported'));
    const { form, report } = await migrate([text('driver'), out], {}, overrides);
    assert(report.rules.some(r => r.id.includes('/subscribe/driver/') && r.weakensValidation));
    assert.equal(form.componentDefinitions[1].expressions[0].config.template, value);
    await assert.rejects(migrate([text('driver'), text('out')], {}, overrides), /Unused migration overrides/);
  });
  it('separates value overrides from visibility and load subscriptions', async () => {
    const overrides = { version: 1, expressions: { '/out': { value: 'formData.driver' } } };
    const visibility = {
      action: 'updateVisibility',
      field: 'choice',
      fieldValue: 'yes',
      targetProperty: 'visible',
      debug: true,
    };
    for (const action of [visibility, { action: 'setVisibility' }, { action: 'publishValueLoaded' }]) {
      const out = text('out', { subscribe: { choice: { formModel_$_valueChanges: [action] } } });
      await assert.rejects(migrate([text('choice'), out], {}, overrides), /Unused migration overrides/);
    }
    const out = text('out', {
      subscribe: {
        driver: { formModel_$_valueChanges: [{ action: 'custom' }, { action: 'setVisibility' }] },
        choice: { formModel_$_valueChanges: [visibility] },
      },
    });
    const { form, report } = await migrate([text('driver'), text('choice'), out], {}, overrides);
    assert.deepEqual(
      form.componentDefinitions[2].expressions.map((e: any) => e.config.target),
      ['model.value', 'field.visible']
    );
    for (const r of report.rules) {
      if (r.id.endsWith('/driver/formModel_$_valueChanges/0')) assert(r.weakensValidation);
      else assert.equal(r.status, r.id.includes('/driver/') ? 'overridden' : 'converted');
    }
  });
  it('rejects value overrides that would discard required side effects', async () => {
    for (const action of [
      { action: 'setRequiredAndClearValueOnFalse' },
      { action: 'setProp', valueTest: [true], valueFalse: [false], props: [{ key: 'required', val: true }] },
    ]) {
      const out = text('out', { subscribe: { driver: { formModel_$_valueChanges: [action] } } });
      await assert.rejects(
        migrate([text('driver'), out], {}, { version: 1, expressions: { '/out': { value: 'null' } } }),
        /Value override would discard the conditional required predicate/
      );
    }
  });
  it('names both dependencies when the form event cannot be resolved', async () => {
    const out = text('endDate', {
      requiredIfHasValue: ['startDate', 'endDate'],
      subscribe: { form: { onValueChange: [{ action: 'setRequiredIfDependenciesHaveValue' }] } },
    });
    const { report } = await migrate([text('startDate'), out]);
    assert(report.rules.some(r => r.weakensValidation && r.reason.includes('requiredIfHasValue: startDate, endDate')));
  });
  it('diagnoses previous-parent timing even with matching dependency subscriptions', async () => {
    const out = text('out', {
      requiredIfHasValue: ['driver'],
      subscribe: { driver: { formModel_$_valueChanges: [{ action: 'setRequiredIfDependenciesHaveValue' }] } },
    });
    const { report, form } = await migrate([text('driver'), out]);
    assert(report.rules.some(r => r.status === 'unsupported' && /previous parent value/.test(r.reason)));
    assert(!form.validators.length);
  });
  it('requires changes for non-submission transitions', async () => {
    for (const options of [{}, { isSubmissionButton: false }]) {
      const { form } = await migrate([
        { class: 'SaveButton', definition: { name: 'send', targetStep: 'review', ...options } },
      ]);
      assert.equal(form.componentDefinitions[0].component.config.disableWhenPristine, true);
    }
  });
  it('warns for unknown record-type policies and applies workflow overrides last', async () => {
    const source = await migrate([{ class: 'SaveButton', definition: { name: 'send', targetStep: 'review' } }]);
    const dest = await migrate([], { name: 'dest' });
    const steps = [{ name: 'review', config: { form: 'dest' } }];
    const issue = source.report.rules.find(
      r => r.status === 'unsupported' && r.reason.includes('requires validationOperations ')
    );
    assert.deepEqual(JSON.parse(issue!.reason.split('requires validationOperations ')[1]), {
      'submit-review': { enabledValidationGroups: ['all'], allowedTargetSteps: ['review'] },
    });
    linkMigrationWorkflow([source, dest], steps);
    assert(!migrationReport(source.graph).rules.some(r => r.reason.includes('requires validationOperations ')));
    assert([...source.graph.warnings.values()].some(w => w.includes('record-type policy unknown; verify manually')));
    assert(
      migrationReport(source.graph).rules.some(r => r.status === 'unsupported' && /policy unknown/.test(r.reason))
    );
    const operations = { 'submit-review': { enabledValidationGroups: ['none'] } };
    const config = {
      form: 'dest',
      recordValidation: {
        operations: {
          'submit-review': { enabledValidationGroups: ['all'] },
        },
      },
    };
    linkMigrationWorkflow([source, dest], [{ name: 'review', config }], operations);
    assert(!migrationReport(source.graph).rules.some(r => /policy unknown/.test(r.reason)));
    assert(![...source.graph.warnings.keys()].some(key => key.endsWith('/transition')));
  });
  it('keeps transitions unlinked when destination overrides narrow validation', async () => {
    for (const group of [' NONE ', 'none', 'partial']) {
      const source = await migrate([{ class: 'SaveButton', definition: { name: 'send', targetStep: 'review' } }]);
      const dest = await migrate([], { name: 'dest' });
      dest.form.validationGroups = { partial: { initialMembership: 'none' } };
      const recordValidation = { operations: { 'submit-review': { enabledValidationGroups: [group] } } };
      const config = { form: 'dest', ...(group === ' NONE ' && { recordValidation }) };
      linkMigrationWorkflow(
        [source, dest],
        [{ name: 'review', config }],
        group === ' NONE ' ? {} : recordValidation.operations
      );
      const report = migrationReport(source.graph, { version: 1 });
      assert(report.rules.some(r => r.status === 'unsupported' && /Full validation required/.test(r.reason)));
      assert(report.warnings.some(w => w.id.endsWith('/transition')));
      assert(!dest.form.validationOperations?.['submit-review']);
    }
  });
  for (const action of ['setRequired', 'setRequiredAndClearValueOnFalse']) {
    for (const required of [true, false]) {
      it('diagnoses session state for ' + action + ' with required=' + required, async () => {
        const subscribe = { driver: { formModel_$_valueChanges: [{ action }] } };
        const target = text('out', { required, subscribe });
        const bus = { events: new Map(), pending: [] };
        const driver = new Field({ name: 'driver' }, bus);
        const legacy = new Field(target.definition, bus);
        driver.setValue(!required);
        new Field({ name: 'other' }, bus).setValue('later edit');
        assert.equal(legacy.required, !required);
        // Reopening the same saved driver value does not replay a change event.
        const reopened = new Field(target.definition);
        assert.equal(reopened.required, required);
        const { form, report } = await migrate([text('driver'), target]);
        assert(
          report.rules.some(r => r.status === 'unsupported' && r.weakensValidation && /across saves/.test(r.reason))
        );
        assert(!form.validators.length);
        assert(!form.componentDefinitions[1].expressions?.length);
      });
    }
  }
  it('flags lost component checks and refuses stale validation overrides', async () => {
    const { graph, report } = await migrate([
      { class: 'Unknown', definition: { name: 'lost', required: true } },
      { class: 'ContributorField', definition: { name: 'person', activeValidators: { missing: ['required'] } } },
    ]);
    assert.deepEqual(
      report.rules.filter(r => r.weakensValidation).map(r => r.id),
      ['/fields/0/component', '/fields/1/component']
    );
    assert.throws(
      () => migrationReport(graph, { version: 1, validationOverrides: { unknown: 'manual' } }),
      /Unknown validation gap/
    );
    const resolved = migrationReport(
      graph,
      { version: 1, validationOverrides: { '/fields/0/component': 'manual' } },
      true
    );
    assert.equal(resolved.rules.filter(r => r.weakensValidation).length, 1);
    assert(!JSON.stringify(resolved).includes('"manual"'));
  });
  it('retains static checks when the required driver has a static load value', async () => {
    const [driver, date] = structuredClone(require('../resources/v4-migration/publication.json').embargo);
    driver.definition.value = true;
    date.class = 'TextField';
    delete date.compClass;
    date.definition.required = true;
    const { form, report } = await migrate([driver, date]);
    assert.equal(report.rules.filter(r => r.weakensValidation).length, 2);
    assert.equal(form.componentDefinitions[1].model.config.validators[0].class, 'required');
    assert(!form.validators?.length);
  });
  it('diagnoses a change-only required setProp without partially converting the pipeline', async () => {
    const action = {
      action: 'setProp',
      valueTest: [true],
      valueFalse: [false],
      props: [
        { key: 'visible', val: true },
        { key: 'required', val: true },
      ],
    };
    const { report, form } = await migrate([
      { class: 'Toggle', definition: { name: 'driver', value: false } },
      text('out', { subscribe: { driver: { formModel_$_valueChanges: [action] } } }),
    ]);
    assert(report.rules.some(r => r.status === 'unsupported' && r.weakensValidation && /across saves/.test(r.reason)));
    assert(!form.componentDefinitions[1].expressions?.length);
  });
  for (const [layer, reason] of [
    [{ roles: ['Reviewer'] }, /common role/],
    [{ allowedTargetSteps: ['other'] }, /excludes target step/],
    [{ enabledValidationGroups: ['fullreview'] }, /unknown validation group/],
    [{ enabledValidationGroups: [1] }, /malformed/],
  ] as const) {
    it('diagnoses impossible or invalid workflow policy ' + JSON.stringify(layer), async () => {
      const source = await migrate([
        { class: 'SaveButton', roles: ['Editor', 'Reviewer'], definition: { name: 'send', targetStep: 'review' } },
      ]);
      const dest = await migrate([], { name: 'dest' }, { version: 1, validationGroups: { fullReview: 'all' } });
      const config = { form: 'dest', recordValidation: { operations: { 'submit-review': layer } } };
      linkMigrationWorkflow([source, dest], [{ name: 'review', config }], { 'submit-review': { roles: ['Editor'] } });
      const report = migrationReport(source.graph);
      assert(report.rules.some(r => r.status === 'unsupported' && reason.test(r.reason)));
      assert(report.warnings.some(w => w.id.endsWith('/transition')));
      assert(!dest.form.validationOperations?.['submit-review']);
    });
  }
  it('preserves mixed-case group names across form and workflow policy resolution', async () => {
    const overrides = { version: 1, validationGroups: { fullReview: 'all' } };
    const source = await migrate(
      [
        {
          class: 'SaveButton',
          definition: { name: 'send', targetStep: 'review', enabledValidationGroups: ['fullReview'] },
        },
      ],
      {},
      overrides
    );
    const dest = await migrate([], { name: 'dest' }, overrides);
    const config = {
      form: 'dest',
      recordValidation: {
        operations: {
          'submit-review': { enabledValidationGroups: ['fullReview'] },
        },
      },
    };
    linkMigrationWorkflow([source, dest], [{ name: 'review', config }], {});
    assert.deepEqual(dest.form.validationOperations['submit-review'].enabledValidationGroups, ['fullReview']);
    assert(!migrationReport(source.graph).warnings.some(w => w.id.endsWith('/transition')));
  });
  for (const event of ['changed', 'onValueUpdate', 'valueChanges', 'onValueChange']) {
    for (const action of ['setRequired', 'setRequiredAndClearValueOnFalse', 'setRequiredIfDependenciesHaveValue']) {
      it('classifies TextField ' + event + ' for ' + action, async () => {
        const target = text('out', {
          requiredIfHasValue: ['driver'],
          subscribe: { driver: { [event]: [{ action }] } },
        });
        const bus = { events: new Map(), pending: [] };
        const driver = new Field({ name: 'driver' }, bus);
        const legacy = new Field({ ...target.definition, required: false }, bus);
        driver.setValue('yes');
        assert.equal(legacy.required, false);
        const { form, report } = await migrate([text('driver'), target]);
        assert(
          report.rules.some(
            r =>
              r.status === 'unsupported' &&
              (event === 'onValueUpdate'
                ? !r.weakensValidation && /Inactive in v4/.test(r.reason)
                : r.weakensValidation)
          )
        );
        assert(!form.validators.length);
        assert(!form.componentDefinitions[1].expressions?.length);
      });
    }
  }
  it('checks both transition group definitions before installing an operation', async () => {
    for (const [from, to] of [
      ['all', undefined],
      ['all', 'all'],
    ]) {
      const groups = (membership?: string) => ({
        version: 1,
        validationGroups: membership ? { check: membership } : {},
      });
      const source = await migrate(
        [
          {
            class: 'SaveButton',
            definition: {
              name: 'send',
              targetStep: 'review',
              enabledValidationGroups: ['check'],
            },
          },
        ],
        {},
        groups(from)
      );
      const dest = await migrate([], { name: 'dest' }, groups(to));
      const link = () =>
        linkMigrationWorkflow(
          [source, dest],
          [
            { name: 'draft', config: { form: source.form.name } },
            { name: 'review', config: { form: 'dest' } },
          ]
        );
      if (from === to) link();
      else {
        assert.throws(link, /validation group/);
        assert(!dest.form.validationOperations?.['submit-review']);
      }
    }
  });
  it('allows pristine submission while preserving validation groups', async () => {
    const { form } = await migrate([
      {
        class: 'SaveButton',
        definition: {
          name: 'send',
          isSubmissionButton: true,
          enabledValidationGroups: ['all'],
        },
      },
    ]);
    const button = form.componentDefinitions[0].component.config;
    assert.equal(button.disableWhenPristine, false);
    assert.equal(button.forceSave, true);
    assert.deepEqual(button.enabledValidationGroups, ['all']);
  });
  for (const [kind, definition, reason] of [
    ['SaveButton', { label: 'Publish', clickedValue: 'published' }, /Publish.*clickedValue.*control item/],
    ['SaveButton', { additionalData: { state: 'sent' } }, /additionalData/],
    ['SaveButton', { redirectLocation: '/edit/@referrer_rdmp' }, /@referrer_rdmp/],
    ['Toggle', { required: true }, /stored false/],
    ['HtmlRaw', { template: '<%= data.title %>' }, /Dynamic HtmlRaw/],
    ['CustomConsent', { controlType: 'checkbox' }, /CustomConsent/],
    ['CustomConsent', { controlType: 'radio' }, /CustomConsent/],
  ] as const) {
    it('reports ' + kind + JSON.stringify(definition), async () => {
      const { report } = await migrate([{ class: kind, definition: { name: 'item', ...definition } }]);
      assert(
        report.rules.some(r => r.status === 'unsupported' && reason.test(r.reason)),
        JSON.stringify(report.rules)
      );
    });
  }
  it('accepts an explicit checkbox class mapping before post-processing', async () => {
    const { form, report } = await migrate(
      [{ class: 'CustomConsent', definition: { name: 'item', controlType: 'checkbox' } }],
      {},
      { version: 1, classes: { CustomConsent: 'Toggle' } }
    );
    assert.equal(form.componentDefinitions[0].component.class, 'CheckboxInputComponent');
    assert(report.rules.some(r => r.status === 'overridden'));
  });
  it('preserves static HtmlRaw templates', async () => {
    const template = '<b>Static</b>';
    const { form } = await migrate([{ class: 'HtmlRaw', definition: { name: 'body', template } }]);
    assert.equal(form.componentDefinitions[0].component.config.content, template);
  });
  it('diagnoses row and timing dependent required rules', async () => {
    const { report } = await migrate([
      text('driver'),
      text('out', {
        requiredIfHasValue: ['driver', 'missing'],
        subscribe: { driver: { formModel_$_valueChanges: [{ action: 'setRequiredIfDependenciesHaveValue' }] } },
      }),
    ]);
    assert.equal(report.rules[0].status, 'unsupported');
  });
  it('diagnoses skipped validation and links only fully validated destination policies', async () => {
    for (const skipValidationOnSave of [true, false, undefined])
      for (const disableValidation of [true, false, undefined]) {
        const button = {
          class: 'SaveButton',
          compClass: 'SaveButtonComponent',
          definition: { name: 'save', disableValidation },
        };
        const source = await migrate(
          [button, { ...button, definition: { ...button.definition, name: 'send', targetStep: 'review' } }],
          { skipValidationOnSave }
        );
        const dest = await migrate([text('required', { required: true })], { name: 'review-form' });
        const [save, send] = source.form.componentDefinitions.map((c: any) => c.component.config);
        const skip = Field.bypassesInvalid(skipValidationOnSave, disableValidation);
        assert.deepEqual(save.enabledValidationGroups, ['all']);
        assert.deepEqual(source.form.enabledValidationGroups, ['all']);
        assert(!save.forceSave && !send.forceSave);
        assert(!save.operation);
        assert.equal(send.operation, 'submit-review');
        const reasons = source.report.rules.filter(r => r.status === 'unsupported').map(r => r.reason);
        assert.equal(
          reasons.includes('v4 button save skipped validation; configure a v5 validation policy manually'),
          skip
        );
        assert.equal(
          reasons.some(r =>
            r.includes('v4 transition draft→review skipped validation; configure a v5 validation policy manually')
          ),
          skip
        );
        assert(!source.form.validationOperations?.[send.operation]);
        assert(source.report.warnings.some(w => w.id.endsWith('/transition')));
        linkMigrationWorkflow(
          [source, dest],
          [
            { name: 'draft', config: { form: source.form.name } },
            { name: 'review', config: { form: 'review-form' } },
          ]
        );
        assert.deepEqual(dest.form.validationOperations[send.operation], {
          enabledValidationGroups: save.enabledValidationGroups,
          allowedTargetSteps: ['review'],
        });
        await migrateFormConfigVerify(dest.form, logger);
      }
  });
  it('maps aliases, boolean and tree controls, content, omissions and gaps', async () => {
    const classes = [
      'HiddenValue',
      'HtmlRaw',
      'WorkspaceSelectorField|WorkspaceSelectorFieldComponent',
      'Toggle|ToggleComponent',
      'TreeSelector|TreeSelectorComponent',
      'NotInFormField|TextBlockComponent',
      'AnchorOrButton|TextBlockComponent',
      'Spacer',
      'EventHandler',
      'RecordPermissionsField',
      'AsynchField',
      'ActionButton',
      'PageTitle',
    ];
    const fields = classes.map((key, i) => {
      const [kind, compClass] = key.split('|');
      return {
        class: kind,
        compClass,
        definition: {
          name: 'item' + i,
          ...(i === 3
            ? { value: true }
            : i === 4
              ? { vocabId: 'tree', value: [{ notation: 'a', label: 'A', name: 'a - A' }] }
              : { value: 'sample' }),
        },
      };
    });
    const { form, report } = await migrate(fields);
    const controls = form.componentDefinitions.filter((c: any) => c.name.startsWith('item'));
    assert.deepEqual(
      controls.map((c: any) => c.component.class),
      [
        'SimpleInputComponent',
        'ContentComponent',
        'WorkspaceSelectorComponent',
        'CheckboxInputComponent',
        'CheckboxTreeComponent',
        'ContentComponent',
        'ContentComponent',
      ]
    );
    assert.equal(controls[0].component.config.type, 'hidden');
    assert.equal(controls[3].component.config.booleanMode, true);
    assert.equal(controls[3].model.config.defaultValue, Field.setToggle(fields[3].definition, true));
    assert.equal(controls[4].component.config.vocabRef, 'tree');
    assert.deepEqual(controls[4].model.config.defaultValue, Field.treeValue(fields[4].definition));
    for (const index of [1, 5, 6]) assert.equal(controls[index].component.config.content, 'sample');
    assert.equal(report.rules.filter(r => r.status === 'unsupported').length, 4);
    assert.equal(report.rules.filter(r => r.status === 'converted').length, 2);
  });
  it('accounts for tab and group omissions without shifting following bindings', async () => {
    const { nested } = require('../resources/v4-migration/fixtures.cjs');
    const fields = structuredClone(nested.fields);
    const tab = fields[0].definition.fields[0].definition.fields;
    tab[0].definition.fields.unshift({ class: 'Spacer' });
    tab.unshift({ class: 'Spacer' }, { class: 'EventHandler' });
    const { graph, report } = await migrate(fields);
    assert.equal(report.rules.filter(r => r.kind === 'component').length, 3);
    assert.deepEqual(graph.resolve('email', 'edit')[0].bindings[0].dataModel, ['person', 'email']);
  });
  it('diagnoses scalar property reads before emitting a partial clear or validator', async () => {
    const changed = [
      { action: 'utilityService.getPropertyFromObject', field: 'missing' },
      { action: 'setRequiredAndClearValueOnFalse' },
    ];
    const { form, report } = await migrate([
      text('driver'),
      text('out', { subscribe: { driver: { formModel_$_valueChanges: changed } } }),
    ]);
    assert.equal(report.rules.length, 2);
    assert(report.rules.every(r => r.status === 'unsupported'));
    assert(!form.validators.length);
    assert(!form.componentDefinitions[1].expressions?.length);
  });
  for (const group of ['none', 'none ', ' NONE ', 'draft', '']) {
    it(
      'rejects narrowed validation for standalone, save and transition operations: ' + JSON.stringify(group),
      async () => {
        const validationGroups = group === 'draft' ? { draft: 'none' } : {};
        const overrides = { version: 1, validationGroups, validationOperations: { save: [group] } };
        await assert.rejects(migrate([], {}, overrides), /Full validation required/);
        for (const targetStep of [undefined, 'review']) {
          const definition = { name: 'save', operation: 'save', targetStep };
          const fields = [text('title', { required: true }), { class: 'SaveButton', definition }];
          await assert.rejects(migrate(fields, {}, overrides), /Full validation required/);
          Object.assign(definition, { enabledValidationGroups: [group] });
          await assert.rejects(migrate(fields, {}, { version: 1, validationGroups }), /Full validation required/);
        }
      }
    );
  }
  it('normalises full validation aliases', async () => {
    const { form } = await migrate(
      [],
      {},
      { version: 1, validationGroups: { ' Check ': 'all' }, validationOperations: { save: [' Check '] } }
    );
    assert.deepEqual(form.validationOperations.save.enabledValidationGroups, ['Check']);
  });
  it('keeps pristine submission enabled when removing a legacy bypass', async () => {
    const { form } = await migrate([{ class: 'SaveButton', definition: { name: 'send', isSubmissionButton: true } }], {
      skipValidationOnSave: true,
    });
    const button = form.componentDefinitions[0].component.config;
    assert.equal(button.forceSave, true);
    assert.equal(button.disableWhenPristine, false);
    assert.deepEqual(button.enabledValidationGroups, ['all']);
  });
  it('retains role restrictions, skips view-only buttons and rejects conflicting destination policies', async () => {
    const button = { class: 'SaveButton', roles: ['Editors'], definition: { name: 'save', operation: 'save' } };
    const source = await migrate(
      [
        button,
        { ...button, viewOnly: true, definition: { name: 'view', operation: 'view' } },
        { ...button, definition: { name: 'send', targetStep: 'review', operation: 'send' } },
      ],
      { skipValidationOnSave: false }
    );
    assert.deepEqual(source.form.validationOperations.save.roles, ['Editors']);
    assert(!source.form.validationOperations.view);
    const dest = await migrate([], { name: 'review-form' }, { version: 1, validationOperations: { send: ['all'] } });
    assert.throws(
      () =>
        linkMigrationWorkflow(
          [source, dest],
          [
            { name: 'draft', config: { form: source.form.name } },
            { name: 'review', config: { form: 'review-form' } },
          ]
        ),
      /Conflicting/
    );
  });
  it('redirects related metadata to an explicit selector without duplicating behaviours', async () => {
    const { metadata } = require('../resources/v4-migration/fixtures.cjs');
    const { form, report } = await migrate(
      [...metadata.fields, { ...text('second'), class: 'RelatedObjectSelector' }],
      {},
      { version: 1, relatedSources: { '/first': '/second' } }
    );
    assert.equal(form.behaviours.filter((b: any) => b.condition === '/second::field.value.changed').length, 1);
    assert(report.rules.some(r => r.status === 'overridden'));
  });
  it('reports non-portable tree and toggle configuration and unknown classes', async () => {
    const { report } = await migrate([
      { class: 'TreeSelector', definition: { name: 'tree', treeNodes: [{ id: 1 }] } },
      { class: 'Toggle', definition: { name: 'toggle', valueCheck: 'one', checkedWhen: 'two' } },
      { class: 'Unknown', definition: { name: 'unknown' } },
    ]);
    assert.equal(report.rules.filter(r => r.status === 'unsupported').length, 3);
  });
});
