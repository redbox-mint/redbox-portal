import { isMatchingLineagePaths, type LineagePathsPartial } from './names/naming-helpers';
import { formValidatorTemplateNames, recogniseFormValidatorTemplate } from './form-validator-templates';
import type { PdfVersionAccess, PdfVersionKind } from './form-file-inspection';

const dateOrderBody = String.raw`$text := function($v) { $replace($trim($string($v)), /^"|"$/, '') }; $blank := function($v) { $not($exists($v)) or $v = null or $text($v) = '' }; $day := function($v) { $substring($text($v), 0, 10) }; $valid := function($v) { ($t := $text($v); $d := $day($v); $exists($match($t, /^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})?)?$/)) ? $substring($fromMillis($toMillis($d)), 0, 10) = $d and ($t = $d or $exists($toMillis($t))) : false) }; ($blank($s) or $blank($e)) ? true : $valid($s) and $valid($e) and $day($e) > $day($s)`;
const presenceBody = "$present := function($v) { $type($v) = 'string' ? $length($trim($v)) > 0 : false }; ";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export interface InspectedFormValidator {
  name: string;
  fields: string[][];
  advanced?: boolean;
}

type Path = (string | number)[];
export type InspectionIssue = { path: Path; message: string; code?: 'invalid-mode-transform' };
const targetKeys = ['formConfig', 'dataModel', 'angularComponents', 'layout'] as const;

export interface SharedField {
  label: string;
  path: (string | null)[];
  children: SharedField[];
  name?: string;
  componentClass?: string;
  layoutClass?: string;
  pdfVersionSource?: { kind: PdfVersionKind; access: PdfVersionAccess };
}

type ValidatorFieldPaths = Omit<LineagePathsPartial, 'dataModel'> & { dataModel?: readonly (string | null)[] };

export function* validatorSharedFields(
  parent: readonly (string | null)[],
  fields: readonly SharedField[],
  labels: string[] = [],
): Generator<{ dataModel: (string | null)[]; labels: string[]; pdfVersionSource?: SharedField['pdfVersionSource'] }> {
  for (const field of fields) {
    const ancestry = field.label ? [...labels, field.label] : labels;
    yield {
      dataModel: [...parent, ...field.path],
      labels: ancestry,
      ...(field.pdfVersionSource && { pdfVersionSource: field.pdfVersionSource }),
    };
    yield* validatorSharedFields(parent, field.children, ancestry);
  }
}

/** A repeatable element template represents any nonnegative array index. */
export function validatorAnswerMatches(
  requested: readonly (string | number)[],
  path: readonly (string | null)[],
): boolean {
  return (
    requested.length === path.length &&
    path.every((part, index) =>
      part === null ? /^(0|[1-9]\d*)$/.test(String(requested[index])) : part === String(requested[index]),
    )
  );
}

export function validatorTargetPaths(value: unknown): LineagePathsPartial {
  const target = object(value);
  return Object.fromEntries(targetKeys.filter((key) => Array.isArray(target[key])).map((key) => [key, target[key]]));
}

export function validatorTargetIssue(value: unknown): InspectionIssue | undefined {
  const path = ['targetField'];
  const message = 'Choose a field for the error location or omit it to use the form summary.';
  if (value === undefined) return;
  if (!targetKeys.some((key) => Object.hasOwn(object(value), key))) return { path, message };
  for (const key of targetKeys) {
    const parts = object(value)[key];
    if (parts === undefined) continue;
    if (
      !Array.isArray(parts) ||
      !parts.length ||
      !parts.every((part) =>
        typeof part === 'string' ? !!part.trim() : typeof part === 'number' && Number.isSafeInteger(part) && part >= 0,
      )
    )
      return { path: [...path, key], message: 'Enter a non-empty field path made of names or indexes.' };
  }
  return;
}

export function validatorTargetMatches(target: LineagePathsPartial, field: ValidatorFieldPaths): boolean {
  const { dataModel, ...lineage } = target;
  const { dataModel: answer, ...candidate } = field;
  const keys = Object.keys(lineage) as (keyof typeof lineage)[];
  return (
    (!!dataModel || keys.length > 0) &&
    (!dataModel || (!!answer && validatorAnswerMatches(dataModel, answer))) &&
    keys.every((key) => candidate[key] !== undefined) &&
    isMatchingLineagePaths(lineage, candidate)
  );
}

export function validatorFieldPaths(
  formConfig: Path,
  dataModel: (string | null)[],
  names: readonly (string | null)[],
): ValidatorFieldPaths {
  const angularComponents = names.filter((name): name is string => !!name);
  return {
    formConfig,
    angularComponents,
    layout: angularComponents.map((name) => name + '-layout'),
    dataModel,
  };
}

