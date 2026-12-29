import jsonata from 'jsonata';
import { inspectFixedLookupChoices } from './FormConfigLookupChoices';
import { lookupTemplateShapeIssue } from './FormConfigHandlebars';
import { isDeepStrictEqual } from 'node:util';
import { lintRequiredRules, type RuleChoiceCheck } from './FormConfigRequired';
import { analyseFormRules, type FormRuleIndex } from './FormConfigRules';
import {
  formConfigComponents,
  validatorCatalog,
  vocabularyChoiceComponents,
  type ValidatorParameter,
} from './FormConfigCatalog';
import { formEditorOverrideKey } from '../persistence/reference/ReferenceRepositories';
import {
  ExpressionsConditionKind,
  type FormAnswerRepair,
  type RequiredWhen,
  validFormFieldName,
  FieldComponentDefinitionMap,
  FieldLayoutDefinitionMap,
  FieldModelDefinitionMap,
  FormExpressionsTargetValidationGroups,
  VALIDATION_OPERATION_NAME_PATTERN,
  RECORD_VALIDATION_REFERENCE_PATTERN,
  SaveButtonComponentName,
  formModesConfig,
  formValidatorsSharedDefinitions,
  formVisibilityAccess,
  formArrangementPath,
  inspectFormValidator,
  formValidatorHeading,
  resolveValidatorField,
  fieldInspectionIssues,
  validatorFieldPaths,
  validatorSharedFields,
  validatorAnswerMatches,
  validatorInspectionIssues,
  validatorTargetMatches,
  validatorTargetPaths,
  inspectLookup,
  invalidFileLimits,
  inheritPdfVersionAccess,
  pdfVersionAccess,
  pdfVersionPath,
  pdfVersionSourceGap,
  pdfVersionSourceKind,
  type PdfVersionAccess,
  isEditViewPair,
  lookupSource,
  typeaheadMinChars,
  typeaheadObjectFields,
  vocabularyLookupIssue,
  formModeTransformDefaults,
  formValidatorGetDefinitionNumber,
  type LookupProviders,
  type SharedField,
  formVisibilityBinding,
  formVisibilityConflict,
  formVisibilityRules,
  widensFormVisibility,
  oppositeVisibilityVersions,
  splitFormVisibility,
  validatorApplicability,
  validatorEditableDefinition,
  comparableValidatorChildren,
  differentValuesSelectionHelp,
  listLengthLabel,
  validatorBrowserStateWarning,
  checkboxTreeStoredCode,
  hasAvailableOption,
  hasAvailableTreeOption,
  isActiveRequiredRule,
  formValidatorLengthOrSize,
  isAdvisoryOnlyValidator,
  requiredChoiceWithoutChoices,
  SuggestedValidationSummaryComponentName,
} from '@researchdatabox/sails-ng-common';

export interface FormConfigFinding {
  severity: 'error' | 'warning';
  code: string;
  pointer: string;
  message: string;
  mode?: 'edit' | 'view';
  fix?: 'enable-form-ready' | 'make-read-only' | 'make-required-conditional' | 'label-string-choices';
  help?: 'shared-reference-modes';
  requiredCondition?: RequiredWhen;
  brokenVisibility?: { field: string; editOnly?: boolean };
  related?: string;
  owner?: string;
  location?: string;
  checkLabel?: string;
  repair?: FormAnswerRepair;
  counterpart?: { pointer: string; mode: string; distinguish: boolean };
}

export function formObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function formPointerKey(key: string): string {
  return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Options can be supplied by the record form after construction. */
export function hasExpressionChoices(node: Record<string, unknown>): boolean {
  return (
    Array.isArray(node.expressions) &&
    node.expressions.some(
      (expression) =>
        formObject(expression) && formObject(expression.config) && expression.config.target === 'component.options',
    )
  );
}

/** A valid field definition can still be previewed with an impossible choice configuration. */
export function preventsFormConfigPreview(finding: FormConfigFinding, mode?: 'edit' | 'view'): boolean {
  if (
    mode &&
    ((finding.mode && finding.mode !== mode) ||
      (finding.code === 'invalid-mode-transform' &&
        /\/formModeClasses\/(edit|view)(\/|$)/.test(finding.pointer) &&
        !finding.pointer.includes('/formModeClasses/' + mode)))
  )
    return false;
  return finding.severity === 'error' && finding.code !== requiredChoiceWithoutChoices;
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim().length > 0);
}

function validatorMembershipLists(rule: Record<string, unknown>) {
  const { include, exclude } = formObject(rule.groups) ? rule.groups : {};
  return { include: stringList(include) ? include : [], exclude: stringList(exclude) ? exclude : [] };
}

type ComponentSlot = 'root' | 'componentDefinitions' | 'tabs' | 'panels' | 'elementTemplate';
const childListSlots = ['componentDefinitions', 'tabs', 'panels'] as const;
const slotNames: Record<ComponentSlot, string> = {
  root: 'the form root',
  componentDefinitions: 'a group of fields',
  tabs: 'the tabs slot',
  panels: 'the accordion panels slot',
  elementTemplate: 'a repeatable item template',
};

/** Walk the same containment edges used by authoritative validation. */
export function walkFormConfig(
  form: Record<string, unknown>,
  visit: (value: Record<string, unknown>, pointer: string, slot?: ComponentSlot) => void,
  malformed?: (pointer: string, expected: string) => void,
): void {
  function list(value: unknown, at: string, slot: ComponentSlot): void {
    if (!Array.isArray(value)) return malformed?.(at, 'Expected a list of component definitions.');
    value.forEach((node, index) => definition(node, `${at}/${index}`, slot));
  }
  function definition(value: unknown, at: string, slot: ComponentSlot): void {
    if (!formObject(value)) return malformed?.(at, 'Expected a component definition object.');
    visit(value, at, slot);
    const config = formObject(value.component) ? value.component.config : undefined;
    if (!formObject(config)) return;
    for (const key of childListSlots) {
      if (config[key] !== undefined) list(config[key], `${at}/component/config/${key}`, key);
    }
    if (config.elementTemplate !== undefined)
      definition(config.elementTemplate, `${at}/component/config/elementTemplate`, 'elementTemplate');
  }
  visit(form, '');
  list(form.componentDefinitions, '/componentDefinitions', 'root');
}

function invalidValidatorParameter(value: unknown, schema: ValidatorParameter): string | undefined {
  if (value === undefined) return schema.required ? 'Enter a value.' : undefined;
  switch (schema.type) {
    case 'number':
    case 'integer':
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (schema.type === 'integer' && !Number.isInteger(value))
      )
        return schema.type === 'integer' ? 'Enter a whole number.' : 'Enter a number.';
      if (schema.minimum !== undefined && value < schema.minimum) return `Enter a value of at least ${schema.minimum}.`;
      return;
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'Choose yes or no.';
    case 'string[]':
      return stringList(value) && (!schema.required || value.length) ? undefined : 'Enter a list of text values.';
    case 'validator[]':
      return Array.isArray(value) && value.length ? undefined : 'Add at least one nested validator.';
    case 'pattern':
      if (typeof value !== 'string' || (schema.required && !value)) return 'Enter a regular expression.';
      try {
        new RegExp(value);
      } catch {
        return 'Enter a valid regular expression.';
      }
      return;
    case 'date': {
      const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
      return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
        ? undefined
        : 'Enter a valid date.';
    }
    case 'string':
      return typeof value === 'string' && (!schema.required || value.trim()) ? undefined : 'Enter text.';
  }
}

export const formTranslationKey = /^@[\w.:-]+$/;

