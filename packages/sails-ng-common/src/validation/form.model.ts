import lodash from 'lodash';
import { LineagePath, LineagePaths, LineagePathsPartial } from '../config/names/naming-helpers.js';

/**
 * The parameters for a validator error.
 * The parameters are different for each validator.
 *
 * These can be used with the translation message id to create the translated text.
 *
 * For example:
 * {actual: 2, requiredThreshold: 3}
 */
export type FormValidatorErrorParams = {
  [key: string]: unknown;
};

/**
 * The map of validation errors.
 *
 * Typically, has a property that is the validation class, e.g. 'min', and
 * value is a dictionary of message and params that are arbitrary values
 * that can be used to render an error message template.
 *
 * This is similar to FormValidatorComponentErrors, but with the class as the key in a parent object.
 *
 * This is similar to the angular form ValidationErrors type (type ValidationErrors = { [key: string]: any;}).
 */
export type FormValidatorErrors = {
  [key: string]: {
    message: string;
    params: FormValidatorErrorParams;
    /**
     * The validator class.
     *
     * Only set when the error key differs from the class, which happens when the same
     * validator class is used more than once on a control. In that case the key is made
     * unique so Angular's error merging keeps every instance, while this property carries
     * the real class for display.
     */
    class?: string;
  } & FormValidatorTargetField;
};

/**
 * The map of validator config.
 * The config is different for each validator.
 */
export type FormValidatorCreateConfig = {
  class?: string;
  message?: string;
  /**
   * The key to use for this validator's entry in the merged errors object.
   *
   * Defaults to the class. Set to a unique value when the same class is used more than
   * once on a control, so Angular's error merging does not overwrite earlier instances.
   *
   * @internal - This field is managed automatically by the framework. Do not set it
   * manually in form configuration; doing so will produce an error key that does not
   * match the validator class, breaking the display recovery in
   * `getFormValidatorComponentErrors`.
   */
  errorKey?: string;
  [key: string]: unknown;
} & FormValidatorTargetField;

/**
 * The interface that a form control must implement to be validated by a validator function.
 * Some form controls are a collection of controls, these must provide a way to access the controls they contain.
 *
 * This is similar to the angular AbstractControl class, with only the properties needed for validation.
 *
 * @see https://angular.dev/api/forms/AbstractControl
 */
export interface FormValidatorControl {
  /**
   * The value of the control.
   * @see https://angular.dev/api/forms/AbstractControl#value
   */
  value: unknown;
  /** Whether all selected answers are retired choices. */
  readonly isChoiceDisabled?: boolean;
  /**
   * Get the descendant control that matches the path.
   * @see https://angular.dev/api/forms/AbstractControl#get
   * @param path
   */
  get<P extends string | LineagePath>(path: P): FormValidatorControl | null;
}

/**
 * A simple form validator control that can be used on the server-side to mimic client-side controls.
 *
 * Do not use this on the client-side.
 */
export class SimpleServerFormValidatorControl implements FormValidatorControl {
  value: unknown;

  constructor(
    value: unknown,
    readonly isChoiceDisabled = false
  ) {
    this.value = value;
  }

  get<P extends string | LineagePath>(path: P): FormValidatorControl | null {
    const [key, ...rest] = lodash.toPath(path);
    if (key === undefined) return null;
    const value = lodash.get(this.value, [key]);
    if (value === undefined) return null;
    const child =
      value instanceof SimpleServerFormValidatorControl ? value : new SimpleServerFormValidatorControl(value);
    return rest.length ? child.get(rest) : child;
  }
}

/**
 * The validator function.
 *
 * Accepts an AbstractControl and returns either validation errors or no errors (null).
 *
 * This is similar to the angular form ValidatorFn interface.
 */
export interface FormValidatorFn {
  (control: FormValidatorControl): FormValidatorErrors | null;
}

/**
 * The asynchronous validation function.
 *
 * Accepts an AbstractControl and returns a promise that resolves with either validation errors or no errors (null).
 *
 * This is similar to the angular form AsyncValidatorFn interface.
 */
export interface FormAsyncValidatorFn {
  (control: FormValidatorControl): Promise<FormValidatorErrors | null>;
}

export type FormValidatorFns = { syncDefs: FormValidatorFn[]; asyncDefs: FormAsyncValidatorFn[] };

/**
 * The validation function creator.
 *
 * Takes one config argument, which contains config for the specific validator.
 *
 * Returns a form validator function.
 */
export type FormValidatorCreateFn = (config: FormValidatorCreateConfig | null | undefined) => FormValidatorFn;

/**
 * The asynchronous validation function creator.
 *
 * Takes one config argument, which contains config for the specific validator.
 *
 * Returns a form async validator function.
 */
export type FormAsyncValidatorCreateFn = (config: FormValidatorCreateConfig | null | undefined) => FormAsyncValidatorFn;

/**
 * The definition of a validator for a form or a form control, with no create function.
 */
export interface FormBaseValidatorDefinition {
  /**
   * The unique name of the form validator.
   */
  class: string;
  /**
   * The message id to display when the validator fails.
   */
  message: string;
}

/**
 * The definition of a validator for a form or a form control.
 */
export interface FormSyncValidatorDefinition extends FormBaseValidatorDefinition {
  /**
   * The validation function creator.
   */
  create: FormValidatorCreateFn;
}

/**
 * The definition of an async validator for a form or a form control.
 */
export interface FormAsyncValidatorDefinition extends FormBaseValidatorDefinition {
  /**
   * The async validation function creator.
   */
  createAsync: FormAsyncValidatorCreateFn;
}

