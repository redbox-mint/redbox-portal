export type RuleEffect = 'show-when' | 'hide-when' | 'read-only-when';
export type RuleValueKind = 'string' | 'number' | 'boolean' | 'date' | 'code-list' | 'tree';
export type RuleComparison = 'is' | 'is-not' | 'includes' | 'empty' | 'not-empty' | 'before' | 'after';
export type RuleAnswer = string | number | boolean;

export interface GeneratedRuleCondition {
  path: string[];
  kind: RuleValueKind;
  comparison: RuleComparison;
  answer?: RuleAnswer;
}

/** Carried by a display transform until the server has pruned inaccessible fields. */
export const transformedRuleSource = Symbol('transformedRuleSource');
export interface TransformedRuleSource {
  [transformedRuleSource]?: { kind: RuleValueKind; value: unknown };
}
export interface ProjectedViewRuleData {
  viewRuleData?: Record<string, unknown>;
}

interface RuleDefinition {
  name: string;
  config: {
    target: string;
    template: string;
    runOnFormReady: true;
    runInView?: false;
    conditionKind?: 'jsonata';
    condition?: string;
  };
}

/** Present only on the projected configuration delivered to the record form. */
export interface ProjectedRulePairs {
  generatedRulePairs?: number[];
}

const targets = {
  'show-when': 'field.visible',
  'hide-when': 'field.visible',
  'read-only-when': 'field.readonly',
} as const;
const emptyTest =
  '($not($exists($v)) ? true : ($v = null ? true : ($type($v) = "string" ? $length($v) = 0 : ($type($v) = "array" ? $count($v) = 0 : false))))';
const kinds: RuleValueKind[] = ['string', 'number', 'boolean', 'date', 'code-list', 'tree'];
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function ruleValueKind(definition: unknown): RuleValueKind | undefined {
  const { component, model, module } = object(definition);
  if (module === 'custom') return;
  const { class: componentClass, config } = object(component);
  const settings = object(config);
  switch (componentClass) {
    case 'SimpleInputComponent':
      return settings.type === 'hidden' || settings.type === 'password' ? undefined : 'string';
    case 'TextAreaComponent':
    case 'DropdownInputComponent':
    case 'RadioInputComponent':
      return 'string';
    case 'CheckboxInputComponent':
      return settings.booleanMode === true ? 'boolean' : settings.multipleValues === false ? 'string' : 'code-list';
    case 'CheckboxTreeComponent':
      return 'tree';
    case 'DateInputComponent':
      return object(object(model).config).dateOnly === true ? 'date' : undefined;
  }
  return undefined;
}

export function ruleComparisons(kind: RuleValueKind): RuleComparison[] {
  const matching: RuleComparison[] = kind === 'code-list' || kind === 'tree' ? ['includes'] : ['is', 'is-not'];
  if (kind === 'date') matching.push('before', 'after');
  return [...matching, 'empty', 'not-empty'];
}

export function ruleLookup(path: string[]): string {
  return path.reduce((source, segment) => `$lookup(${source}, ${JSON.stringify(segment)})`, 'formData');
}

export function ruleTest({ path, kind, comparison, answer }: GeneratedRuleCondition): string {
  const code = JSON.stringify(answer);
  let test = emptyTest;
  if (comparison === 'not-empty') test = `$not(${emptyTest})`;
  if (comparison === 'is' || comparison === 'is-not') {
    const match = `$type($v) = ${JSON.stringify(kind === 'date' ? 'string' : kind)} ? $v = ${code} : false`;
    test = comparison === 'is' ? match : `$not(${match})`;
  }
  if (comparison === 'includes') {
    test =
      kind === 'tree'
        ? `$type($v) = "array" ? $count($filter($v, function($item){$type($item) = "object" ? $lookup($item, "notation") = ${code} : false})) > 0 : false`
        : `$type($v) = "array" ? (${code} in $v) : false`;
  }
  if (comparison === 'before' || comparison === 'after') {
    const operator = comparison === 'before' ? '<' : '>';
    test = `$type($v) = "string" ? ($contains($v, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/) ? $v ${operator} ${code} : false) : false`;
  }
  return `($v := ${ruleLookup(path)}; ${test})`;
}

export function generatedRulePair(
  effect: RuleEffect,
  name: string,
  conditions: GeneratedRuleCondition[],
  editOnly = false,
): RuleDefinition[] {
  const tests = conditions.map(ruleTest);
  const condition = tests.length === 1 ? tests[0] : '(' + tests.join(' and ') + ')';
  return [condition, `$not(${condition})`].map((condition, index) => ({
    name: name + (index ? '-otherwise' : ''),
    config: {
      conditionKind: 'jsonata',
      condition,
      target: targets[effect],
      template: String((index === 0) !== (effect === 'hide-when')),
      runOnFormReady: true,
      ...(editOnly && { runInView: false as const }),
    },
  }));
}

