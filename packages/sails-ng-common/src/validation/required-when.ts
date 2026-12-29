import { ruleValueKind, type GeneratedRuleCondition } from '../config/generated-form-rules';
import type { RequiredPredicate, RequiredWhen } from './form.model';

type Kind = RequiredPredicate['valueKind'];
export type RequiredSource = { kind: Kind; value: unknown };

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function validPath(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 16 &&
    Array.from(value).every(
      (key) =>
        typeof key === 'string' &&
        key.length > 0 &&
        key.length <= 256 &&
        !key.split('.').some((part) => part === '__proto__' || part === 'constructor' || part === 'prototype'),
    )
  );
}

function isPredicate(value: unknown): value is RequiredPredicate {
  const item = object(value);
  const { sourcePath, valueKind, operator } = item;
  if (Object.keys(item).length !== 4 || !validPath(sourcePath)) return false;
  if (operator === 'includes') {
    return (valueKind === 'code-list' || valueKind === 'tree-list') && typeof item.value === 'string' && !!item.value;
  }
  return (
    operator === 'is' &&
    ((valueKind === 'string' && typeof item.value === 'string' && !!item.value) ||
      (valueKind === 'number' && typeof item.value === 'number' && Number.isFinite(item.value)) ||
      (valueKind === 'boolean' && typeof item.value === 'boolean'))
  );
}

export function requiredPredicates(value: unknown): readonly RequiredPredicate[] | undefined {
  if (isPredicate(value)) return [value];
  const item = object(value);
  const all = item.all;
  if (
    Object.keys(item).length === 1 &&
    Array.isArray(all) &&
    all.length > 0 &&
    all.length <= 3 &&
    Array.from(all).every(isPredicate)
  )
    return all;
}

/** The absence of a binding is distinct from a bound control with an unanswered value. */
export function evaluateRequiredWhen(
  condition: unknown,
  resolve: (path: string[]) => RequiredSource | undefined,
): 'applies' | 'skipped' | 'invalid' {
  const predicates = requiredPredicates(condition);
  if (!predicates) return 'invalid';
  let matches = true;
  for (const predicate of predicates) {
    const source = resolve(predicate.sourcePath);
    if (!source || source.kind !== predicate.valueKind) return 'invalid';
    const { value } = source;
    if (value == null || (value === '' && predicate.operator === 'is')) {
      matches = false;
    } else if (predicate.operator === 'is') {
      if (typeof value !== source.kind || (source.kind === 'number' && !Number.isFinite(value))) return 'invalid';
      matches = value === predicate.value && matches;
    } else {
      if (!Array.isArray(value)) return 'invalid';
      const codes = Array.from(value, (item) => (source.kind === 'tree-list' ? object(item).notation : item));
      if (codes.some((code) => typeof code !== 'string')) return 'invalid';
      matches = codes.includes(predicate.value) && matches;
    }
  }
  return matches ? 'applies' : 'skipped';
}

export function requiredSourceKind(definition: unknown): Kind | undefined {
  const { component, model, overrides, expressions } = object(definition);
  const config = object(object(component).config);
  if (
    config.valueMode === 'optionObject' ||
    config.disabled === true ||
    object(object(model).config).disabled === true ||
    object(object(object(definition).layout).config).disabled === true ||
    object(object(overrides).formModeClasses).edit ||
    (Array.isArray(expressions) &&
      expressions.some((rule) => {
        const target = object(object(rule).config).target;
        return (
          typeof target === 'string' &&
          /^(?:field\.disabled|model\.(?:disabled|value)|(?:component|layout)\.disabled)$/.test(target)
        );
      }))
  )
    return;
  const kind = ruleValueKind(definition);
  return kind === 'date' ? 'string' : kind === 'tree' ? 'tree-list' : kind;
}

export function requiredWhenFromRule(conditions: readonly GeneratedRuleCondition[]): RequiredWhen | undefined {
  const predicates = conditions.map(({ path, kind, comparison, answer }) => ({
    sourcePath: path,
    operator: comparison,
    valueKind: kind === 'date' ? 'string' : kind === 'tree' ? 'tree-list' : kind,
    value: answer,
  }));
  const value = predicates.length === 1 ? predicates[0] : { all: predicates };
  return requiredPredicates(value) ? (value as RequiredWhen) : undefined;
}
