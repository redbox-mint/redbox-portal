import {
  FormValidationGroups,
  FormValidatorComponentErrors,
  FormValidatorConfig,
  FormValidatorCreateConfig,
  FormValidatorDefinition,
  FormValidatorErrors,
  FormValidatorFns,
  FormValidatorTargetFieldConfig,
} from './form.model';
import { formValidatorGetDefinitionObject, ValidatorSettingError } from './helpers';
import { isTypeFormValidatorDefinition } from '../config/form-types.model';

/** A rule with membership exclusively in suggestion groups does not block a save. */
export function isAdvisoryOnlyValidator(
  availableGroups: FormValidationGroups,
  validator: Pick<FormValidatorConfig, 'groups'>,
  advisoryGroups: readonly string[],
): boolean {
  if (!advisoryGroups.length) return false;
  const { include = [], exclude = [] } = validator.groups ?? {};
  const memberships = Object.entries(availableGroups).filter(
    ([group, config]) => !exclude.includes(group) && (config?.initialMembership === 'all' || include.includes(group)),
  );
  return (
    memberships.length > 0 &&
    memberships.every(([group, config]) => config?.initialMembership !== 'all' && advisoryGroups.includes(group))
  );
}

export function isActiveRequiredRule(rule: Pick<FormValidatorConfig, 'class' | 'config'>): boolean {
  return (rule.class === 'required' || rule.class === 'requiredTrue') && rule.config?.[rule.class] !== false;
}

/** The index is relative to the configuration passed to the shared validator factory. */
export class ValidatorConstructionError extends Error {
  constructor(
    readonly index: number,
    readonly setting: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : 'Could not construct validator.', { cause });
  }
}

export class ValidatorsSupport {
  /**
   * Create validator definition mapping from the validator definitions.
   * @param definition The form validator definitions.
   */
  public createValidatorDefinitionMapping(
    definition: FormValidatorDefinition[] | null | undefined,
  ): Map<string, FormValidatorDefinition> {
    const defMap = new Map<string, FormValidatorDefinition>();
    for (const definitionItem of definition ?? []) {
      if (!isTypeFormValidatorDefinition(definitionItem)) {
        throw new Error(
          `Validator definition does not have valid 'class', 'message', and 'create' properties: ${JSON.stringify(definitionItem)}`,
        );
      }
      const validatorClass = definitionItem?.class;
      const message = definitionItem?.message;
      if (defMap.has(validatorClass)) {
        const messages = [message, defMap.get(validatorClass)?.message];
        throw new Error(
          `Duplicate validator class '${validatorClass}' - the validator classes must be unique. ` +
            `To help you find the duplicates, these are the messages of the duplicates: '${messages.join(', ')}'.`,
        );
      }
      defMap.set(validatorClass, definitionItem);
    }
    return defMap;
  }