export function validatorInspectionIssues(value: unknown, groupExists: (name: string) => boolean): InspectionIssue[] {
  const rule = object(value);
  const issues: InspectionIssue[] = [];
  const check = (path: Path, valid: boolean, message: string) => {
    if (!valid) issues.push({ path, message });
  };
  if (rule.message !== undefined) check(['message'], typeof rule.message === 'string', 'Enter a text message.');
  if (rule.name !== undefined) check(['name'], typeof rule.name === 'string', 'Enter a text name.');
  const groups = object(rule.groups);
  if (rule.groups !== undefined)
    check(['groups'], groups === rule.groups, 'Enter include and exclude lists in a JSON object.');
  for (const key of ['include', 'exclude']) {
    const list = groups[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      check(['groups', key], false, 'Enter an array of validation group names.');
      continue;
    }
    list.forEach((name, index) =>
      check(
        ['groups', key, index],
        typeof name === 'string' && groupExists(name) && (key !== 'include' || name !== 'none'),
        'Choose a validation group available for this list.',
      ),
    );
  }
  const target = validatorTargetIssue(rule.targetField);
  if (target) issues.push(target);
  const config = object(rule.config);
  if (rule.class === 'different-values' && config.controlNames !== undefined) {
    const names = config.controlNames;
    if (!Array.isArray(names)) check(['config', 'controlNames'], false, 'Enter an array of field names.');
    else
      names.forEach((name, index) =>
        check(['config', 'controlNames', index], typeof name === 'string' && !!name.trim(), 'Enter a field name.'),
      );
  }
  if (rule.class === 'jsonata-expression' && config.expression !== undefined)
    check(['config', 'expression'], typeof config.expression === 'string', 'Enter a JSONata expression as text.');
  return issues;
}

export function inspectFormValidator(value: unknown): InspectedFormValidator {
  const rule = object(value);
  const config = object(rule.config);
  const expression = typeof config.expression === 'string' ? config.expression.trim() : '';
  if (rule.class === 'jsonata-expression') {
    const generated = recogniseFormValidatorTemplate(expression);
    if (generated) return { name: formValidatorTemplateNames[generated.kind], fields: generated.paths };
    const dates = /^\(\s*\$s := \$lookup\(\$, '([^'\\]+)'\); \$e := \$lookup\(\$, '([^'\\]+)'\); /.exec(expression);
    if (dates && expression.slice(dates[0].length).replace(/\s*\)$/, '') === dateOrderBody)
      return {
        name: 'End date after Start date',
        fields: [[dates[1]], [dates[2]]],
        advanced: hasOtherSettings(rule, config, 'expression'),
      };
    if (expression.startsWith('(' + presenceBody)) {
      const fields = /^\$present\(([a-zA-Z_][\w]*)\) or \$present\(([a-zA-Z_][\w]*)\)\)$/.exec(
        expression.slice(presenceBody.length + 1),
      );
      if (fields)
        return {
          name: 'At least one answer',
          fields: [[fields[1]], [fields[2]]],
          advanced: hasOtherSettings(rule, config, 'expression'),
        };
    }
  }
  if (rule.class === 'different-values') {
    const names = config.controlNames;
    const fields = Array.isArray(names) ? names.filter((field): field is string => typeof field === 'string') : [];
    return {
      name: 'Different answers',
      fields: fields.map((field) => [field]),
      advanced:
        !Array.isArray(names) || fields.length !== names.length || hasOtherSettings(rule, config, 'controlNames'),
    };
  }
  return { name: 'Custom validator', fields: [], advanced: true };
}

function hasOtherSettings(rule: Record<string, unknown>, config: Record<string, unknown>, described: string): boolean {
  return (
    Object.keys(config).some((key) => key !== described) ||
    Object.keys(rule).some((key) => !['class', 'config', 'message', 'targetField'].includes(key))
  );
}

/** Angular uses a literal control name first, then a dot-separated control path. */
export function resolveValidatorField<T>(
  rule: unknown,
  path: readonly string[],
  find: (path: readonly string[]) => T | undefined,
): T | undefined {
  const direct = find(path);
  if (direct !== undefined || object(rule).class !== 'different-values' || path.length !== 1) return direct;
  const parts = path[0].split('.');
  return parts.length > 1 ? find(parts) : undefined;
}

const allFields = new Intl.ListFormat('en', { type: 'conjunction' });
const anyField = new Intl.ListFormat('en', { type: 'disjunction' });

export function formValidatorHeading(name: string, labels: readonly string[]): string {
  if (name === 'All selected answers' && labels.length) return 'All of ' + allFields.format(labels);
  if (name === 'End date after Start date' && labels.length === 2) return labels[1] + ' after ' + labels[0];
  if (!labels.length) return name;
  return name + ': ' + (name === 'At least one answer' ? anyField : allFields).format(labels);
}