/**
 * The definition of a validator for a form or a form control.
 */
export type FormValidatorDefinition = FormSyncValidatorDefinition | FormAsyncValidatorDefinition;

/** A comparison against an authoritative stored answer path. */
export type RequiredPredicate = { sourcePath: string[] } & (
  | { operator: 'is'; valueKind: 'string'; value: string }
  | { operator: 'is'; valueKind: 'number'; value: number }
  | { operator: 'is'; valueKind: 'boolean'; value: boolean }
  | { operator: 'includes'; valueKind: 'code-list' | 'tree-list'; value: string }
);

/** All predicates must match. The supported list length is one to three. */
export type RequiredWhen =
  | RequiredPredicate
  | {
      all:
        | [RequiredPredicate]
        | [RequiredPredicate, RequiredPredicate]
        | [RequiredPredicate, RequiredPredicate, RequiredPredicate];
    };

export interface RequiredConditionResult {
  lineagePaths: LineagePaths;
  index: number;
  pass: 'blocking' | 'advisory';
  status: 'applies' | 'skipped' | 'invalid' | 'group-excluded';
}

/**
 * The configuration block for a validator for a form or a form control.
 */
export interface FormValidatorConfig {
  /**
   * The 'class' key used to reference one validator definition.
   * The optional message and config will be applied to the validator definition with this class.
   */
  class: string;
  /** Optional condition for a field-level Required validator. Invalid conditions leave Required active. */
  requiredWhen?: RequiredWhen;
  /**
   * The optional message id to display when the validator fails.
   * This is only needed if the message to show is different to the validator definition.
   */
  message?: string;
  /**
   * The optional validator config.
   * Can be left out if the validator takes no config.
   */
  config?: FormValidatorCreateConfig;
  /**
   * Zero or more validation group names this validator belongs to.
   *
   * Validation groups make it easier to run a subset of validators on a form.
   * The validator will be enabled if any of the groups it is part of are enabled.
   *
   * Note that a validation group with 'initialMembership: "all"' will include all validators (that aren't excluded),
   * even if the validators do not include the group name.
   */
  groups?: FormFieldValidationGroup;
}

/**
 * Allows specifying a field to 'own' any validation failures.
 */
export interface FormValidatorTargetField {
  /**
   * Lineage paths to a target field that will 'own' any validation failures.
   */
  targetField?: LineagePathsPartial;
}

/**
 * Form-level validator config that allows specifying a field to 'own' any validation failures.
 */
export interface FormValidatorTargetFieldConfig extends FormValidatorConfig, FormValidatorTargetField {}

/**
 * One validator error.
 */
export interface FormValidatorComponentErrors extends FormValidatorTargetField {
  /**
   * The message id for the validator.
   */
  message: string;
  /**
   * The class of the validator.
   */
  class: string;
  /**
   * The params for rendering the translated message.
   */
  params: FormValidatorErrorParams;
}

/**
 * Form or form control errors from a validator.
 *
 * Controls can be nested, so validation errors can be nested.
 * The nesting is how the client-side is able to reveal a form field when
 * a link in the validation summary is clicked.
 *
 * If all errors arrays are empty, then the validation summary is treated as 'form is valid'.
 */
export interface FormValidatorSummaryErrors {
  /**
   * The id of the form control.
   *
   * This is used on the client-side for linking to the form control to reveal it.
   * If this is not available, the validation error is rendered with the form field label and with no link.
   */
  id: string | null;
  /**
   * The message id for the form control label.
   *
   * This is passed to the translation service to get the label text.
   * If this is not available, the id is used, otherwise a default label is used.
   */
  message: string | null;
  /**
   * The validation errors for the form control.
   *
   * These are rendered using the translation service - the message id can use the params to calculate the text to show.
   * If there are no errors, then the form field is not shown in the error summary.
   */
  errors: FormValidatorComponentErrors[];
  /**
   * The lineage paths to this form control.
   *
   * This enables revealing the parents, to be able to navigate to the form control.
   */
  lineagePaths: LineagePaths;
}

/**
 * Form validation groups, where the key is the name, and the value is the definition.
 */
export interface FormValidationGroups {
  /**
   * The key is the name of the validation group.
   */
  [key: string]: FormValidationGroup;
}

/**
 * A form validation group,
 * which describes the purpose or usage of the group and the initial membership of the group.
 */
export interface FormValidationGroup {
  /**
   * A short description of the purpose or usage of the validation group.
   */
  description: string;
  /**
   * The approach this validation group uses to specify which validators are included.
   *
   * Default is "none".
   */
  initialMembership?: FormValidationGroupMembership;
}

/**
 * The available form validation group membership approaches.
 *
 * Options:
 * - 'all': Every known / available validator.
 * - 'none': An empty array / no validators.
 */
export const formValidationGroupMembership = ['all', 'none'] as const;
/**
 * The type for the available form validation group membership approaches.
 */
export type FormValidationGroupMembership = (typeof formValidationGroupMembership)[number];

/**
 * Specify the validation groups to include or exclude.
 * All the validation groups used here must also be present in the form top-level validationGroups property.
 * The groups will be added or removed from some list of validation groups.
 */
export interface FormFieldValidationGroup {
  /**
   * A list of the validation groups to include / add / enable.
   *
   * Default is empty array.
   * Use when a validator should be included in a group with initial membership of none.
   */
  include?: string[];
  /**
   * A list of the validation groups to exclude / remove / disable.
   *
   * Default is empty array.
   * Use when a validator should be excluded from a group with initial membership of all.
   */
  exclude?: string[];
}