const quoted = /"(?:[^"\\]|\\.)*"/g;
const lookup = /^\$lookup\((.*), ("(?:[^"\\]|\\.)*")\)$/;

function readLookup(source: string): string[] | undefined {
  const path: string[] = [];
  while (source !== 'formData') {
    const match = lookup.exec(source);
    if (!match) return;
    path.unshift(JSON.parse(match[2]));
    source = match[1];
  }
  return path.length ? path : undefined;
}

function conditionParts(condition: string): string[] {
  if (!condition.startsWith('((') || !condition.endsWith('))')) return [condition];
  const parts: string[] = [];
  let depth = 0;
  let start = 1;
  const tokens = /"(?:[^"\\]|\\.)*"|[()]| and /g;
  for (const match of condition.slice(1, -1).matchAll(tokens)) {
    if (match[0] === '(') depth++;
    if (match[0] === ')') depth--;
    if (match[0] === ' and ' && depth === 0) {
      const end = match.index + 1;
      parts.push(condition.slice(start, end));
      start = end + 5;
    }
  }
  return [...parts, condition.slice(start, -1)];
}

function readCondition(
  source: string,
  resolveKind?: (path: string[]) => RuleValueKind | undefined,
): GeneratedRuleCondition | undefined {
  const match = /^\(\$v := (.*?); (.*)\)$/.exec(source);
  if (!match) return;
  // A stored name may itself contain the separator.
  const quotedSource = source.replace(quoted, (value) => ' '.repeat(value.length));
  const end = quotedSource.indexOf('; ', 7);
  const path = readLookup(source.slice(7, end));
  if (!path) return;
  const test = source.slice(end + 2, -1);
  const candidates = [...test.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|\b(?:true|false)\b/gi)].map(
    (match) => JSON.parse(match[0]) as RuleAnswer,
  );
  const resolved = resolveKind?.(path);
  if (resolveKind && !resolved) return;
  for (const kind of resolved ? [resolved] : kinds) {
    for (const comparison of ruleComparisons(kind)) {
      const answerType = kind === 'number' || kind === 'boolean' ? kind : 'string';
      const answers =
        comparison === 'empty' || comparison === 'not-empty'
          ? [undefined]
          : candidates.filter((answer) => typeof answer === answerType);
      for (const answer of answers) {
        const condition = { path, kind, comparison, answer };
        if (ruleTest(condition) === source) return condition;
      }
    }
  }
  return undefined;
}

export function readGeneratedRulePair(
  rules: unknown[],
  index: number,
  resolveKind?: (path: string[]) => RuleValueKind | undefined,
  projected = false,
): { effect: RuleEffect; name: string; conditions: GeneratedRuleCondition[]; editOnly?: true } | undefined {
  const first = object(rules[index]);
  const second = object(rules[index + 1]);
  if (
    typeof first.name !== 'string' ||
    second.name !== first.name + '-otherwise' ||
    rules.some(
      (entry, position) =>
        position !== index &&
        position !== index + 1 &&
        (object(entry).name === first.name || object(entry).name === second.name),
    )
  )
    return;
  const effect = (Object.keys(targets) as RuleEffect[]).find(
    (effect) => first.name === effect || String(first.name).startsWith(effect + '-'),
  );
  if (!effect) return;
  const config = object(first.config);
  if (typeof config.condition !== 'string' || object(second.config).condition !== `$not(${config.condition})`) return;
  const parts = conditionParts(config.condition);
  if (parts.length > 3) return;
  try {
    const conditions = parts.map((part) => readCondition(part, resolveKind));
    if (!conditions.every((condition) => condition !== undefined)) return;
    const editOnly = config.runInView === false;
    const expected = generatedRulePair(effect, first.name, conditions, editOnly);
    const exact = (actual: Record<string, unknown>, expected: RuleDefinition) => {
      const keys = Object.keys(object(expected.config));
      const actualConfig = object(actual.config);
      const clientMarker = projected && actualConfig.hasTemplate === true ? 1 : 0;
      return (
        Object.keys(actual).length === 2 &&
        Object.keys(actualConfig).length === keys.length + clientMarker &&
        keys.every((key) => actualConfig[key] === object(expected.config)[key])
      );
    };
    if (exact(first, expected[0]) && exact(second, expected[1]))
      return { effect, name: first.name, conditions, ...(editOnly && { editOnly: true }) };
  } catch {
    // Rules that cannot be reproduced exactly remain authored rules.
  }
  return undefined;
}

/** Optional validate request for a proposed rule's effective Edit and View projections. */
export interface RuleProjectionPreflight {
  kind: 'rule-projection';
  roles: string[];
  sources: Array<{ path: string[]; kind: RuleValueKind }>;
  target: { edit?: string; view?: string; name: string };
}