export function lintFormConfig(
  value: unknown,
  name: string,
  stagesByType: ReadonlyMap<string, ReadonlySet<string>>,
  context: {
    previousConfigurations?: readonly unknown[];
    roles?: ReadonlySet<string>;
    lookupProviders?: LookupProviders;
    reusableNames?: ReadonlySet<string>;
    sharedFields?: Readonly<Record<string, { applied: SharedField[] }>>;
    validators?: typeof formValidatorsSharedDefinitions;
    translationExists?(token: string): boolean;
    translate?(token: string): string | undefined;
    stageLabel?(key: string): string;
    vocabularyAvailability?: ReadonlyMap<string, boolean | undefined>;
    vocabularySearch?: ReadonlyMap<string, { maxLabelLength: number | null } | undefined>;
    rules?: (index: FormRuleIndex) => void;
    expandedRuleSources?: Array<[string, FormRuleIndex['sources'][string]]>;
    checkVocabulary?: (check: RuleChoiceCheck) => void;
  } = {},
): FormConfigFinding[] {
  const findings: FormConfigFinding[] = [];
  const issue = (
    pointer: string,
    message: string,
    code = 'invalid-config',
    severity: FormConfigFinding['severity'] = 'error',
  ) => findings.push({ severity, code, pointer, message });
  if (!formObject(value)) {
    issue('', 'Expected a form configuration object.');
    return findings;
  }
  if (Object.hasOwn(value, formEditorOverrideKey))
    issue('/' + formEditorOverrideKey, 'This key is reserved for persistence.');
  if (value.name !== name) issue('/name', 'The name must match the selected form.');
  if (value.type !== undefined && typeof value.type !== 'string') issue('/type', 'Expected a record type name.');
  if (typeof value.type === 'string' && value.type && stagesByType.size && !stagesByType.has(value.type))
    issue('/type', 'The declared record type does not use this form.');
  const operations = formObject(value.validationOperations) ? value.validationOperations : {};
  const checkTarget = (step: string, at: string) => {
    const missing = [...stagesByType].filter(([, stages]) => !stages.has(step));
    if (RECORD_VALIDATION_REFERENCE_PATTERN.test(step) && !missing.length) return;
    const relevant = missing.length ? missing : [...stagesByType];
    const valid = relevant.map(([type, stages]) => `${type} (${[...stages].sort().join(', ') || 'none'})`);
    issue(
      at,
      `Target stage “${step}” is unavailable. Valid stages: ${valid.join('; ') || 'none configured'}.`,
      'missing-target-step',
    );
  };
  const checkRoles = (list: unknown, at: string) => {
    if (!stringList(list)) return void issue(at, 'Expected a list of role names.');
    list.forEach((role, index) => {
      if (context.roles && !context.roles.has(role))
        issue(`${at}/${index}`, `Role “${role}” is not registered for this brand.`, 'unknown-role');
    });
  };
  const groups = formObject(value.validationGroups) ? value.validationGroups : {};
  const groupExists = (group: string) => group === 'all' || group === 'none' || Object.hasOwn(groups, group);
  const checkGroups = (input: unknown, at: string) => {
    if (!stringList(input)) return void issue(at, 'Expected a list of validation group names.');
    for (const group of input)
      if (!groupExists(group)) issue(at, `Declare the validation group “${group}” first.`, 'unknown-group');
  };
  if (value.validationGroups !== undefined && !formObject(value.validationGroups))
    issue('/validationGroups', 'Expected an object keyed by group name.');
  for (const [group, config] of Object.entries(groups)) {
    const at = `/validationGroups/${formPointerKey(group)}`;
    if (!formObject(config)) {
      issue(at, 'Expected a validation group object.');
      continue;
    }
    if (typeof config.description !== 'string')
      issue(
        at + '/description',
        'Add a description for this validation group.',
        'missing-validation-group-description',
        'warning',
      );
    if (
      config.initialMembership !== undefined &&
      config.initialMembership !== 'all' &&
      config.initialMembership !== 'none'
    )
      issue(at + '/initialMembership', 'Select an initial membership of all or none.');
  }
  if (value.enabledValidationGroups !== undefined)
    checkGroups(value.enabledValidationGroups, '/enabledValidationGroups');

  const advisory = new Set<string>();
  const unavailableChoices: Array<{
    pointer: string;
    node: Record<string, unknown>;
    booleanMode: boolean;
    message?: string;
  }> = [];
  const browserStateChecks: Array<{ pointer: string; message: string; rule: Record<string, unknown> }> = [];
  const checkTranslation = (text: unknown, at: string) => {
    if (typeof text === 'string' && formTranslationKey.test(text) && context.translationExists?.(text) === false)
      issue(at, `Translation key “${text}” is unavailable in this language.`, 'unknown-translation', 'warning');
  };
  const validatorTypes = validatorCatalog(context.validators ?? formValidatorsSharedDefinitions);
  const validatorTargets = new Map<string, unknown>();
  const editableInput = (node: { component?: unknown }) =>
    formObject(node.component) &&
    typeof node.component.class === 'string' &&
    formConfigComponents.get(node.component.class)?.editableInput === true;
  const checkValidatorDetails = (
    validators: unknown,
    at: string,
    node?: Record<string, unknown>,
    synchronousOnly = false,
    browserStateWarning?: string,
  ): void => {
    if (!Array.isArray(validators)) return;
    validators.forEach((validator, index) => {
      if (!formObject(validator)) return;
      const path = `${at}/${index}`;
      checkTranslation(validator.message, path + '/message');
      for (const problem of validatorInspectionIssues(validator, groupExists)) {
        // Group and parameter errors already have dedicated lint and recovery.
        if (['groups', 'config'].includes(String(problem.path[0]))) continue;
        if (
          !node &&
          problem.path[0] === 'targetField' &&
          (!formObject(validator.targetField) || Object.keys(validator.targetField).length > 0)
        ) {
          issue(path + '/targetField', 'has an error location that isn’t a field.', 'invalid-validator-setting');
          continue;
        }
        issue(
          path + '/' + problem.path.map((part) => formPointerKey(String(part))).join('/'),
          problem.message,
          'invalid-validator-setting',
          'warning',
        );
      }
      if (validator.targetField !== undefined) validatorTargets.set(path, validator.targetField);
      if (Object.hasOwn(validator, 'requiredWhen') && (!node || synchronousOnly || validator.class !== 'required'))
        issue(path, 'Use a condition on a separate field-level Required validator.', 'invalid-required-condition');
      const type = validatorTypes.find((item) => item.class === validator.class);
      const applicability = node && type && validatorApplicability(type.class, node, editableInput);
      if (applicability) issue(path, applicability, 'incompatible-validator', 'warning');
      const ruleTurnedOff =
        ['required', 'requiredTrue'].includes(String(validator.class)) &&
        formObject(validator.config) &&
        validator.config[String(validator.class)] === false;
      if (browserStateWarning && !ruleTurnedOff)
        browserStateChecks.push({ pointer: path, message: browserStateWarning, rule: validator });
      const message = typeof validator.message === 'string' ? validator.message.trim() : '';
      const owner =
        type && message && message !== type.defaultMessageKey
          ? validatorTypes.find((item) => item.defaultMessageKey === message)
          : undefined;
      if (owner && type)
        issue(
          path + '/message',
          `This is the default message for “${owner.label}”. Clear it to use the default for “${type.label}”.`,
          'mismatched-validator-message',
          'warning',
        );
      if (synchronousOnly && !type?.synchronous)
        issue(
          path,
          type ? `Use “${type.label}” as a separate rule.` : 'Choose a registered synchronous validator.',
          'invalid-nested-validator',
        );

      if (formObject(validator.groups) && Array.isArray(validator.groups.include)) {
        validator.groups.include.forEach((group, index) => {
          if (group === 'none')
            issue(
              `${path}/groups/include/${index}`,
              'Remove “none” from this validator’s included groups. The reserved “none” group is for running without blocking validators.',
              'validator-none-membership',
            );
        });
      }
      const parameters = type?.params ?? {};
      const config = formObject(validator.config) ? validator.config : {};
      const configPath = path + '/config';
      if (validator.config !== undefined && !formObject(validator.config)) {
        issue(configPath, 'Expected validator settings.', 'invalid-validator-parameter');
        return;
      }
      for (const [name, schema] of Object.entries(parameters)) {
        let problem = invalidValidatorParameter(config[name], schema);
        if (problem && name === 'minLength' && validator.class === 'minLength' && typeof config[name] === 'string') {
          try {
            formValidatorGetDefinitionNumber(config, name);
            problem = undefined;
          } catch {
            /* The record form rejects this value too. */
          }
        }
        if (node && validator.class === 'different-values' && name === 'controlNames') {
          const paths = comparableValidatorChildren(node, editableInput);
          const selected = config[name];
          problem =
            !paths || !stringList(selected) || new Set(selected).size < 2
              ? differentValuesSelectionHelp
              : new Set(selected).size !== selected.length
                ? 'Choose each child field only once.'
                : selected.some((child) => !paths.has(child))
                  ? 'Choose child fields from this group.'
                  : undefined;
        }
        if (
          !problem &&
          validator.class === 'jsonata-expression' &&
          name === 'expression' &&
          typeof config[name] === 'string'
        ) {
          try {
            jsonata(config[name]);
          } catch {
            problem = 'Enter a valid JSONata expression.';
          }
        }
        const parameterPath = configPath + '/' + formPointerKey(name);
        const label = (name === validator.class ? listLengthLabel(name, node) : undefined) ?? schema.label;
        if (problem)
          issue(
            parameterPath,
            `Validator setting “${
              !node && validator.class === 'different-values' && name === 'controlNames' ? 'Fields to compare' : label
            }”. ${problem}`,
            'invalid-validator-parameter',
          );
        else if (schema.type === 'validator[]') {
          (config[name] as unknown[]).forEach((nested, index) => {
            if (!formObject(nested) || typeof nested.class !== 'string' || !nested.class.trim())
              issue(`${parameterPath}/${index}`, 'Choose a validator type.', 'invalid-validator-parameter');
          });
          checkValidatorDetails(config[name], parameterPath, node, true);
        }
      }
    });
  };
  const checkValidators = (
    validators: unknown,
    at: string,
    node?: Record<string, unknown>,
    browserStateWarning?: string,
  ) => {
    checkValidatorDetails(validators, at, node, false, browserStateWarning);
    if (validators === undefined) return;
    if (!Array.isArray(validators)) return void issue(at, 'Expected a list of validators.');
    validators.forEach((validator, index) => {
      const path = `${at}/${index}`;
      if (!formObject(validator) || typeof validator.class !== 'string' || !validator.class.trim())
        return void issue(path, 'Specify a validator class.');
      if (validator.groups === undefined) return;
      if (!formObject(validator.groups)) return void issue(path + '/groups', 'Expected include and exclude lists.');
      for (const key of ['include', 'exclude'])
        if (validator.groups[key] !== undefined) checkGroups(validator.groups[key], path + '/groups/' + key);
    });
  };
  checkValidators(value.validators, '/validators');
  const siblingModes = new Map<string, Array<{ modes: string[]; roleLimited: boolean }>>();
  const answerPaths = new Map<string, (string | null)[]>();
  const editableAnswers: { path: readonly (string | null)[]; label: string }[] = [];
  const validatorFields: ReturnType<typeof validatorFieldPaths>[] = [];
  const possibleAnswerPaths: (readonly (string | null)[])[] = [];
  let unresolvedSharedFields = false;
  const lookupWarnings = new Map<string, { source: string; finding: FormConfigFinding }>();
  const siblingVersions = new Map<
    string,
    Array<{ mode: string; key?: string; at: string; node: Record<string, unknown> }>
  >();
  const effectiveModes = new Map<string, readonly string[]>();
  const controlAccess = new Map<string, PdfVersionAccess | null>();
  const versionAnswers = new Map<string, PdfVersionAccess[]>();
  const pdfSources: Array<{ at: string; source: string; label: string; access: PdfVersionAccess }> = [];
  const versionAnswer = (segments: readonly (string | null)[], access: PdfVersionAccess) => {
    const path = pdfVersionPath(segments);
    if (!path) return;
    const existing = versionAnswers.get(path);
    if (existing) existing.push(access);
    else versionAnswers.set(path, [access]);
  };
  const lineages = new Map<string, Record<string, unknown>[]>();
  const pairedDefinitions = new Map<string, Array<{ mode: string; node: Record<string, unknown>; at: string }>>();
  const lookupAnswers: Array<{
    at: string;
    path: (string | null)[];
    list: boolean;
    fields?: Record<string, string>;
    sourceType: string;
  }> = [];
  const lookupDisplays: Array<{ at: string; path: (string | null)[]; template: string; group: boolean }> = [];
  const displayText = (label: unknown, fallback: string) =>
    typeof label === 'string' && label
      ? formTranslationKey.test(label)
        ? (context.translate?.(label) ?? fallback)
        : label
      : fallback;
  const operationLabel = (key: string, policy: Record<string, unknown>) => {
    const label = displayText(policy.label, key);
    return label === key ? key : `${label} (${key})`;
  };
  const stageLabel = (key: string) => context.stageLabel?.(key) ?? key;
  const checkLabels = (node: Record<string, unknown>, at: string) => {
    if (!context.translationExists) return;
    const component = formObject(node.component) ? node.component : {};
    const config = formObject(component.config) ? component.config : {};
    const layout = formObject(node.layout) && formObject(node.layout.config) ? node.layout.config : {};
    const labels = [
      [layout.label, '/layout/config/label'],
      [config.label, '/component/config/label'],
      [layout.buttonLabel, '/layout/config/buttonLabel'],
    ] as const;
    const seen = new Set<unknown>();
    for (const [label, path] of labels) {
      if (!seen.has(label)) checkTranslation(label, at + path);
      seen.add(label);
    }
    for (const key of [
      'tooltip',
      'placeholder',
      'labelSaving',
      'prevLabel',
      'nextLabel',
      'header',
      'noResultsMessageKey',
      'confirmationTitle',
      'confirmationMessage',
      'cancelButtonMessage',
      'confirmButtonMessage',
      'warningMessageCreate',
      'warningMessageUpdate',
      'unknownMessageCreate',
      'unknownMessageUpdate',
    ])
      checkTranslation(config[key], at + '/component/config/' + key);
    for (const key of ['tooltip', 'helpText', 'labelRequiredStr'])
      checkTranslation(layout[key], at + '/layout/config/' + key);
    for (const key of ['options', 'staticOptions', 'securityClassificationOptions'] as const) {
      const options = config[key];
      if (Array.isArray(options))
        options.forEach((option, index) => {
          if (formObject(option)) checkTranslation(option.label, `${at}/component/config/${key}/${index}/label`);
        });
    }
    if (config.contentIsTranslationCode === true && !config.template && typeof config.content === 'string') {
      const token = config.content.startsWith('@') ? config.content : '@' + config.content;
      if (!context.translationExists(token))
        issue(
          at + '/component/config/content',
          `Translation key “${token}” is unavailable in this language.`,
          'unknown-translation',
          'warning',
        );
    }
  };
  const checkFixedOptions = (options: unknown, pointer: string, tree: boolean) => {
    const values = new Map<string | number | boolean, string[]>();
    const walkOptions = (list: unknown, at: string, ancestors: number[] = []) => {
      if (!Array.isArray(list)) return;
      list.forEach((option, index) => {
        if (!formObject(option)) return;
        const path = `${at}/${index}`;
        const position = [...ancestors, index + 1];
        const label = `Option ${position.join('.')}`;
        if (typeof option.label !== 'string' || !option.label.trim())
          issue(path + '/label', `${label} needs a label.`, 'empty-option-label');
        if (tree) checkTranslation(option.label, path + '/label');
        const value = option.value;
        // Migrated dropdowns include their empty selection as an option.
        if (!tree && value === '') return;
        const storedValue = tree
          ? checkboxTreeStoredCode(option)
          : typeof value === 'string'
            ? value.trim()
            : typeof value === 'number' || typeof value === 'boolean'
              ? value
              : undefined;
        if (storedValue === undefined || storedValue === '') {
          issue(path + '/value', `${label} needs a stored value.`, 'empty-option-value', tree ? 'error' : 'warning');
        } else {
          const paths = values.get(storedValue) ?? [];
          paths.push(path + '/value');
          values.set(storedValue, paths);
        }
        if (tree) walkOptions(option.children, path + '/children', position);
      });
    };
    walkOptions(options, pointer);
    for (const [value, paths] of values) {
      if (paths.length < 2) continue;
      for (const path of paths) {
        const position = path
          .slice(pointer.length)
          .split('/')
          .filter((part) => /^\d+$/.test(part))
          .map((index) => Number(index) + 1)
          .join('.');
        issue(
          path,
          `Option ${position} uses the same stored value “${value}” as another option.`,
          'duplicate-option-value',
        );
      }
    }
  };
  const fieldCaption = (node: Record<string, unknown>) => {
    const layout = formObject(node.layout) && formObject(node.layout.config) ? node.layout.config : {};
    const component = formObject(node.component) && formObject(node.component.config) ? node.component.config : {};
    return layout.label || component.label;
  };
  const ruleLabel = (node: Record<string, unknown>) => displayText(fieldCaption(node), String(node.name ?? 'Form'));
  const friendlyField = (node: Record<string, unknown>) => {
    const component = formObject(node.component) ? node.component : {};
    const type = typeof component.class === 'string' ? formConfigComponents.get(component.class) : undefined;
    const caption = fieldCaption(node);
    if (component.class === 'PDFListComponent' && (!caption || caption === 'pdf')) return 'PDF history';
    return displayText(caption, type?.displayName ?? 'Field');
  };
  const friendlyPath = (ancestors: Record<string, unknown>[], node: Record<string, unknown>) =>
    [...ancestors.map((part) => displayText(fieldCaption(part), '')).filter(Boolean), friendlyField(node)].join(' / ');
  const ruleNodes = new Map<string, Record<string, unknown>>();
  walkFormConfig(
    value,
    (node, at, slot) => {
      ruleNodes.set(at, node);
      if (slot) {
        checkLabels(node, at);
        const itemTemplate = slot === 'elementTemplate';
        const name = node.name;
        const constraints = node.constraints;
        const ownModes = formObject(constraints) && stringList(constraints.allowModes) ? constraints.allowModes : [];
        const deniedModes = formObject(constraints) && stringList(constraints.denyModes) ? constraints.denyModes : [];
        const parent = at.replace(
          /\/component\/config\/(?:componentDefinitions\/\d+|tabs\/\d+|panels\/\d+|elementTemplate)$/,
          '',
        );
        const modes = (effectiveModes.get(parent) ?? formModesConfig).filter(
          (mode) => (!ownModes.length || ownModes.includes(mode)) && !deniedModes.includes(mode),
        );
        effectiveModes.set(at, modes);
        const ancestors = lineages.get(parent) ?? [];
        lineages.set(at, [...ancestors, node]);
        const specialisedComponent = formObject(node.component) ? node.component : {};
        const config = formObject(specialisedComponent.config) ? specialisedComponent.config : {};
        const overrides = formObject(node.overrides) ? node.overrides : {};
        const answerName =
          typeof overrides.replaceName === 'string' ? overrides.replaceName : typeof name === 'string' ? name : null;
        const parentAnswerPath = answerPaths.get(parent) ?? [];
        const path = formArrangementPath(
          parentAnswerPath,
          {
            name: answerName,
            component: { class: String(specialisedComponent.class ?? '') },
            model: node.model,
          },
          itemTemplate,
        );
        answerPaths.set(at, path);
        const parentAccess = controlAccess.get(parent);
        const sharedReference = specialisedComponent.class === 'ReusableComponent';
        // The record form expands references into their parent. Authored children are overrides, not projected fields.
        const access = parentAccess === null || sharedReference ? null : pdfVersionAccess(node, parentAccess);
        controlAccess.set(at, access);
        const transforms = formObject(overrides.formModeClasses) ? overrides.formModeClasses : {};
        const view = formObject(transforms.view) ? transforms.view : {};
        // Standalone lookups supply display text, while group and repeatable overrides receive stored answers.
        const group = specialisedComponent.class === 'GroupComponent';
        if (
          modes.includes('view') &&
          (group || specialisedComponent.class === 'RepeatableComponent') &&
          typeof view.template === 'string' &&
          (view.component === 'ContentComponent' ||
            (!view.component &&
              formModeTransformDefaults(String(specialisedComponent.class), 'view', view.template, ownModes)
                ?.component === 'ContentComponent'))
        ) {
          lookupDisplays.push({
            at: at + '/overrides/formModeClasses/view/template',
            path,
            template: view.template,
            group,
          });
        }
        const shared = context.sharedFields?.[at];
        if (modes.length && sharedReference && !shared) unresolvedSharedFields = true;
        const expanded = [...validatorSharedFields(path, shared?.applied ?? [])];
        if (access && answerName && !itemTemplate && pdfVersionSourceKind(node))
          versionAnswer([...parentAnswerPath, answerName], access);
        if (sharedReference && parentAccess !== null) {
          for (const field of expanded) {
            if (field.pdfVersionSource)
              versionAnswer(field.dataModel, inheritPdfVersionAccess(field.pdfVersionSource.access, parentAccess));
          }
        }
        if (access && specialisedComponent.class === 'PDFListComponent') {
          const source = typeof config.versionColumnValueField === 'string' ? config.versionColumnValueField : '';
          if (source || config.showVersionColumn === true)
            pdfSources.push({ at, source, label: friendlyField(node), access });
        }
        possibleAnswerPaths.push(path, ...expanded.map((field) => field.dataModel));
        if (modes.includes('edit')) {
          const names = [...ancestors, node].map((part) => {
            const replacement = formObject(part.overrides) ? part.overrides.replaceName : undefined;
            return typeof replacement === 'string' ? replacement : typeof part.name === 'string' ? part.name : null;
          });
          validatorFields.push(validatorFieldPaths(at.slice(1).split('/'), path, names));
          if (node.model) editableAnswers.push({ path, label: friendlyField(node) });
          for (const { dataModel, labels } of expanded) {
            validatorFields.push({ dataModel });
            editableAnswers.push({
              path: dataModel,
              label: labels.map((label) => displayText(label, label)).join(' / ') || friendlyField(node),
            });
          }
        }
        if (specialisedComponent.class === 'TypeaheadInputComponent') {
          const { type, label, key, id } = lookupSource(config);
          const editable = modes.includes('edit') && validatorEditableDefinition(node);
          const model = formObject(node.model) && formObject(node.model.config) ? node.model.config : {};
          const defaultAnswer = model.value ?? model.defaultValue;
          const hasDefaultAnswer =
            config.valueMode !== 'optionObject' && typeof defaultAnswer === 'string' && !!defaultAnswer.trim();
          const entry = inspectLookup(config, context.lookupProviders).selection;
          if (modes.includes('edit'))
            lookupAnswers.push({
              at,
              path: itemTemplate ? parentAnswerPath : path,
              list: itemTemplate || config.multiSelect === true,
              fields:
                config.valueMode === 'optionObject' ? typeaheadObjectFields(config.optionObjectFields) : undefined,
              sourceType: type ?? 'static',
            });
          if (type === 'vocabulary' && editable && !hasDefaultAnswer && entry === 'Choose a suggestion') {
            const message = vocabularyLookupIssue(
              context.vocabularySearch?.get(at),
              typeaheadMinChars(config.minChars),
            );
            if (message) {
              const pointer = at + '/component/config/' + (Object.hasOwn(config, 'minChars') ? 'minChars' : 'vocabRef');
              unavailableChoices.push({ node, booleanMode: false, pointer, message });
              issue(pointer, message, 'lookup-suggestions-unreachable', 'warning');
            }
          }
          if (type === 'static' && !hasExpressionChoices(node)) {
            const pointer = at + '/component/config/staticOptions';
            const options = config.staticOptions;
            const choices = inspectFixedLookupChoices(config);
            const mapping = choices.invalidMappings[0];
            const keys = formObject(config.optionObjectFields) ? Object.keys(config.optionObjectFields) : [];
            const mappingPointer = (field: string) =>
              at +
              '/component/config/optionObjectFields/' +
              formPointerKey(keys.findLast((key) => key.trim() === field) ?? field);
            if (
              !choices.canType &&
              !choices.available &&
              !hasDefaultAnswer &&
              modes.includes('edit') &&
              validatorEditableDefinition(node)
            ) {
              const search = choices.blockedBySearch;
              const answer =
                choices.emptyValues.length === 1 &&
                Array.isArray(options) &&
                options.length === 1 &&
                formObject(options[choices.emptyValues[0]]) &&
                Object.hasOwn(options[choices.emptyValues[0]], 'value');
              unavailableChoices.push({
                node,
                booleanMode: false,
                pointer:
                  search && Object.hasOwn(config, search)
                    ? at + '/component/config/' + search
                    : mapping
                      ? mappingPointer(mapping)
                      : answer
                        ? pointer + '/' + choices.emptyValues[0] + '/value'
                        : pointer,
                message:
                  search === 'minChars'
                    ? 'The minimum search length is longer than every usable choice. Shorten it so people can find an answer.'
                    : search === 'maxResults'
                      ? 'The suggestion limit hides every usable choice. Increase the number of suggestions or make the choices easier to distinguish.'
                      : mapping
                        ? 'Required needs a result field from a fixed choice. Use the label, value, source type, or a field from the choice’s result data.'
                        : 'Required needs at least one available choice. Add a fixed choice with a label and stored value, or turn off Required.',
              });
            }
            if (!choices.canType && !choices.available && editable && !hasDefaultAnswer)
              issue(
                pointer,
                'People cannot find a usable suggestion. Add a choice they can find or allow free text.',
                'lookup-suggestions-unreachable',
                'warning',
              );
            if (options !== undefined && (!Array.isArray(options) || !options.length)) {
              issue(
                pointer,
                `In “${friendlyField(node)}”, enter a list of fixed choices. People will see a lookup error instead of suggestions.`,
                'invalid-lookup-options',
                'warning',
              );
            }
            if (Array.isArray(options))
              options.forEach((option, index) => {
                if (!formObject(option)) {
                  issue(
                    pointer + '/' + index,
                    'Enter a fixed choice with a label and stored value. People won’t get a usable suggestion for this entry.',
                    'invalid-lookup-option',
                    'warning',
                  );
                } else if (choices.emptyValues.includes(index)) {
                  issue(
                    pointer + '/' + index + '/value',
                    'Give this suggestion a stored value. Choosing it leaves the answer empty.',
                    'empty-option-value',
                    'warning',
                  );
                }
              });
            for (const field of choices.invalidMappings)
              issue(
                mappingPointer(field),
                `No fixed choice supplies a value for “${field}”. Map it to the label, value, source type, or a field from the choice’s result data.`,
                'invalid-lookup-mapping',
                'warning',
              );
          }
          const providers = type && type !== 'static' ? context.lookupProviders?.[type] : undefined;
          const provider = providers && id && Object.hasOwn(providers, id) ? providers[id] : undefined;
          if (key && (!id || (providers && (!provider || provider.available === false)))) {
            const field = '“' + friendlyPath(ancestors, node) + '”';
            const source = provider ? label + ' “' + provider.name + '”' : 'The selected ' + label.toLowerCase();
            const impact =
              entry === 'Suggestions or free text'
                ? 'Suggestions will be unavailable. People can still type an answer.'
                : 'People cannot choose an answer from this source.';
            const viewDisplay =
              modes.length === 1 &&
              modes[0] === 'view' &&
              [...ancestors, node].some((part) => {
                const component = formObject(part.component) ? part.component : {};
                const overrides = formObject(part.overrides) ? part.overrides : {};
                const versions = formObject(overrides.formModeClasses) ? overrides.formModeClasses : {};
                const view = formObject(versions.view) ? versions.view : {};
                const constraints = formObject(part.constraints) ? part.constraints : {};
                const allowed = stringList(constraints.allowModes) ? constraints.allowModes : undefined;
                return (
                  (view.component ??
                    formModeTransformDefaults(String(component.class), 'view', view.template, allowed, !!view.layout)
                      ?.component) === 'ContentComponent'
                );
              });
            const version = modes.length === 1 ? (modes[0] === 'view' ? ' View version' : ' Edit version') : '';
            const repair = impact + ' Choose an available source in Edit lookup settings.';
            const target = version ? 'the ' + field + version : field;
            const message = id
              ? `${source} is unavailable for ${target}. ${repair}`
              : `${version ? 'The ' + field + version : field} needs a ${label.toLowerCase()}. ${repair}`;
            if (!viewDisplay)
              lookupWarnings.set(at, {
                source: JSON.stringify([type, id]),
                finding: {
                  pointer: at + '/component/config/' + key,
                  message,
                  severity: 'warning',
                  code: 'missing-lookup-source',
                },
              });
          } else if (
            type &&
            type !== 'static' &&
            type !== 'vocabulary' &&
            editable &&
            entry === 'Choose a suggestion' &&
            typeaheadMinChars(config.minChars) > 2
          ) {
            issue(
              at + '/component/config/minChars',
              'This source searches live results. Check that the minimum lets people find a suggestion.',
              'lookup-search-unverified',
              'warning',
            );
          }
        }
        if (
          specialisedComponent.class === 'ReusableComponent' &&
          (typeof overrides.reusableFormName !== 'string' ||
            !overrides.reusableFormName.trim() ||
            (context.reusableNames && !context.reusableNames.has(overrides.reusableFormName)))
        )
          issue(
            at + '/overrides/reusableFormName',
            '“' + friendlyField(node) + '” refers to an unknown shared definition.',
            'missing-shared-definition',
            'warning',
          );
        if (specialisedComponent.class === 'FileUploadComponent') {
          const topLevel = !itemTemplate && !parentAnswerPath.length && !!answerName;
          if (!topLevel || !Array.isArray(value.attachmentFields) || !value.attachmentFields.includes(answerName)) {
            issue(
              at + '/name',
              `Files uploaded to “${friendlyField(node)}” won’t be attached to the record. ` +
                (topLevel
                  ? 'Add this field’s stored name to the form’s attachment list.'
                  : 'Use a top-level stored answer and add it to the form’s attachment list.'),
              'unlisted-file-upload',
              'warning',
            );
          }
        }
        for (const problem of [
          'TypeaheadInputComponent',
          'ReusableComponent',
          'FileUploadComponent',
          'PDFListComponent',
        ].includes(String(specialisedComponent.class)) || Object.hasOwn(overrides, 'formModeClasses')
          ? fieldInspectionIssues(node, [...FieldLayoutDefinitionMap.keys()].sort())
          : []) {
          const suffix = '/' + problem.path.map((part) => formPointerKey(String(part))).join('/');
          if (/^\/component\/config\/(restrictions|recentPdfLimit)(\/|$)/.test(suffix)) continue;
          const impact =
            specialisedComponent.class === 'TypeaheadInputComponent' &&
            suffix.startsWith('/component/config/optionObjectFields')
              ? ' Suggestions may still appear, but a selection can leave the answer empty if these mappings can’t read any result fields.'
              : '';
          issue(
            at + suffix,
            `In “${friendlyField(node)}”, ${problem.message[0].toLowerCase() + problem.message.slice(1)}${impact}`,
            problem.code ?? 'invalid-inspection-setting',
            problem.code ? 'error' : 'warning',
          );
        }
        if (specialisedComponent.class === 'FileUploadComponent' || specialisedComponent.class === 'PDFListComponent')
          for (const problem of invalidFileLimits(config, specialisedComponent.class === 'PDFListComponent'))
            issue(
              at + '/component/config' + problem.path,
              `In “${friendlyField(node)}”, ${problem.message[0].toLowerCase() + problem.message.slice(1)}`,
              'invalid-file-limit',
              'warning',
            );
        const binding = formVisibilityBinding(node, ancestors);
        const authoredMode = binding?.mode ?? (ownModes.length === 1 ? ownModes[0] : '');
        if (name && (authoredMode === 'edit' || authoredMode === 'view')) {
          const siblingKey = JSON.stringify([at.slice(0, at.lastIndexOf('/')), name]);
          const versions = siblingVersions.get(siblingKey) ?? [];
          versions.push({ mode: authoredMode, key: binding?.key, at, node });
          siblingVersions.set(siblingKey, versions);
        }
        if (binding) {
          const definitions = pairedDefinitions.get(binding.key) ?? [];
          definitions.push({ mode: binding.mode, node, at });
          pairedDefinitions.set(binding.key, definitions);
        }
        if (!(itemTemplate && (name === null || name === ''))) {
          if (!validFormFieldName(name)) {
            issue(
              at + '/name',
              'Use a field name with letters, numbers, underscores, hyphens, colons, dollar signs, or periods between name parts.',
              'invalid-field-name',
            );
          } else if (!itemTemplate) {
            const key = at.slice(0, at.lastIndexOf('/')) + '/' + formPointerKey(name);
            const siblings = siblingModes.get(key) ?? [];
            const authorization =
              formObject(constraints) && formObject(constraints.authorization) ? constraints.authorization : {};
            const roleLimited = [authorization.allowRoles, authorization.denyRoles].some(
              (list) => Array.isArray(list) && list.length,
            );
            const overlapping = siblings.filter((sibling) => modes.some((mode) => sibling.modes.includes(mode)));
            if (overlapping.length) {
              const dependsOnRoles = roleLimited || overlapping.every((sibling) => sibling.roleLimited);
              issue(
                at + '/name',
                dependsOnRoles
                  ? `A sibling field also uses “${name}”. Check the Edit and View forms for people with access to both fields.`
                  : `A sibling field named “${name}” already appears in the same form mode.`,
                'duplicate-field-name',
                dependsOnRoles ? 'warning' : 'error',
              );
            }
            siblings.push({ modes, roleLimited });
            siblingModes.set(key, siblings);
          }
        }
        const definitions = [
          ['component', FieldComponentDefinitionMap],
          ['model', FieldModelDefinitionMap],
          ['layout', FieldLayoutDefinitionMap],
        ] as const;
        for (const [key, dictionary] of definitions) {
          const entry = node[key];
          if (key !== 'component' && entry === undefined) continue;
          if (!formObject(entry) || typeof entry.class !== 'string' || !entry.class.trim()) {
            issue(at + '/' + key, 'Specify a class.');
            continue;
          }
          if (!dictionary.has(entry.class)) issue(at + '/' + key + '/class', `Unknown ${key} class “${entry.class}”.`);
          if (entry.config !== undefined && !formObject(entry.config))
            issue(at + '/' + key + '/config', 'Expected a configuration object.');
          if (key === 'model' && formObject(entry.config))
            checkValidators(
              entry.config.validators,
              at + '/model/config/validators',
              node,
              modes.includes('edit') ? validatorBrowserStateWarning([...ancestors, node]) : undefined,
            );
          if (
            key !== 'model' &&
            formObject(entry.config) &&
            entry.config.label !== undefined &&
            typeof entry.config.label !== 'string'
          )
            issue(at + '/' + key + '/config/label', 'Expected label text or a translation key.');
        }
        const model = node.model;
        const catalog =
          formObject(node.component) && typeof node.component.class === 'string'
            ? formConfigComponents.get(node.component.class)
            : undefined;
        if (catalog && !catalog.allowedInSlots.includes(slot)) {
          issue(
            at + '/component/class',
            `${catalog.displayName} cannot be placed in ${slotNames[slot]}.`,
            'invalid-component-slot',
          );
        }
        if (catalog && model !== undefined) {
          if (!catalog.allowedModels.length) {
            issue(
              at + '/model',
              `${catalog.displayName} does not use a model. Clear its model class.`,
              'stateless-component-model',
            );
            if (
              formObject(model) &&
              formObject(model.config) &&
              Array.isArray(model.config.validators) &&
              model.config.validators.length
            )
              issue(
                at + '/model/config/validators',
                `${catalog.displayName} does not accept validators.`,
                'stateless-component-validators',
              );
          } else if (
            formObject(model) &&
            typeof model.class === 'string' &&
            !catalog.allowedModels.includes(model.class)
          )
            issue(
              at + '/model/class',
              `${catalog.displayName} cannot use “${model.class}”. Allowed models: ${catalog.allowedModels.join(', ')}.`,
              'incompatible-model',
            );
        }
        if (constraints !== undefined) {
          if (!formObject(constraints)) issue(at + '/constraints', 'Expected a constraints object.');
          else {
            for (const key of ['allowModes', 'denyModes'] as const) {
              const list = constraints[key];
              if (
                list !== undefined &&
                (!stringList(list) || list.some((mode) => !formModesConfig.some((valid) => valid === mode)))
              )
                issue(at + '/constraints/' + key, 'Use the edit and view form modes.');
            }
            const { allowModes, denyModes } = constraints;
            if (
              stringList(allowModes) &&
              allowModes.length &&
              stringList(denyModes) &&
              allowModes.every((mode) => formModesConfig.some((valid) => valid === mode) && denyModes.includes(mode))
            )
              issue(
                at + '/constraints/denyModes',
                'The allowed and denied modes leave this field hidden in every mode.',
                'contradictory-field-modes',
              );
            const authorization = constraints.authorization;
            if (authorization !== undefined && !formObject(authorization))
              issue(at + '/constraints/authorization', 'Expected an authorization object.');
            if (formObject(authorization))
              for (const key of ['allowRoles', 'denyRoles'])
                if (authorization[key] !== undefined)
                  checkRoles(authorization[key], at + '/constraints/authorization/' + key);
          }
        }
        const component = node.component;
        if (
          formObject(component) &&
          typeof component.class === 'string' &&
          vocabularyChoiceComponents.has(component.class)
        ) {
          const choiceConfig = formObject(component.config) ? component.config : {};
          const tree = component.class === 'CheckboxTreeComponent';
          const key = tree ? 'treeData' : 'options';
          const placeholder = choiceConfig.placeholder;
          if (component.class === 'DropdownInputComponent' && placeholder !== undefined) {
            const pointer = at + '/component/config/placeholder';
            if (typeof placeholder !== 'string') issue(pointer, 'Enter placeholder text.');
            else checkTranslation(placeholder, pointer);
          }
          if (!choiceConfig.vocabRef) {
            const options = choiceConfig[key];
            if (!tree && Array.isArray(options))
              options.forEach((option, index) => {
                if (formObject(option) || (choiceConfig.booleanMode === true && option !== null)) return;
                const canConvert =
                  index === 0 &&
                  stringList(options) &&
                  new Set(options.map((label) => label.trim())).size === options.length;
                findings.push({
                  pointer: at + '/component/config/options/' + index,
                  code: 'invalid-option-entry',
                  severity: 'error',
                  message: `In “${friendlyField(node)}”, give choice ${index + 1} a label and stored value, or remove it. This entry cannot display as a labelled choice.`,
                  ...(canConvert && { fix: 'label-string-choices' }),
                });
              });
            if (component.class === 'CheckboxInputComponent' && choiceConfig.booleanMode === true) {
              const first = Array.isArray(options) ? options[0] : undefined;
              if (formObject(first) && (typeof first.label !== 'string' || !first.label.trim()))
                issue(at + '/component/config/options/0/label', 'Enter a checkbox label.', 'empty-option-label');
            } else checkFixedOptions(options, at + '/component/config/' + key, tree);
          }
          const booleanMode = component.class === 'CheckboxInputComponent' && choiceConfig.booleanMode === true;
          if (validatorEditableDefinition(node) && !hasExpressionChoices(node)) {
            const options = choiceConfig[key];
            const first = Array.isArray(options) ? options[0] : undefined;
            const storesList = component.class === 'CheckboxInputComponent' && choiceConfig.multipleValues !== false;
            const available = choiceConfig.vocabRef
              ? context.vocabularyAvailability?.get(at)
              : booleanMode
                ? !formObject(first) || first.disabled !== true
                : tree
                  ? hasAvailableTreeOption(options, choiceConfig.leafOnly !== false, Number(choiceConfig.maxDepth) || 0)
                  : hasAvailableOption(
                      storesList || !Array.isArray(options)
                        ? options
                        : options.filter(
                            (option) => formObject(option) && formValidatorLengthOrSize(option.value) !== 0,
                          ),
                    );
            if (available === false)
              unavailableChoices.push({
                node,
                booleanMode,
                pointer: at + '/component/config/' + (choiceConfig.vocabRef ? 'vocabRef' : key),
              });
          }
          if (
            component.class === 'CheckboxInputComponent' &&
            choiceConfig.booleanMode === true &&
            (choiceConfig.vocabRef || !Array.isArray(choiceConfig.options) || choiceConfig.options.length !== 1)
          ) {
            issue(
              at + '/component/config/booleanMode',
              'Yes/no mode uses a single checkbox. Keep one fixed option or turn off yes/no mode to use multiple options or a vocabulary.',
              'checkbox-boolean-mode-conflict',
              'warning',
            );
          }
        }
        if (formObject(component) && component.class === SaveButtonComponentName && formObject(component.config)) {
          const { operation, targetStep, enabledValidationGroups } = component.config;
          if (operation !== undefined && (typeof operation !== 'string' || !Object.hasOwn(operations, operation)))
            issue(
              at + '/component/config/operation',
              'Select a validation operation declared by this form.',
              'unknown-operation',
            );
          const policy =
            typeof operation === 'string' && Object.hasOwn(operations, operation) ? operations[operation] : undefined;
          if (typeof operation === 'string' && formObject(policy)) {
            const label = operationLabel(operation, policy);
            if (Array.isArray(policy.roles) && !policy.roles.length)
              issue(
                at + '/component/config/operation',
                `Nobody can save with this button because “${label}” allows no roles. Add a role or clear the role restriction in the operation’s settings.`,
                'operation-role-conflict',
                'warning',
              );
            if (
              typeof targetStep === 'string' &&
              targetStep &&
              stringList(policy.allowedTargetSteps) &&
              !policy.allowedTargetSteps.includes(targetStep)
            ) {
              const eligible = policy.allowedTargetSteps.filter((step) =>
                [...stagesByType.values()].every((stages) => stages.has(step)),
              );
              const recovery = eligible.length
                ? `Allowed stages: ${eligible.map(stageLabel).join(', ')}. Choose No stage change, an allowed stage, or edit the operation’s settings.`
                : 'This operation allows no stage changes. Choose No stage change or edit the operation’s settings.';
              issue(
                at + '/component/config/targetStep',
                `“${label}” does not allow a move to “${stageLabel(targetStep)}”. ${recovery}`,
                'operation-target-conflict',
                'warning',
              );
            }
          }
          if (typeof targetStep === 'string' && targetStep)
            checkTarget(targetStep, at + '/component/config/targetStep');
          else if (targetStep !== undefined && typeof targetStep !== 'string')
            issue(at + '/component/config/targetStep', 'Expected a workflow stage name.');
          if (enabledValidationGroups !== undefined)
            checkGroups(enabledValidationGroups, at + '/component/config/enabledValidationGroups');
        }
        if (formObject(component) && component.class === SuggestedValidationSummaryComponentName) {
          const groupNames = formObject(component.config) ? component.config.enabledValidationGroups : undefined;
          const path = at + '/component/config/enabledValidationGroups';
          if (stringList(groupNames) && groupNames.length) {
            for (const group of groupNames) {
              advisory.add(group);
              const definition = groups[group];
              if (
                (group === 'all' && !Object.hasOwn(groups, 'all')) ||
                (formObject(definition) && definition.initialMembership === 'all')
              )
                issue(path, `Advisory group “${group}” must start with no members.`, 'advisory-membership');
            }
            checkGroups(groupNames, path);
          } else issue(path, 'An advisory summary needs at least one validation group.', 'advisory-groups');
        }
      }
      if (node.expressions === undefined) return;
      if (!Array.isArray(node.expressions)) return void issue(at + '/expressions', 'Expected a list of expressions.');
      const ruleNames = new Set<string>();
      node.expressions.forEach((expression, index) => {
        const path = `${at}/expressions/${index}`;
        if (!formObject(expression) || typeof expression.name !== 'string' || !formObject(expression.config))
          return void issue(path, 'Provide an expression name and configuration.');
        if (!expression.name.trim()) issue(path + '/name', 'Enter a rule name.');
        if (ruleNames.has(expression.name)) issue(path + '/name', 'Choose a unique rule name for this field.');
        ruleNames.add(expression.name);
        const { config } = expression;
        if (typeof config.template !== 'string' && typeof config.operation !== 'string')
          issue(path, 'Provide a JSONata template or a browser operation.');
        if (config.condition != null && typeof config.condition !== 'string')
          issue(path + '/config/condition', 'Expected a condition string.');
        if (config.runInView !== undefined && typeof config.runInView !== 'boolean')
          issue(path + '/config/runInView', 'Expected a boolean.');
        if (config.runOnFormReady !== undefined && typeof config.runOnFormReady !== 'boolean')
          issue(path + '/config/runOnFormReady', 'Expected a boolean.');
        if (config.target !== FormExpressionsTargetValidationGroups) return;
        const event = config.condition !== undefined && config.conditionKind !== ExpressionsConditionKind.JSONata;
        if (config.runOnFormReady === false || event || typeof config.template !== 'string') {
          const fix =
            config.runOnFormReady === false && !event && !config.operation && isLiteralGroupChange(config.template)
              ? 'enable-form-ready'
              : undefined;
          findings.push({
            severity: 'warning',
            code: 'browser-only-expression',
            pointer: path,
            message: event
              ? 'This condition depends on a browser event or query. Rewrite it as a form-ready JSONata condition over formData for server enforcement.'
              : 'This validation-group expression cannot run on the server. It needs a form-ready JSONata template.',
            ...(fix ? { fix } : {}),
          });
        }
      });
    },
    issue,
  );

  for (const versions of siblingVersions.values()) {
    if (!isEditViewPair(versions) || !versions.some((version) => version.key) || versions[0].key === versions[1].key)
      continue;
    const entry = versions.find((version) => version.mode === 'view')!;
    issue(
      entry.at,
      'The Edit and View versions of “' + ruleLabel(entry.node) + '” use different stored answers.',
      'broken-edit-view-pair',
      'warning',
    );
  }
  if (context.previousConfigurations?.length) {
    const currentByPointer = new Map(
      [...pairedDefinitions].flatMap(([key, versions]) =>
        versions.map((version) => [version.at, { ...version, key }] as const),
      ),
    );
    for (const previous of context.previousConfigurations) {
      if (!formObject(previous) || previous === value) continue;
      const lineage = new Map<string, Record<string, unknown>[]>();
      const storedPairs = new Map<string, Array<{ at: string; mode: string; node: Record<string, unknown> }>>();
      walkFormConfig(previous, (node, at) => {
        if (!at) return;
        const parent = at.lastIndexOf('/component/config/');
        const ancestors = parent < 0 ? [] : (lineage.get(at.slice(0, parent)) ?? []);
        lineage.set(at, [...ancestors, node]);
        const binding = formVisibilityBinding(node, ancestors);
        if (!binding) return;
        const versions = storedPairs.get(binding.key) ?? [];
        versions.push({ at, mode: binding.mode, node });
        storedPairs.set(binding.key, versions);
      });
      for (const [key, versions] of storedPairs) {
        if (!isEditViewPair(versions) || isEditViewPair(pairedDefinitions.get(key) ?? [])) continue;
        const [first, second] = versions;
        for (const [original, other] of [
          [first, second],
          [second, first],
        ]) {
          const renamed = currentByPointer.get(original.at);
          if (
            !renamed ||
            renamed.key === key ||
            renamed.mode !== original.mode ||
            currentByPointer.get(other.at)?.key !== key ||
            isEditViewPair(pairedDefinitions.get(renamed.key) ?? [])
          )
            continue;
          // A deletion or reorder can put an unrelated field at the same pointer.
          const { name: oldName, ...oldSettings } = original.node;
          const { name: newName, ...newSettings } = renamed.node;
          if (
            oldName === newName ||
            !isDeepStrictEqual(oldSettings, newSettings) ||
            findings.some(
              (finding) => finding.code === 'broken-edit-view-pair' && finding.pointer === renamed.at + '/name',
            )
          )
            continue;
          issue(
            renamed.at + '/name',
            'The linked Edit and View versions of “' +
              ruleLabel(original.node) +
              '” use different stored answers. Restore the shared field name to link them again.',
            'broken-edit-view-pair',
            'warning',
          );
        }
      }
    }
  }
  for (const versions of pairedDefinitions.values()) {
    if (!splitFormVisibility(versions.map((version) => version.mode)) || isEditViewPair(versions)) continue;
    const entry = versions[0];
    issue(
      entry.at,
      '“' + ruleLabel(entry.node) + '” has more than two definitions for the same stored answer.',
      'broken-edit-view-pair',
      'warning',
    );
  }
  for (const versions of pairedDefinitions.values()) {
    if (!isEditViewPair(versions)) continue;
    const edit = lookupWarnings.get(versions.find((version) => version.mode === 'edit')!.at);
    const view = versions.find((version) => version.mode === 'view')!;
    if (edit && lookupWarnings.get(view.at)?.source === edit.source) lookupWarnings.delete(view.at);
  }
  for (const { finding } of lookupWarnings.values()) findings.push(finding);
  for (const { at, source, label, access } of pdfSources) {
    const answers = versionAnswers.get(source);
    const gap = answers && pdfVersionSourceGap(access, answers);
    if (answers && !gap) continue;
    const problem = source
      ? `“${label}” cannot use its version source${gap ? ' because ' + gap.reason : ''}.`
      : `“${label}” has no source for the version column.`;
    const repair = source
      ? ' Choose an available answer or choose None under Version values come from.'
      : ' Choose an available answer under Version values come from or hide the version column.';
    issue(at + '/component/config/versionColumnValueField', problem + repair, 'invalid-pdf-version-source', 'warning');
  }
  for (const lookup of lookupAnswers) {
    for (const view of lookupDisplays) {
      if (view.path.some((part, index) => part !== lookup.path[index])) continue;
      const child = lookup.path.slice(view.path.length);
      if (view.group !== !!child.length || !child.every((part): part is string => part !== null)) continue;
      const problem = lookupTemplateShapeIssue(view.template, child, lookup.list, lookup.fields, lookup.sourceType);
      if (!problem) continue;
      findings.push({
        severity: 'error',
        code: 'lookup-shape-view-template',
        mode: 'view',
        owner: lookup.at,
        pointer: view.at,
        location: view.at,
        message:
          problem === 'prints-object'
            ? 'Choose a single saved field in Store as the answer. This View template prints the whole answer, so saving several fields together would show “[object Object]”.'
            : 'This View template reads fields from the saved answer. Saving text would leave the display blank. Store the fields the template uses or update the View template.',
      });
    }
  }
  for (const [pointer, target] of validatorTargets) {
    const paths = validatorTargetPaths(target);
    if (
      findings.some(
        (finding) =>
          finding.code === 'invalid-validator-setting' && finding.pointer.startsWith(pointer + '/targetField'),
      ) ||
      validatorFields.some((field) => validatorTargetMatches(paths, field))
    )
      continue;
    const missing =
      pointer.startsWith('/validators/') &&
      paths.dataModel &&
      !unresolvedSharedFields &&
      !possibleAnswerPaths.some((path) => validatorAnswerMatches(paths.dataModel!, path));
    issue(
      pointer + '/targetField',
      missing
        ? 'This check points to a field that is missing. Choose an existing field or send the message to the form summary.'
        : 'Choose an error location that refers to a field in this form.',
      'missing-validator-field',
      missing ? 'error' : 'warning',
    );
  }
  if (Array.isArray(value.validators))
    value.validators.forEach((rule, index) => {
      const pointer = '/validators/' + index;
      const inspected = inspectFormValidator(rule);
      const find = (path: readonly string[]) =>
        editableAnswers.find((answer) => validatorAnswerMatches(path, answer.path))?.label;
      const labels = inspected.fields.map((path) => resolveValidatorField(rule, path, find));
      const checkLabel =
        formValidatorHeading(
          inspected.name,
          labels.map((label) => label ?? 'Missing field'),
        ) + ` (check ${index + 1})`;
      const problem = (
        suffix: string,
        message: string,
        severity: FormConfigFinding['severity'] = 'warning',
        code = 'missing-validator-field',
      ) =>
        findings.push({
          pointer: pointer + suffix,
          location: pointer,
          message: `“${checkLabel}” ${message}`,
          severity,
          code,
          checkLabel,
        });
      for (const finding of findings) {
        if (finding.pointer === pointer || finding.pointer.startsWith(pointer + '/')) finding.checkLabel = checkLabel;
        if (
          finding.pointer === pointer + '/targetField' &&
          finding.message === 'has an error location that isn’t a field.'
        )
          finding.message = `“${checkLabel}” ${finding.message}`;
      }
      if (
        formObject(rule) &&
        rule.class === 'different-values' &&
        formObject(rule.config) &&
        stringList(rule.config.controlNames)
      ) {
        const names = rule.config.controlNames;
        if (new Set(names).size < 2)
          problem(
            '/config/controlNames',
            'needs at least two different fields to compare.',
            'error',
            'invalid-validator-parameter',
          );
        else if (new Set(names).size !== names.length)
          problem('/config/controlNames', 'must select each field only once.', 'error', 'invalid-validator-parameter');
      }
      if (labels.some((label) => label === undefined))
        problem('', 'checks an answer that no longer resolves. Choose another field or remove this check.');
    });
  const rules = analyseFormRules(ruleNodes, ruleLabel, findings, context.expandedRuleSources);
  const requiredSuggestions = lintRequiredRules(
    ruleNodes,
    lineages,
    rules,
    ruleLabel,
    findings,
    context.checkVocabulary,
  );
  context.rules?.(rules);

  const normalizedGroups = {
    all: { initialMembership: 'all' as const, description: '' },
    ...Object.fromEntries(Object.entries(groups).filter(([, config]) => formObject(config))),
  };
  const advisoryGroups = [...advisory];
  for (const { pointer, node, booleanMode, message } of unavailableChoices) {
    const config = formObject(node.model) && formObject(node.model.config) ? node.model.config : {};
    if (
      Array.isArray(config.validators) &&
      config.validators.some(
        (rule) =>
          formObject(rule) &&
          (rule.class === 'required' || (booleanMode && rule.class === 'requiredTrue')) &&
          isActiveRequiredRule({ class: rule.class, config: formObject(rule.config) ? rule.config : undefined }) &&
          !isAdvisoryOnlyValidator(normalizedGroups, { groups: validatorMembershipLists(rule) }, advisoryGroups),
      )
    ) {
      issue(
        pointer,
        message ??
          (booleanMode
            ? 'Enable the checkbox so people can answer this required question.'
            : 'Required needs at least one available choice. Add a choice with a label and stored value, or turn off Required.'),
        requiredChoiceWithoutChoices,
      );
    }
  }
  for (const { pointer, message, rule } of browserStateChecks) {
    if (isAdvisoryOnlyValidator(normalizedGroups, { groups: validatorMembershipLists(rule) }, advisoryGroups)) continue;
    const owner = pointer.slice(0, pointer.lastIndexOf('/model/config/validators/'));
    const suggestion = rule.class === 'required' ? requiredSuggestions.get(owner) : undefined;
    const target = ruleNodes.get(owner);
    if (!suggestion || suggestion.stillRestricted) issue(pointer, message, 'browser-state-validator', 'warning');
    if (!suggestion || !target) continue;
    if (isDeepStrictEqual(rule.requiredWhen, suggestion.condition)) continue;
    findings.push({
      severity: 'warning',
      code: 'required-field-can-be-hidden',
      pointer,
      owner,
      related: suggestion.rule,
      message: `Required field can be hidden. Review when Required applies to “${ruleLabel(target)}”.`,
      fix: 'make-required-conditional',
      requiredCondition: suggestion.condition,
    });
  }

  for (const definitions of pairedDefinitions.values()) {
    if (definitions.length < 2) continue;
    const split = splitFormVisibility(definitions.map(({ mode }) => mode));
    const versions = definitions.map(({ mode, node, at }) => {
      const layout = formObject(node.layout) ? node.layout.config : undefined;
      const component = formObject(node.component) ? node.component : undefined;
      const config = formObject(component?.config) ? component.config : undefined;
      const label = displayText((formObject(layout) && layout.label) || config?.label, '');
      const display = mode === 'view' && component?.class === 'ContentComponent' && !node.model;
      const name = label || String(display ? (config?.content ?? node.name) : node.name);
      const suffix = display ? ' (view display)' : '';
      return {
        mode,
        at,
        name: name + suffix,
        rules: JSON.stringify(formVisibilityRules(node, split)),
        access: formVisibilityAccess(lineages.get(at) ?? [node]),
        description: `${mode === 'view' ? 'View' : 'Edit'}-mode version “${name}”${suffix}`,
      };
    });
    for (const entry of versions) {
      const conflicts = versions.filter((other) => other !== entry && formVisibilityConflict(entry, other));
      for (const other of conflicts) {
        const paired = oppositeVisibilityVersions(entry.mode, other.mode);
        const sharedDescription = conflicts.some(
          (version) => version !== other && version.description === other.description,
        );
        const location = sharedDescription ? ` at ${other.at}` : '';
        findings.push({
          severity: 'warning',
          code: paired ? 'paired-visibility-conflict' : 'shared-visibility-conflict',
          pointer: entry.at + '/constraints',
          ...(!paired &&
          widensFormVisibility(other.access, entry.access) &&
          !widensFormVisibility(entry.access, other.access)
            ? { location: other.at }
            : {}),
          message: paired
            ? `Visibility rules differ from the ${other.description}${location}. Review all versions or apply the same rules across versions.`
            : `The same answer is shown by “${other.name}” with different access rules.`,
          counterpart: { pointer: other.at, mode: other.mode, distinguish: sharedDescription },
        });
      }
    }
  }

  if (value.validationOperations !== undefined && !formObject(value.validationOperations))
    issue('/validationOperations', 'Expected an object keyed by operation name.');
  for (const [operation, policy] of Object.entries(operations)) {
    const at = '/validationOperations/' + formPointerKey(operation);
    if (!VALIDATION_OPERATION_NAME_PATTERN.test(operation) || !formObject(policy)) {
      issue(at, 'Use a valid operation name and policy object.');
      continue;
    }
    checkTranslation(policy.label, at + '/label');
    checkGroups(policy.enabledValidationGroups, at + '/enabledValidationGroups');
    if (stringList(policy.enabledValidationGroups))
      for (const group of policy.enabledValidationGroups)
        if (advisory.has(group))
          issue(
            at + '/enabledValidationGroups',
            `“${group}” runs as both blocking and advisory.`,
            'group-overlap',
            'warning',
          );
    if (policy.roles !== undefined) checkRoles(policy.roles, at + '/roles');
    if (policy.allowedTargetSteps !== undefined) {
      if (!stringList(policy.allowedTargetSteps))
        issue(at + '/allowedTargetSteps', 'Expected a list of workflow stage names.');
      else for (const step of policy.allowedTargetSteps) checkTarget(step, at + '/allowedTargetSteps');
    }
  }
  return findings;
}

function isLiteralGroupChange(template: unknown): boolean {
  if (typeof template !== 'string') return false;
  try {
    const value: unknown = JSON.parse(template);
    return (
      formObject(value) &&
      Object.keys(value).length > 0 &&
      Object.entries(value).every(([key, list]) => ['include', 'exclude'].includes(key) && stringList(list))
    );
  } catch {
    return false;
  }
}
