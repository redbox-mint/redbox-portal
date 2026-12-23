import { VALIDATION_OPERATION_NAME_PATTERN, type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { LegacyFormGraph, MigrationOverrides } from './migration-contracts';

type Config = Record<string, any>;

export interface MigratedWorkflowForm {
  form: FormConfigFrame;
  graph: LegacyFormGraph;
}

function install(
  form: FormConfigFrame,
  operation: string,
  groups: string[],
  roles?: string[],
  targetStep?: string,
  allowedSourceSteps?: string[]
) {
  const operations = (form.validationOperations ??= {});
  const existing = Object.hasOwn(operations, operation) && operations[operation];
  if (existing) {
    if (
      JSON.stringify(existing.roles) !== JSON.stringify(roles) ||
      JSON.stringify(existing.enabledValidationGroups) !== JSON.stringify(groups) ||
      (targetStep &&
        (!existing.requireTargetStep ||
          existing.allowedTargetSteps?.length !== 1 ||
          existing.allowedTargetSteps[0] !== targetStep ||
          !existing.allowedSourceSteps))
    )
      throw Error('Conflicting validation operation ' + operation);
    if (allowedSourceSteps)
      existing.allowedSourceSteps = [...new Set([...existing.allowedSourceSteps!, ...allowedSourceSteps])];
    return;
  }
  if (!VALIDATION_OPERATION_NAME_PATTERN.test(operation) || operation === 'constructor')
    throw Error('Invalid validation operation ' + operation);
  for (const group of groups)
    if (!['all', 'none'].includes(group) && !Object.hasOwn(form.validationGroups ?? {}, group))
      throw Error('Unknown validation group ' + group + ' for operation ' + operation);
  operations[operation] = {
    ...(roles && { roles }),
    ...(targetStep && { requireTargetStep: true, allowedSourceSteps }),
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
  for (const [name, membership] of Object.entries(overrides.validationGroups ?? {})) {
    if (['all', 'none', '__proto__'].includes(name)) throw Error('Invalid validation group ' + name);
    (form.validationGroups ??= {})[name] = { description: name, initialMembership: membership };
  }
  const standalone = new Map(Object.entries(overrides.validationOperations ?? {}));
  for (const [path, item] of components) {
    if (item.component.class !== 'SaveButtonComponent') continue;
    const button = item.component.config;
    const field = graph.fields.get(path)!;
    if (!field.modes.includes('edit')) continue;
    const legacy = { ...field.raw, ...field.raw.definition };
    const unsupported = [];
    if (legacy.additionalData != null)
      unsupported.push('additionalData must be merged into submitted metadata explicitly');
    if (/@referrer_\w+/.test(button.redirectLocation ?? ''))
      unsupported.push('Unresolved redirect substitution ' + button.redirectLocation);
    if (unsupported.length)
      graph.outcomes.set(path + '/component', {
        status: 'unsupported',
        reason: unsupported.join('. '),
      });
    if (legacy.isSubmissionButton === true && !button.targetStep) {
      button.disableWhenPristine = false;
      button.forceSave = true;
    }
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
    if (!button.operation && (bypass || legacy.enabledValidationGroups || step))
      button.operation = (bypass ? 'draft' : 'submit') + (step ? '-' + step : '');
    const groups = overrides.validationOperations?.[button.operation] ??
      legacy.enabledValidationGroups ?? [bypass ? 'none' : 'all'];
    standalone.delete(button.operation);
    if (button.operation && roleGroups.length > 1) {
      graph.outcomes.set(path + '/component', {
        status: 'unsupported',
        reason:
          'Nested role restrictions cannot be expressed by one validation operation. Configure an equivalent server authorization policy.',
      });
      continue;
    }
    button.enabledValidationGroups = groups;
    if (groups.length === 1 && groups[0] === 'none') {
      button.forceSave = true;
      button.disableWhenInvalid = false;
    }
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
  for (const [name, groups] of standalone) {
    install(form, name, groups);
    delete form.validationOperations![name].allowedTargetSteps;
  }
}

// Resolve against the same destination form that RecordValidationService selects.
export function linkMigrationWorkflow(
  forms: MigratedWorkflowForm[],
  steps: { name: string; config: { form: string } }[]
) {
  for (const { graph, form } of forms)
    for (const [path, transition] of graph.transitions) {
      const { targetStep, operation, enabledValidationGroups, roles } = transition;
      const matches = steps.filter(step => step.name === targetStep);
      const destinations = forms.filter(f => f.form.name === matches[0]?.config.form);
      if (matches.length !== 1 || destinations.length !== 1)
        throw Error('Unknown or ambiguous workflow destination ' + targetStep);
      for (const group of enabledValidationGroups) {
        if (group === 'all' || group === 'none') continue;
        const membership = [form, destinations[0].form].map(candidate => {
          if (!Object.hasOwn(candidate.validationGroups ?? {}, group))
            throw Error('Unknown validation group ' + group + ' on ' + candidate.name);
          return candidate.validationGroups![group].initialMembership ?? 'none';
        });
        if (membership[0] !== membership[1]) throw Error('Conflicting validation group membership for ' + group);
      }
      const sources = steps.filter(step => step.config.form === form.name && step.name !== targetStep);
      if (!sources.length || sources.some(source => steps.filter(step => step.name === source.name).length !== 1))
        throw Error('Unknown or ambiguous workflow source for ' + form.name);
      install(
        destinations[0].form,
        operation,
        enabledValidationGroups,
        roles,
        targetStep,
        sources.map(step => step.name)
      );
      graph.warnings.delete(path + '/transition');
    }
}
