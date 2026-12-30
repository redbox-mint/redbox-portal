import { jsonataCompile, QuestionTreeOutcomeInfoKey } from '@researchdatabox/sails-ng-common';
import {
  draftText,
  flatten,
  isObject,
  outline,
  readPointer,
  type Definition,
  type Draft,
  type Node,
} from './form-config-draft';
import { trimAnswer, visibleStoredValue, type TreeConfig } from './form-config-question-tree-edit';
import { treeValidatorLabel } from './form-config-question-tree-validator-label';

export interface TreeReferenceChange {
  oldValue: string;
  newValue?: string;
  kind?: 'outcome' | 'tag' | 'answer';
  question?: string;
  trimCollision?: boolean;
  group?: string;
}

export interface TreeReference {
  pointer: string;
  label: string;
  validator?: number;
  current: Record<string, unknown>;
  updated?: Record<string, unknown>;
  warning: boolean;
  deleted: boolean;
  answer?: boolean;
  manualKeys?: string[];
  previews?: string[];
}

export type TreeReferenceAction = 'update' | 'remove' | 'keep';

interface Span {
  start: number;
  end: number;
  replacement: string;
}

function hasTerm(source: string, term: string): boolean {
  return [...source.matchAll(/`([^`]*)`|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([\w-]+)/g)].some(match =>
    match.slice(1).includes(term)
  );
}

function nameStart(source: string, step: Record<string, unknown>): number | undefined {
  if (typeof step['position'] !== 'number' || typeof step['value'] !== 'string') return undefined;
  const end = step['position'];
  const value = step['value'];
  if (source.slice(end - value.length - 2, end) === '`' + value + '`') return end - value.length - 2;
  if (source.slice(end - value.length, end) === value) return end - value.length;
  return undefined;
}

function pathNames(node: unknown): string[] {
  if (!isObject(node) || node['type'] !== 'path' || !Array.isArray(node['steps'])) return [];
  return node['steps'].map(step =>
    isObject(step) && typeof step['value'] === 'string' && ['name', 'variable'].includes(String(step['type']))
      ? step['value']
      : '?'
  );
}

/** JSONata gives the end offset in source units, but the value is decoded. */
function literalSpan(source: string, literal: Record<string, unknown>, value: string): Span | undefined {
  const end = literal['position'];
  if (typeof end !== 'number') return;
  const quote = source[end - 1];
  if (quote !== '"' && quote !== "'") return;
  for (let start = end - 2; start >= 0; start--) {
    if (source[start] !== quote) continue;
    let before = start - 1;
    while (source[before] === '\\') before--;
    if ((start - before) % 2 === 0) continue;
    try {
      const token = jsonataCompile(source.slice(start, end)).ast();
      if (token.type === 'string' && token.value === literal['value']) {
        return { start, end, replacement: JSON.stringify(value) };
      }
    } catch {
      return;
    }
    return;
  }
  return;
}

interface AnswerSource {
  question: string;
  trimmed: boolean;
}
type Aliases = Map<string, AnswerSource>;

/** Follow only a direct field read and the wrappers used by the JCU suggestions. */
function answerSource(node: unknown, field: string, aliases: Aliases): AnswerSource | undefined {
  if (!isObject(node) || node['predicate'] || node['group'] || node['stages']) return;
  if (node['type'] === 'variable') return aliases.get(String(node['value']));
  const names = pathNames(node);
  if (names.length) {
    const steps = node['steps'] as Record<string, unknown>[];
    if (steps.some(step => step['stages'] || step['predicate'] || step['group'])) return;
    if (names.length === 3 && ['', 'formData', 'record', 'metadata', 'editorData'].includes(names[0])) names.shift();
    if (names.length === 2 && names[0] === field && steps.at(-1)?.['type'] === 'name')
      return { question: names[1], trimmed: false };
  }
  const procedure = node['procedure'];
  const args = node['arguments'];
  if (
    node['type'] === 'function' &&
    isObject(procedure) &&
    procedure['type'] === 'variable' &&
    ['trim', 'string'].includes(String(procedure['value'])) &&
    Array.isArray(args) &&
    args.length === 1
  ) {
    const input = answerSource(args[0], field, aliases);
    return input && { ...input, trimmed: input.trimmed || procedure['value'] === 'trim' };
  }
  const fallback = node['else'];
  if (
    node['type'] === 'condition' &&
    isObject(fallback) &&
    fallback['type'] === 'string' &&
    fallback['value'] === '' &&
    JSON.stringify(node['condition']) === JSON.stringify(node['then'])
  )
    return answerSource(node['then'], field, aliases);
  return;
}

function answerComparisons(
  source: string,
  ast: unknown,
  field: string,
  change: TreeReferenceChange,
  spans: Map<number, Span>
): {
  matched: boolean;
  warning: boolean;
} {
  let matched = false;
  let uncertain = false;
  const normalized = trimAnswer(change.oldValue);
  function visit(node: unknown, aliases: Aliases): void {
    if (Array.isArray(node)) {
      node.forEach(child => visit(child, aliases));
      return;
    }
    if (!isObject(node)) return;
    if (node['type'] === 'block' && Array.isArray(node['expressions'])) {
      const scope = new Map(aliases);
      for (const expression of node['expressions']) {
        visit(expression, scope);
        if (expression.type !== 'bind') continue;
        const question = answerSource(expression.rhs, field, scope);
        if (question) scope.set(expression.lhs.value, question);
        else scope.delete(expression.lhs.value);
      }
      return;
    }
    if (node['type'] === 'binary' && ['=', '!='].includes(String(node['value']))) {
      for (const [operand, literal] of [
        [node['lhs'], node['rhs']],
        [node['rhs'], node['lhs']],
      ]) {
        if (!isObject(literal) || literal['type'] !== 'string') continue;
        const read = answerSource(operand, field, aliases);
        if (literal['value'] !== change.oldValue && !(read?.trimmed && literal['value'] === normalized)) continue;
        if (!read) uncertain = true;
        else if (read.question === change.question) {
          matched = true;
          if (change.newValue !== undefined) {
            const span = literalSpan(source, literal, change.newValue);
            if (
              !span ||
              (read.trimmed &&
                (change.trimCollision ||
                  normalized !== change.oldValue ||
                  trimAnswer(change.newValue) !== change.newValue))
            )
              uncertain = true;
            else spans.set(span.end, span);
          }
        }
        visit(operand, aliases);
        return;
      }
    }
    if (node['type'] === 'string' && node['value'] === change.oldValue) uncertain = true;
    if (node['type'] === 'lambda') aliases = new Map();
    Object.values(node).forEach(child => visit(child, aliases));
  }
  visit(ast, new Map());
  return { matched: matched || uncertain, warning: uncertain };
}

/** Rewrite only parsed access paths rooted at this field and explicit comparisons of its stored values. */
export function rewriteTreeExpression(
  source: string,
  field: string,
  changes: readonly TreeReferenceChange[]
): { value: string; warning: boolean; matched: boolean; answer?: boolean; deleted?: boolean; previews?: string[] } {
  const relevant = changes.filter(change =>
    change.kind === 'answer'
      ? hasTerm(source, field) && hasTerm(source, change.question!)
      : hasTerm(source, change.oldValue) && (!change.kind || hasTerm(source, QuestionTreeOutcomeInfoKey))
  );
  const answers = relevant.filter(change => change.kind === 'answer');
  const others = relevant.filter(change => change.kind !== 'answer');
  if (!relevant.length) return { value: source, warning: false, matched: false };
  let ast: unknown;
  try {
    ast = jsonataCompile(source).ast();
  } catch {
    return {
      value: source,
      warning: true,
      matched: true,
      answer: !!answers.length,
      deleted: answers.some(change => change.newValue === undefined),
    };
  }
  const spans = new Map<number, Span>();
  let answer = false;
  let deleted = false;
  let uncertain = false;
  for (const change of answers) {
    const result = answerComparisons(source, ast, field, change, spans);
    if (!result.matched) continue;
    answer = true;
    deleted ||= change.newValue === undefined;
    uncertain ||= result.warning;
  }
  const used = new Map<TreeReferenceChange, Set<number>>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isObject(node)) return;
    const names = pathNames(node);
    for (const change of others) {
      if (
        !change.kind &&
        names.length === 3 &&
        ['', 'formData', 'record', 'metadata', 'editorData'].includes(names[0]) &&
        names[1] === field &&
        names[2] === change.oldValue
      ) {
        const steps = node['steps'] as Record<string, unknown>[];
        if (steps.some(step => step['stages'] || step['predicate'] || step['group'])) continue;
        const start = nameStart(source, steps[2]);
        const end = steps[2]['position'];
        if (start === undefined || typeof end !== 'number') continue;
        if (change.newValue !== undefined) {
          if (change.newValue.includes('`')) continue;
          spans.set(end, { start, end, replacement: '`' + change.newValue + '`' });
        }
        (used.get(change) ?? used.set(change, new Set()).get(change)!).add(end);
      }
      if (
        !change.kind ||
        node['type'] !== 'binary' ||
        !['=', '!='].includes(String(node['value'])) ||
        change.newValue === undefined
      )
        continue;
      for (const [path, literal] of [
        [node['lhs'], node['rhs']],
        [node['rhs'], node['lhs']],
      ]) {
        const names = pathNames(path);
        if (
          !isObject(literal) ||
          literal['type'] !== 'string' ||
          literal['value'] !== change.oldValue ||
          typeof literal['position'] !== 'number' ||
          names.at(-1) !== 'value'
        )
          continue;
        const expected = change.kind === 'outcome' ? 'outcome' : change.group;
        const container = change.kind === 'outcome' ? QuestionTreeOutcomeInfoKey : 'meta';
        if (
          names.at(-2) !== expected ||
          names.at(-3) !== container ||
          !names.some((part, index) => part === field && names[index + 1] === QuestionTreeOutcomeInfoKey)
        )
          continue;
        const end = literal['position'];
        const quote = source[end - 1];
        const raw = source.slice(end - change.oldValue.length - 2, end);
        if ((quote !== '"' && quote !== "'") || raw !== quote + change.oldValue + quote) continue;
        spans.set(end, { start: end - raw.length, end, replacement: JSON.stringify(change.newValue) });
        (used.get(change) ?? used.set(change, new Set()).get(change)!).add(end);
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(ast);
  const warning =
    uncertain ||
    others.some(change =>
      [...source.matchAll(/`([^`]*)`|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([\w-]+)/g)].some(
        match => match.slice(1).includes(change.oldValue) && !used.get(change)?.has(match.index + match[0].length)
      )
    );
  let value = source;
  for (const { start, end, replacement } of [...spans.values()].sort((a, b) => b.start - a.start)) {
    value = value.slice(0, start) + replacement + value.slice(end);
  }
  if (value !== source) {
    try {
      jsonataCompile(value);
    } catch {
      return {
        value: source,
        warning: true,
        matched: true,
        answer: !!answers.length,
        deleted: answers.some(change => change.newValue === undefined),
      };
    }
  }
  const previews = [...spans.values()].map(
    ({ start, end, replacement }) =>
      source.slice(start, end) +
      ' → ' +
      (replacement.startsWith('"') ? JSON.stringify(visibleStoredValue(JSON.parse(replacement))) : replacement)
  );
  return { value, warning, matched: answer || !!others.length, answer, deleted, previews };
}

function referenceSettings(item: Record<string, unknown>, field: string, changes: readonly TreeReferenceChange[]) {
  const updated = { ...item };
  const config = isObject(item['config']) ? item['config'] : {};
  let nextConfig = config;
  const manualKeys: string[] = [];
  const previews: string[] = [];
  let answer = false;
  let warning = false;
  let matched = false;
  let deleted = false;
  for (const key of ['expression', 'condition', 'template']) {
    const value = config[key];
    if (typeof value !== 'string') continue;
    const patch = rewriteTreeExpression(value, field, changes);
    if (!patch.matched) continue;
    matched = true;
    const questionDeleted = changes.some(
      change => !change.kind && change.newValue === undefined && hasTerm(value, change.oldValue)
    );
    if (questionDeleted) deleted = true;
    if (patch.previews) previews.push(...patch.previews);
    if (patch.warning) warning = true;
    if (patch.answer) {
      answer = true;
      deleted ||= !!patch.deleted;
    }
    if (questionDeleted || (patch.answer && (patch.warning || patch.deleted))) manualKeys.push(key);
    if (patch.value !== value) nextConfig = { ...nextConfig, [key]: patch.value };
  }
  if (nextConfig !== config) updated['config'] = nextConfig;
  const target = isObject(item['targetField']) ? item['targetField'] : undefined;
  const path = target?.['dataModel'];
  if (Array.isArray(path) && path.at(-2) === field) {
    const change = changes.find(change => !change.kind && change.oldValue === path.at(-1));
    if (change) {
      matched = true;
      if (change.newValue === undefined) deleted = true;
      else updated['targetField'] = { ...target, dataModel: [...path.slice(0, -1), change.newValue] };
    }
  }
  return {
    updated: nextConfig !== config || updated['targetField'] !== item['targetField'] ? updated : undefined,
    warning,
    matched,
    deleted,
    answer,
    manualKeys,
    previews,
  };
}

export function treeReferences(
  draft: Draft,
  node: Node,
  changes: readonly TreeReferenceChange[],
  label: (node: Node) => string,
  translate: (key: string, fallback: string) => string = (_, fallback) => fallback
): TreeReference[] {
  if (!changes.length || !node.definition.name) return [];
  const field = node.definition.name;
  const validators = (Array.isArray(draft.validators) ? draft.validators : []).flatMap(
    (item, index): TreeReference[] => {
      if (!isObject(item)) return [];
      const { matched, ...change } = referenceSettings(item, field, changes);
      return matched
        ? [
            {
              ...change,
              validator: index,
              pointer: '/validators/' + index,
              label: treeValidatorLabel(item, index, translate),
              current: item,
            },
          ]
        : [];
    }
  );
  const bindings = flatten(outline(draft.componentDefinitions)).flatMap(binding =>
    (binding.definition.expressions ?? []).flatMap((item, index): TreeReference[] => {
      if (!isObject(item)) return [];
      const { matched, ...change } = referenceSettings(item, field, changes);
      return matched
        ? [
            {
              ...change,
              pointer: binding.pointer + '/expressions/' + index,
              label: label(binding) + ' · ' + draftText(item['name'] || 'Expression'),
              current: item,
            },
          ]
        : [];
    })
  );
  return [...validators, ...bindings];
}

export function requiresTreeReferenceChoice(reference: TreeReference): boolean {
  return reference.deleted || (!!reference.answer && reference.warning);
}

export function defaultTreeReferenceAction(reference: TreeReference): TreeReferenceAction | undefined {
  if (requiresTreeReferenceChoice(reference)) return undefined;
  return reference.updated && !reference.deleted ? 'update' : 'keep';
}

/** Install the tree and recognised reference edits together; return a single inverse for Undo. */
export function applyTreeConfiguration(
  draft: Draft,
  definition: Definition,
  configuration: TreeConfig,
  references: readonly TreeReference[],
  actions: ReadonlyMap<string, TreeReferenceAction>
): () => void {
  if (
    references.some(
      reference =>
        requiresTreeReferenceChoice(reference) &&
        !['keep', 'remove'].some(action => action === actions.get(reference.pointer)) &&
        !(reference.manualKeys?.length && reference.updated && actions.get(reference.pointer) === 'update')
    )
  ) {
    throw new Error('Choose Remove check or Keep check for each affected validator.');
  }
  const originalConfig = definition.component.config;
  const originalValidators = draft.validators;
  const inverse: Array<() => void> = [];
  const editedValidators = new Map<number, Record<string, unknown> | undefined>();
  for (const reference of [...references].reverse()) {
    const action = actions.get(reference.pointer) ?? defaultTreeReferenceAction(reference);
    if (!action || action === 'keep' || (action === 'update' && !reference.updated)) continue;
    if (reference.validator !== undefined) {
      editedValidators.set(reference.validator, action === 'remove' ? undefined : reference.updated);
    } else {
      const cut = reference.pointer.lastIndexOf('/');
      const target = readPointer(draft, reference.pointer.slice(0, cut));
      const position = Number(reference.pointer.slice(cut + 1));
      if (!Array.isArray(target) || !isObject(target[position])) continue;
      const original = target[position];
      if (action === 'remove') {
        target.splice(position, 1);
        inverse.unshift(() => target.splice(position, 0, original));
      } else {
        target[position] = structuredClone(reference.updated);
        inverse.unshift(() => {
          target[position] = original;
        });
      }
    }
  }
  if (editedValidators.size && Array.isArray(originalValidators)) {
    draft.validators = originalValidators.flatMap((item, index) => {
      if (!editedValidators.has(index)) return [item];
      const next = editedValidators.get(index);
      return next ? [structuredClone(next)] : [];
    });
  }
  definition.component.config = structuredClone(configuration);
  return () => {
    definition.component.config = originalConfig;
    if (editedValidators.size) draft.validators = originalValidators;
    inverse.forEach(restore => restore());
  };
}

export function manualReferenceUpdate(
  reference: TreeReference,
  values: Record<string, string>
): TreeReference | undefined {
  const base = reference.updated ?? reference.current;
  if (!isObject(base['config'])) return;
  const config = { ...base['config'] };
  for (const key of reference.manualKeys ?? []) {
    const value = values[key];
    if (!value?.trim() || value === config[key]) return;
    try {
      jsonataCompile(value);
    } catch {
      return;
    }
    config[key] = value;
  }
  return { ...reference, updated: { ...base, config } };
}
