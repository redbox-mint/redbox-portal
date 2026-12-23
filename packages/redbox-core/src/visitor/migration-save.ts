import {
  VALIDATION_OPERATION_NAME_PATTERN,
  type ValidationOperationOverride,
  type FormConfigFrame,
} from '@researchdatabox/sails-ng-common';
import { legacyRoles } from './migration-rules';
import { resolveOperationPolicy } from '../validation-operation-policy';
import { LegacyFormGraph, MigrationOverrides } from './migration-contracts';

type Config = Record<string, any>;

export interface MigratedWorkflowForm {
  form: FormConfigFrame;
  graph: LegacyFormGraph;
}

function fullValidationGroups(form: FormConfigFrame, operation: string, groups: string[]) {
  if (!Array.isArray(groups) || !groups.length) throw Error('Full validation required for operation ' + operation);
  return groups.map(value => {
    const group = typeof value === 'string' ? value.trim() : '';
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
    const name = rawName.trim();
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
    const legacy = field.raw.definition ?? {};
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
      .map(f => legacyRoles(f.raw))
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
        buttonIssue: unsupported.join('. ') || undefined,
        roles,
        targetStep: step,
        operation: button.operation,
        enabledValidationGroups: groups,
      });
      const entry = {
        [button.operation]: { ...(roles && { roles }), enabledValidationGroups: groups, allowedTargetSteps: [step] },
      };
      graph.outcomes.set(path + '/component', {
        status: 'unsupported',
        reason: [
          ...unsupported,
          'Destination step ' + step + ' requires validationOperations ' + JSON.stringify(entry),
        ].join('. '),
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
  steps: {
    name: string;
    config: { form: string; recordValidation?: Config; authorization?: { transitionRoles?: string[] } };
  }[],
  recordTypeOperations?: Readonly<Record<string, ValidationOperationOverride>>
) {
  for (const { graph, form } of forms)
    for (const [path, transition] of graph.transitions) {
      const { targetStep, operation, enabledValidationGroups } = transition;
      let roles = transition.roles;
      const matches = steps.filter(step => step.name === targetStep);
      const destinations = forms.filter(f => f.form.name === matches[0]?.config.form);
      if (matches.length !== 1 || destinations.length !== 1)
        throw Error('Unknown or ambiguous workflow destination ' + targetStep);
      const transitionRoles = matches[0].config.authorization?.transitionRoles;
      if (transitionRoles != null) {
        const allowed =
          Array.isArray(transitionRoles) && !transitionRoles.length ? [] : legacyRoles({ roles: transitionRoles });
        roles = roles ? roles.filter(role => allowed.includes(role)) : allowed;
        const pointer = graph.fields.get(path)?.bindings.find(b => !b.companion)?.pointer;
        let container: Config = form;
        let button: Config | undefined;
        let siblings: Config[] = [];
        for (const name of pointer?.split('/').slice(1) ?? []) {
          siblings = container.componentDefinitions;
          const children = siblings?.filter((child: Config) => child.name === name);
          if (children?.length !== 1) throw Error('Ambiguous transition button ' + pointer);
          button = children[0];
          container = button!.component.config;
        }
        if (button?.component.class !== 'SaveButtonComponent' || container.targetStep !== targetStep)
          throw Error('Unknown transition button ' + pointer);
        // An empty allowRoles would expose the button to everyone.
        if (!roles.length) {
          siblings.splice(siblings.indexOf(button), 1);
          graph.transitions.delete(path);
          graph.warnings.delete(path + '/transition');
          graph.outcomes.set(path + '/component', {
            status: 'unsupported',
            reason: 'Removed button with no common transition role for ' + targetStep,
          });
          continue;
        }
        button.constraints.authorization.allowRoles = roles;
      }
      fullValidationGroups(form, operation, enabledValidationGroups);
      const destination = destinations[0].form;
      const warning = path + '/transition';
      // Check a prospective installation before mutating the destination.
      const candidate = { ...destination, validationOperations: { ...destination.validationOperations } };
      install(candidate, operation, enabledValidationGroups, roles, targetStep);
      const { policy, diagnostics } = resolveOperationPolicy(
        operation,
        candidate.validationOperations,
        recordTypeOperations,
        matches[0].config.recordValidation?.operations
      );
      const id = path + '/component';
      // Re-linking with a known policy clears only the previous policy diagnostic.
      const diagnose = (reason: string) =>
        graph.outcomes.set(id, {
          status: 'unsupported',
          reason: [transition.buttonIssue, reason].filter(Boolean).join('. '),
        });
      try {
        if (!policy || diagnostics.length) throw Error(diagnostics.map(d => d.message).join(' '));
        fullValidationGroups(destination, operation, [...policy.enabledValidationGroups]);
        if (policy.roles?.length === 0) throw Error('No common role can perform operation ' + operation);
        if (policy.allowedTargetSteps && !policy.allowedTargetSteps.includes(targetStep))
          throw Error('Operation ' + operation + ' excludes target step ' + targetStep);
      } catch (error) {
        diagnose(String(error));
        continue;
      }
      destination.validationOperations = candidate.validationOperations;
      if (recordTypeOperations === undefined) {
        const reason = 'Operation ' + operation + ': record-type policy unknown; verify manually';
        graph.warnings.set(warning, reason);
        diagnose(reason);
      } else {
        graph.warnings.delete(warning);
        if (transition.buttonIssue) diagnose('');
        else graph.outcomes.delete(id);
      }
    }
}
