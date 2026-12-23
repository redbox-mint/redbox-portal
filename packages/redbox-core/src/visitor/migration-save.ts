import { VALIDATION_OPERATION_NAME_PATTERN, type ValidationOperationOverride, type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { LegacyFormGraph, MigrationOverrides } from './migration-contracts';

type Config = Record<string, any>;

export interface MigratedWorkflowForm {
  form: FormConfigFrame;
  graph: LegacyFormGraph;
}

function fullValidationGroups(form: FormConfigFrame, operation: string, groups: string[]) {
  if (!Array.isArray(groups) || !groups.length) throw Error('Full validation required for operation ' + operation);
  return groups.map(value => {
    const group = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (group === 'all') return group;
    if (
      !group ||
      group === 'none' ||
      !Object.hasOwn(form.validationGroups ?? {}, group) ||
      form.validationGroups![group].initialMembership !== 'all'
    )
      throw Error(`Full validation required for operation ${operation}: unsafe or unknown validation group "${value}"`);
    return group;
  });
}

function install(form: FormConfigFrame, operation: string, groups: string[], roles?: string[], targetStep?: string) {
  groups = fullValidationGroups(form, operation, groups);
  const operations = (form.validationOperations ??= {});
  const existing = Object.hasOwn(operations, operation) && operations[operation];
  if (existing) {
    if (
      JSON.stringify(existing.roles) !== JSON.stringify(roles) ||
      JSON.stringify(existing.enabledValidationGroups) !== JSON.stringify(groups) ||
      JSON.stringify(existing.allowedTargetSteps) !== JSON.stringify(targetStep ? [targetStep] : [])
    )
      throw Error('Conflicting validation operation ' + operation);
    return;
  }
  if (!VALIDATION_OPERATION_NAME_PATTERN.test(operation) || operation === 'constructor')
    throw Error('Invalid validation operation ' + operation);
  operations[operation] = {
    ...(roles && { roles }),
    enabledValidationGroups: groups,
    allowedTargetSteps: targetStep ? [targetStep] : [],
  };
}

export function migrateSaveOperations(
  graph: LegacyFormGraph,
  components: Map<string, Config>,
  form: FormConfigFrame,
  overrides: MigrationOverrides
) {
  for (const [rawName, membership] of Object.entries(overrides.validationGroups ?? {})) {
    const name = rawName.trim().toLowerCase();
    if (!name || ['all', 'none', '__proto__'].includes(name) || Object.hasOwn(form.validationGroups ?? {}, name))
      throw Error('Invalid validation group ' + rawName);
    if (membership !== 'all') throw Error('Full validation required for validation group ' + name);
    (form.validationGroups ??= {})[name] = { description: name, initialMembership: membership };
  }
  const operations = new Map(Object.entries(overrides.validationOperations ?? {}));
  const standalone = new Set(operations.keys());
  for (const [path, item] of components) {
    if (item.component.class !== 'SaveButtonComponent') continue;
    const button = item.component.config;
    const field = graph.fields.get(path)!;
    if (!field.modes.includes('edit')) continue;
    const legacy = { ...field.raw, ...field.raw.definition };
    const unsupported = [];
    if (legacy.clickedValue != null)
      unsupported.push(
        `SaveButton ${legacy.label || legacy.name} writes clickedValue to control ${legacy.name} before saving in v4. Configure this update manually in v5`
      );
    if (legacy.additionalData != null)
      unsupported.push('additionalData must be merged into submitted metadata explicitly');
    if (/@referrer_\w+/.test(button.redirectLocation ?? ''))
      unsupported.push('Unresolved redirect substitution ' + button.redirectLocation);
    const roleGroups = [...graph.fields.values()]
      .filter(f => f.path === path || path.startsWith(f.path + '/definition/'))
      .map(f => f.raw.roles ?? f.raw.definition?.roles)
      .filter(r => Array.isArray(r) && r.length);
    const roles = roleGroups[0];
    const skip = graph.form.skipValidationOnSave;
    // v4 SaveButton passes disableValidation as forceValidate to DmpForm.isValid.
    const bypass =
      (skip === true && !legacy.disableValidation) || (skip === false && legacy.disableValidation === true);
    const step = button.targetStep;
    if (!button.operation && (legacy.enabledValidationGroups || step))
      button.operation = 'submit' + (step ? '-' + step : '');
    const groups = fullValidationGroups(
      form,
      button.operation ?? legacy.name,
      operations.get(button.operation) ?? legacy.enabledValidationGroups ?? ['all']
    );
    standalone.delete(button.operation);
    if (bypass) {
      const action = step ? 'transition ' + form.name + '→' + step : 'button ' + legacy.name;
      unsupported.push('v4 ' + action + ' skipped validation; configure a v5 validation policy manually');
      delete button.forceSave;
      delete button.disableWhenInvalid;
      if (!step) delete button.operation;
    }
    if (step && legacy.isSubmissionButton !== true) button.disableWhenPristine = true;
    if (legacy.isSubmissionButton === true && !button.targetStep) {
      button.disableWhenPristine = false;
      button.forceSave = true;
    }
    button.enabledValidationGroups = groups;
    const nestedRoles = button.operation && roleGroups.length > 1;
    if (nestedRoles)
      unsupported.push(
        'Nested role restrictions cannot be expressed by one validation operation. Configure an equivalent server authorization policy.'
      );
    if (unsupported.length)
      graph.outcomes.set(path + '/component', {
        status: 'unsupported',
        reason: unsupported.join('. '),
      });
    if (nestedRoles) continue;
    if (step) {
      graph.transitions.set(path, {
        roles,
        targetStep: step,
        operation: button.operation,
        enabledValidationGroups: groups,
      });
      graph.warnings.set(
        path + '/transition',
        'Verify operation ' +
          button.operation +
          ' on the destination form for step ' +
          step +
          ' before enabling this transition.'
      );
    } else if (button.operation) install(form, button.operation, groups, roles);
  }
  for (const name of standalone) {
    install(form, name, operations.get(name)!);
    delete form.validationOperations![name].allowedTargetSteps;
  }
}

// Resolve against the same destination form that RecordValidationService selects.
export function linkMigrationWorkflow(
  forms: MigratedWorkflowForm[],
  steps: { name: string; config: { form: string; recordValidation?: Config } }[],
  recordTypeOperations?: Readonly<Record<string, ValidationOperationOverride>>
) {
  for (const { graph, form } of forms)
    for (const [path, transition] of graph.transitions) {
      const { targetStep, operation, enabledValidationGroups, roles } = transition;
      const matches = steps.filter(step => step.name === targetStep);
      const destinations = forms.filter(f => f.form.name === matches[0]?.config.form);
      if (matches.length !== 1 || destinations.length !== 1)
        throw Error('Unknown or ambiguous workflow destination ' + targetStep);
      fullValidationGroups(form, operation, enabledValidationGroups);
      const destination = destinations[0].form;
      const warning = path + '/transition';
      if (recordTypeOperations === undefined)
        graph.warnings.set(warning, 'Operation ' + operation + ': record-type policy unknown; verify manually');
      // install validates the form policy. Workflow groups take precedence over record-type groups.
      let groups: string[] | undefined;
      for (const layer of [recordTypeOperations, matches[0].config.recordValidation?.operations]) {
        if (layer && Object.hasOwn(layer, operation) && layer[operation]?.enabledValidationGroups !== undefined)
          groups = layer[operation].enabledValidationGroups;
      }
      if (groups !== undefined) {
        try {
          fullValidationGroups(destination, operation, groups);
        } catch (error) {
          const id = path + '/component';
          const prior = graph.outcomes.get(id);
          const reason = prior?.status === 'unsupported' ? prior.reason + '. ' : '';
          graph.outcomes.set(id, { status: 'unsupported', reason: reason + String(error) });
          continue;
        }
      }
      install(destination, operation, enabledValidationGroups, roles, targetStep);
      if (recordTypeOperations !== undefined) graph.warnings.delete(warning);
    }
}
