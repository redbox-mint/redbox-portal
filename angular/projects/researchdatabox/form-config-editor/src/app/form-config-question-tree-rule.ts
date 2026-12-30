import type { QuestionTreeQuestionRules } from '@researchdatabox/sails-ng-common';
import { isObject } from './form-config-draft';

type Rule = QuestionTreeQuestionRules;
type Condition = Extract<Rule, { q: string }>;
export type DisplayCondition = Condition | { op: 'any'; q: string; a: string[] };

export const treeOperators = {
  in: 'includes all of',
  notin: 'includes none of',
  only: 'is exactly',
  any: 'includes any of',
} as const;

export function treeAnyCondition(rule: unknown): Extract<DisplayCondition, { op: 'any' }> | undefined {
  if (
    !isObject(rule) ||
    rule['op'] !== 'or' ||
    Object.keys(rule).length !== 2 ||
    !Array.isArray(rule['args']) ||
    !rule['args'].length
  )
    return undefined;
  const args = rule['args'];
  const first = args[0];
  if (!isObject(first) || typeof first['q'] !== 'string') return undefined;
  const q = first['q'];
  if (
    !args.every(
      item =>
        isObject(item) &&
        Object.keys(item).length === 3 &&
        item['op'] === 'in' &&
        item['q'] === q &&
        Array.isArray(item['a']) &&
        item['a'].length === 1 &&
        typeof item['a'][0] === 'string'
    )
  )
    return undefined;
  return { op: 'any', q, a: args.map(item => item.a[0]) };
}

export function compileTreeCondition(condition: DisplayCondition): Rule {
  if (condition.op !== 'any') return condition;
  return { op: 'or', args: condition.a.map(value => ({ op: 'in', q: condition.q, a: [value] })) };
}

export function treeConditionSentence(condition: DisplayCondition, labels: string[]): string {
  const operator =
    (condition.op === 'in' || condition.op === 'any') && labels.length === 1 ? 'includes' : treeOperators[condition.op];
  if (!labels.length) return operator + ' an empty answer set';
  const disjunction = condition.op === 'any' || condition.op === 'notin';
  const list = new Intl.ListFormat('en', { type: disjunction ? 'disjunction' : 'conjunction' });
  const quoted = labels.map(label => '“' + label.trim().replace(/\.+$/, '') + '”');
  return labels.length > 1 && labels.some(label => label.length > 60)
    ? operator + ':\n• ' + quoted.join('\n• ') + '\n'
    : operator + ' ' + list.format(quoted);
}

export function endTreeSentence(text: string): string {
  return /[.!?…\n]$/.test(text) ? text : text + '.';
}

export function followUpRule(q: string, a: string[]): Rule {
  return compileTreeCondition({ op: a.length > 1 ? 'any' : 'in', q, a });
}

/** Only compile structured edits. Untouched and Advanced rules retain their authored shape. */
export function compileEditedRule(rule: Rule): Rule | undefined {
  if ('q' in rule) return rule.q && rule.a.length ? rule : undefined;
  if (!('args' in rule)) return rule;
  if (!rule.args.length) return undefined;
  const args: Rule[] = [];
  for (const child of rule.args) {
    const complete = compileEditedRule(child);
    if (!complete) return undefined;
    args.push(complete);
  }
  return args.length === 1 ? args[0] : { ...rule, args };
}