  /**
   * Create form validator instances from the validator definition mapping.
   * @param defMap The validator definition mapping.
   * @param config The form validator config blocks.
   * @param onErrorKey Associates each allocated error key with its validator config.
   */
  public createFormValidatorInstancesFromMapping(
    defMap: Map<string, FormValidatorDefinition>,
    config: (FormValidatorConfig | FormValidatorTargetFieldConfig)[] | null | undefined,
    onErrorKey?: (key: string, validator: FormValidatorConfig) => void,
  ): FormValidatorFns {
    const result: FormValidatorFns = { syncDefs: [], asyncDefs: [] };

    // Count how many times each class is used so we know which ones are duplicated.
    // Duplicated classes need a unique error key so Angular's error merging keeps every
    // instance instead of overwriting earlier ones (the merge key would otherwise collide).
    const classCounts = new Map<string, number>();
    for (const validatorConfigItem of config ?? []) {
      const validatorClass = validatorConfigItem?.class;
      classCounts.set(validatorClass, (classCounts.get(validatorClass) ?? 0) + 1);
    }
    const classOccurrences = new Map<string, number>();

    for (const [index, validatorConfigItem] of (config ?? []).entries()) {
      const validatorClass = validatorConfigItem?.class;
      const def = defMap.get(validatorClass);
      if (!def) {
        throw new ValidatorConstructionError(
          index,
          'class',
          new Error(
            `No validator definition with class '${validatorClass}', ` +
              `the available validators are: '${Array.from(defMap.keys()).sort().join(', ')}'.`,
          ),
        );
      }

      let message: string | undefined;
      try {
        message = validatorConfigItem.message?.trim();
      } catch (error) {
        throw new ValidatorConstructionError(index, 'message', error);
      }
      const createConfig: FormValidatorCreateConfig = {
        ...(validatorConfigItem.config ?? {}),
        class: validatorClass,
        message: message ? validatorConfigItem.message : def.message,
        usesDefaultMessage: !message,
      };

      // Single-use classes keep the class as the error key.
      const occurrence = classOccurrences.get(validatorClass) ?? 0;
      classOccurrences.set(validatorClass, occurrence + 1);
      if ((classCounts.get(validatorClass) ?? 0) > 1) {
        createConfig.errorKey = `${validatorClass}#${occurrence}`;
      }

      onErrorKey?.(createConfig.errorKey ?? validatorClass, validatorConfigItem);

      if ('targetField' in validatorConfigItem && validatorConfigItem.targetField !== undefined) {
        createConfig.targetField = validatorConfigItem.targetField;
      }

      try {
        // An invalid error destination must fail at construction, even when
        // the initial answers happen to pass the check.
        formValidatorGetDefinitionObject(createConfig, 'targetField', {});
        if ('create' in def) {
          result.syncDefs.push(def.create(createConfig));
        } else if ('createAsync' in def) {
          result.asyncDefs.push(def.createAsync(createConfig));
        } else {
          throw new Error("Invalid validator definition: must specify 'create' or 'createAsync' function.");
        }
      } catch (error) {
        const key =
          error instanceof ValidatorSettingError
            ? error.key
            : error instanceof Error && error.message.match(/(?:Must define|for key) '([^']+)'/i)?.[1];
        throw new ValidatorConstructionError(
          index,
          key === 'targetField' && 'targetField' in validatorConfigItem
            ? 'targetField'
            : key
              ? 'config/' + key
              : 'config',
          error,
        );
      }
    }
    return result;
  }

  /**
   * Get the form validator errors for a component's control.
   * @param errors The control's errors.
   */
  public getFormValidatorComponentErrors(errors: FormValidatorErrors | null): FormValidatorComponentErrors[] {
    const result: FormValidatorComponentErrors[] = [];
    for (const [key, value] of Object.entries(errors ?? {})) {
      const item: FormValidatorComponentErrors = {
        // The error key matches the class unless the class was duplicated on a control, in
        // which case the real class is carried on the value so it can be recovered here.
        class: value.class ?? key,
        message: value.message ?? null,
        params: { ...value.params },
      };
      if (value.targetField !== undefined) {
        item.targetField = value.targetField;
      }
      result.push(item);
    }
    return result;
  }

  public checkValidationGroups(availableGroups: FormValidationGroups, enabledGroupNames: string[]) {
    const availableGroupNames = Object.keys(availableGroups);
    const unknownGroups = enabledGroupNames.filter((g) => !availableGroupNames.includes(g));
    if (unknownGroups.length > 0) {
      throw new Error(`Unknown enabled validation groups ${JSON.stringify(unknownGroups)}.`);
    }
  }

  /**
   * Is the component model validator enabled?
   * @param availableGroups All available validation groups in this form.
   * @param enabledGroupNames The currently enabled validation groups.
   * @param validator The validator config for a component's model.
   */
  public isValidatorEnabled(
    availableGroups: FormValidationGroups,
    enabledGroupNames: string[],
    validator: FormValidatorConfig,
  ): boolean {
    if (Object.keys(availableGroups).length === 0) {
      // If there are no validation groups, all validators are enabled.
      return true;
    }
    if (enabledGroupNames.length === 0) {
      // If there are no validation groups enabled, all validators are enabled.
      return true;
    }

    this.checkValidationGroups(availableGroups, enabledGroupNames);

    // Check each validation group to see if the validator is enabled.
    // A validator must pass at least one of the group checks to be enabled.
    const includes = validator?.groups?.include ?? [];
    this.checkValidationGroups(availableGroups, includes);

    const excludes = validator?.groups?.exclude ?? [];
    this.checkValidationGroups(availableGroups, excludes);

    for (const [groupKey, groupConfig] of Object.entries(availableGroups)) {
      const membership = groupConfig?.initialMembership ?? 'none';

      if (!enabledGroupNames?.includes(groupKey)) {
        // Group is not enabled, so move on.
        continue;
      }

      if (excludes.includes(groupKey)) {
        // Validator excludes this group, so move on.
        continue;
      }

      if (membership === 'all' && !excludes.includes(groupKey)) {
        // Validator is enabled.
        // Group is enabled, starts with all validators, and validator does not exclude it.
        return true;
      }

      if (membership === 'none' && includes.includes(groupKey)) {
        // Validator is enabled.
        // Group is enabled, starts with no validators, and validator includes it.
        return true;
      }
    }
    // Validator was not included in any group, so it is disabled.
    return false;
  }

  /**
   * Assign the jsonata evaluator to each 'jsonata-expression' validator.
   * This must be done before filtering the validators on the client, as the compiled templates are referenced by index.
   * @param validators The validator configurations from the model config.
   * @param callback The callback for each validator config with the index.
   */
  public assignJsonataEvaluators(
    validators: FormValidatorConfig[],
    callback: (validator: FormValidatorConfig, index: number) => unknown,
  ): void {
    validators.forEach((validator, index) => {
      if (validator.class === 'jsonata-expression') {
        if (!validator.config) {
          validator.config = {};
        }
        const expr = validator?.config?.['expression']?.toString() ?? '';
        const evaluator = validator.config?.['evaluator'];
        if (validator.config && expr && !evaluator) {
          validator.config['evaluator'] = callback(validator, index);
        }
      }
    });
  }

  /**
   * Get the enabled validators.
   * @param availableGroups All available validation groups in this form.
   * @param enabledGroups The currently enabled validation groups.
   * @param validators All available validators in this form.
   */
  public enabledValidators(
    availableGroups: FormValidationGroups,
    enabledGroups: string[],
    validators: FormValidatorConfig[],
  ): FormValidatorConfig[] {
    return (validators ?? []).filter((validator) => this.isValidatorEnabled(availableGroups, enabledGroups, validator));
  }
}
