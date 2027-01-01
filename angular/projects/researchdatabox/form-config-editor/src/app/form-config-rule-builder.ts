import {
  formVisibilityBinding,
  formVisibilityRules,
  generatedRulePair,
  readGeneratedRulePair,
  ruleLookup,
  ruleValueKind,
  type GeneratedRuleCondition,
  type RuleAnswer,
  type RuleComparison,
  type RuleEffect,
  type RuleValueKind,
} from '@researchdatabox/sails-ng-common';
import { flatten, isObject, json, type Definition, type Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import type { FormConfigRuleChoices } from './form-config-rule-choices';

export const effects: Array<{ value: RuleEffect; label: string }> = [
  { value: 'show-when', label: 'Show when' },
  { value: 'hide-when', label: 'Hide when' },
  { value: 'read-only-when', label: 'Read-only when' },
];

export const comparisons = {
  is: 'Is',
  'is-not': 'Is not',
  includes: 'Includes',
  empty: 'Is empty',
  'not-empty': 'Is not empty',
  before: 'Is before',
  after: 'Is after',
} as const;

export function conditionDescription(
  label: string,
  comparison: RuleComparison,
  answer?: RuleAnswer,
  choiceLabel?: string
): string {
  const phrase = label + ' ' + comparisons[comparison].toLowerCase();
  if (answer === undefined) return phrase;
  const display = choiceLabel ?? (typeof answer === 'string' ? '“' + answer + '”' : String(answer));
  return phrase + ' ' + display;
}

export type GeneratedPair = NonNullable<ReturnType<typeof recognisePair>>;

export function generatedRuleSummary(
  pair: GeneratedPair,
  target: Node,
  editor: Pick<
    FormConfigEditorComponent,
    | 'allNodes'
    | 'mode'
    | 'role'
    | 'additionalRoles'
    | 'arrangementLabel'
    | 'catalog'
    | 'choiceOptions'
    | 'choiceLabel'
    | 'choiceStoredCode'
  >,
  choices: FormConfigRuleChoices
): string {
  return ruleSentence(pair.effect, describeConditions(pair.conditions, target, editor, choices));
}

export function ruleSentence(effect: RuleEffect, conditions: string): string {
  const otherwise =
    effect === 'show-when'
      ? 'hide this field'
      : effect === 'hide-when'
        ? 'show this field'
        : 'restore the field’s usual editing settings';
  return effects.find(option => option.value === effect)!.label + ' ' + conditions + '. Otherwise, ' + otherwise + '.';
}

export function describeConditions(
  conditions: Pick<GeneratedRuleCondition, 'path' | 'comparison' | 'answer'>[],
  target: Node,
  editor: Parameters<typeof generatedRuleSummary>[2],
  choices: FormConfigRuleChoices
): string {
  const modes = mountedModes(target);
  const mode = modes.includes(editor.mode) ? editor.mode : (modes[0] ?? editor.mode);
  const roles = [editor.role, ...editor.additionalRoles].filter(Boolean);
  return conditions
    .map(condition => {
      const source = ruleSource(editor.allNodes, condition.path, mode, roles);
      const definition = source?.definition;
      const choice = choices
        .choices(definition, editor, condition.answer)
        .find(option => option.code === condition.answer);
      const loading = definition && choices.vocabularyChoices(definition, editor) === 'loading';
      return conditionDescription(
        source ? editor.arrangementLabel(source) : (condition.path.at(-1) ?? 'Missing field'),
        condition.comparison,
        condition.answer,
        choice?.label ?? (loading ? 'the saved choice' : undefined)
      );
    })
    .join(' and ');
}

export function lineage(node: Node): Definition[] {
  const path: Definition[] = [];
  for (let entry: Node | undefined = node; entry; entry = entry.parent) path.unshift(entry.definition);
  return path;
}

export function permitted(node: Node, mode: string, roles: string[]): boolean {
  return lineage(node).every(definition => {
    const policy = formVisibilityRules(definition, false);
    return (
      !policy.denyModes.includes(mode) &&
      !roles.some(role => policy.denyRoles.includes(role)) &&
      (!policy.allowRoles.length || roles.some(role => policy.allowRoles.includes(role)))
    );
  });
}

export function mountedModes(node: Node): Array<'edit' | 'view'> {
  return (['edit', 'view'] as const).filter(mode =>
    lineage(node).every(definition => !formVisibilityRules(definition, false).denyModes.includes(mode))
  );
}

export function answerPath(node: Node): string[] | undefined {
  const model = node.definition.model ?? (ruleValueKind(node.definition) ? true : undefined);
  if (node.pointer.includes('/elementTemplate') || !model) return;
  const binding = formVisibilityBinding({ ...node.definition, model }, lineage(node).slice(0, -1));
  const path = binding && (JSON.parse(binding.key) as unknown[]);
  return path && path.length && path.every(segment => typeof segment === 'string') ? path : undefined;
}

export function samePath(node: Node, path: string[]): boolean {
  return json(answerPath(node)) === json(path);
}

export function ruleSource(nodes: Node[], path: string[], mode: string, roles: string[]): Node | undefined {
  const sources = nodes.filter(node => samePath(node, path));
  return sources.find(node => permitted(node, mode, roles)) ?? sources[0];
}

export function recognisePair(node: Node, nodes: Node[], index: number) {
  const targetModes = mountedModes(node);
  const rules = node.definition.expressions ?? [];
  // The exact canonical structure still identifies a pair after its source disappears.
  return (
    readGeneratedRulePair(rules, index, path => {
      const sources = nodes.filter(
        other => other !== node && samePath(other, path) && mountedModes(other).some(mode => targetModes.includes(mode))
      );
      const kinds = new Set(sources.map(other => ruleValueKind(other.definition)));
      if (
        kinds.size === 1 &&
        targetModes.some(mode => sources.filter(other => mountedModes(other).includes(mode)).length === 1)
      )
        return [...kinds][0];
      return undefined;
    }) ?? readGeneratedRulePair(rules, index)
  );
}

export function targetOf(rule: unknown): unknown {
  return isObject(rule) && isObject(rule['config']) ? rule['config']['target'] : undefined;
}

const visibilityWriters = ['field.visible', 'layout.visible', 'component.visible'];
const readonlyWriters = ['field.readonly', 'component.readonly', 'layout.readonly', 'model.readonly'];

export function writesTo(rule: unknown, effect: RuleEffect | 'calculate'): boolean {
  const target = targetOf(rule);
  return effect === 'calculate'
    ? target === 'model.value'
    : (effect === 'read-only-when' ? readonlyWriters : visibilityWriters).some(item => target === item);
}

export function ruleName(rules: unknown[], base: string, paired: boolean): string {
  const taken = new Set(rules.map(rule => (isObject(rule) ? rule['name'] : undefined)));
  let name = base;
  for (let suffix = 2; taken.has(name) || (paired && taken.has(name + '-otherwise')); suffix++) {
    name = base + '-' + suffix;
  }
  return name;
}

export function nameSlug(label: string): string {
  return label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

export interface RulePlan {
  node: Node;
  replace?: number;
  remove: number[];
}

export function applyPlan(plan: RulePlan, rules: Record<string, unknown>[], width: number): Record<string, unknown>[] {
  const before = plan.node.definition.expressions ?? [];
  const next = before.flatMap((rule, index) => {
    if (index === plan.replace) return rules;
    if (plan.remove.includes(index) || (width === 2 && index === (plan.replace ?? -2) + 1)) return [];
    return [rule];
  });
  return plan.replace === undefined ? [...next, ...rules] : next;
}

export function sourceShape(nodes: Node[], path: string[], mode: string, roles: string[]): RuleValueKind | undefined {
  const sources = nodes.filter(other => samePath(other, path) && permitted(other, mode, roles));
  return sources.length === 1 ? ruleValueKind(sources[0].definition) : undefined;
}

export function makePair(
  effect: RuleEffect,
  name: string,
  conditions: GeneratedRuleCondition[],
  editOnly = false
): Record<string, unknown>[] {
  return generatedRulePair(effect, name, conditions, editOnly).map(rule => ({ ...rule }));
}

export function calculatedWriter(rule: unknown): boolean {
  if (targetOf(rule) !== 'model.value' || !isObject(rule) || !isObject(rule['config'])) return false;
  const config = rule['config'];
  return (
    typeof config['template'] === 'string' &&
    config['condition'] == null &&
    config['runOnFormReady'] !== false &&
    !config['operation']
  );
}

/** Follow statically known data/event dependencies of value writers only. */
export function hasCalculationCycle(nodes: Node[], uses: Record<string, string[]>, target: string): boolean {
  const fields = new Map(flatten(nodes).map(node => [node.pointer, node.definition]));
  const graph = new Map<string, Set<string>>();
  for (const [source, readers] of Object.entries(uses)) {
    for (const reader of readers) {
      const [owner, index] = reader.split('/expressions/');
      const rule = fields.get(owner)?.expressions?.[Number(index)];
      if (targetOf(rule) !== 'model.value') continue;
      const edges = graph.get(owner) ?? new Set<string>();
      edges.add(source);
      graph.set(owner, edges);
    }
  }
  const visited = new Set<string>();
  const reachesTarget = (source: string): boolean => {
    if (source === target) return true;
    if (visited.has(source)) return false;
    visited.add(source);
    return [...(graph.get(source) ?? [])].some(reachesTarget);
  };
  return [...(graph.get(target) ?? [])].some(reachesTarget);
}

export function calculationFormula(path: string[], starter: 'reference' | 'trim'): string {
  const token = ruleLookup(path);
  return starter === 'reference' ? token : `($v := ${token}; $type($v) = "string" ? $trim($v) : "")`;
}

export function calculationStarter(
  rule: unknown,
  paths: string[][]
): { path: string[]; starter: 'reference' | 'trim' } | undefined {
  if (!calculatedWriter(rule) || !isObject(rule) || !isObject(rule['config'])) return;
  const config = rule['config'];
  if (Object.keys(config).length !== 3 || config['runOnFormReady'] !== true) return;
  for (const path of paths) {
    for (const starter of ['reference', 'trim'] as const) {
      if (config['template'] === calculationFormula(path, starter)) return { path, starter };
    }
  }
  return undefined;
}
