import type { GeneratedRuleCondition } from '@researchdatabox/sails-ng-common';
import { RecordMetadataFetchExpressionOperation } from '@researchdatabox/sails-ng-common';
import { isObject, type Node } from './form-config-draft';
import { answerPath, conditionDescription } from './form-config-rule-builder';
import type { FormConfigEditorComponent } from './form-config-editor.component';

export interface RuleSummary {
  lead: string;
  source?: string;
  end?: string;
}

const targetNames: Record<string, string> = {
  'field.visible': 'Visibility',
  'field.readonly': 'Read-only',
  'field.disabled': 'Disable the field',
  'model.value': 'Field value',
  'model.disabled': 'Disable the answer',
  'form.enabledValidationGroups': 'Active validation groups',
};
const resultSummaries: Record<string, string> = {
  'field.visible': 'Show or hide',
  'layout.visible': 'Show or hide',
  'component.visible': 'Show or hide',
  'field.readonly': 'Change read-only access for',
  'layout.readonly': 'Change read-only access for',
  'component.readonly': 'Change read-only access for',
  'model.readonly': 'Change read-only access for',
  'model.value': 'Update the answer for',
  'field.disabled': 'Enable or disable',
  'model.disabled': 'Enable or disable the answer for',
};
const propertyNames: Record<string, string> = {
  readonly: 'Read-only',
  visible: 'Visible',
  options: 'Options',
  treeData: 'Tree choices',
};

export type Rule = Record<string, unknown> & { name: string; config: Record<string, unknown> };

export function isRule(value: unknown): value is Rule {
  return isObject(value) && typeof value['name'] === 'string' && isObject(value['config']);
}

export function ruleEditError(rule: unknown, siblings: readonly unknown[], index: number): string {
  if (!isRule(rule) || !rule.name.trim()) return 'Enter a rule object with a name and configuration.';
  if (siblings.some((other, position) => position !== index && isRule(other) && other.name === rule.name))
    return 'Choose a unique rule name for this field.';
  const { target, template, operation, condition, conditionKind, runOnFormReady } = rule.config;
  if ((typeof template !== 'string' || !template.trim()) && (typeof operation !== 'string' || !operation.trim()))
    return 'Provide a JSONata template or a registered operation.';
  if ([target, template, operation, condition, conditionKind].some(value => value != null && typeof value !== 'string'))
    return 'Target, condition, template and operation must be text.';
  if (runOnFormReady !== undefined && typeof runOnFormReady !== 'boolean')
    return 'Run when the form opens must be true or false.';
  return '';
}

export function parseRawRule(text: string): unknown {
  const result: unknown = JSON.parse(text);
  // JSON.parse already validates the grammar. A string followed by a colon is
  // an object key, and each object gets its own set, including objects in arrays.
  const keys: Set<string>[] = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/gs)) {
    if (match[0] === '{') keys.push(new Set());
    else if (match[0] === '}') keys.pop();
    else if (match[0].endsWith(':')) {
      const key: string = JSON.parse(match[0].slice(0, -1));
      const current = keys.at(-1)!;
      if (current.has(key)) throw new SyntaxError(`Duplicate key “${key}”.`);
      current.add(key);
    }
  }
  return result;
}

export function ruleDataReference(path: string[]): string {
  return path.reduce((expression, key) => {
    if (key.includes('`')) return `$lookup(${expression}, ${JSON.stringify(key)})`;
    return expression + '.' + (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : '`' + key + '`');
  }, 'formData');
}

export function targetName(target: string): string {
  if (!target) return 'No target';
  const [layer, property] = target.split('.', 2);
  if (property && (layer === 'layout' || layer === 'component'))
    return (layer === 'layout' ? 'Layout' : 'Component') + ' · ' + propertyName(property);
  return targetNames[target] ?? target;
}

export function propertyName(property: string): string {
  return (
    propertyNames[property] ??
    property.replace(/^[a-z]|[A-Z]/g, (part, offset: number) =>
      offset ? ' ' + part.toLowerCase() : part.toUpperCase()
    )
  );
}

type LegacyPredicate = { path: string[]; comparison: 'is' | 'is-not' | 'includes'; answer: string | number | boolean };

export function legacyPredicates(source: unknown): LegacyPredicate[] {
  if (typeof source !== 'string') return [];
  const inner = source.trim();
  const formula = inner.startsWith('$not(') && inner.endsWith(')') ? inner.slice(5, -1) : inner;
  const quoted = /"(?:[^"\\]|\\.)*"/.source;
  const literal = `(?:${quoted}|true|false|-?\\d+(?:\\.\\d+)?)`;
  const path = 'formData(?:\\.(?:[A-Za-z_][A-Za-z_0-9]*|`[^`]+`))+';
  const atom = new RegExp(
    `\\s*(?:(${path})\\s*(!?=)\\s*(${literal})|(${literal})\\s+in\\s+(${path}))\\s*(?:(and)\\s+|$)`,
    'y'
  );
  const result: LegacyPredicate[] = [];
  let end = 0;
  while (end < formula.length) {
    const match = atom.exec(formula);
    if (!match) return [];
    const [, lhs, operator, rhs, member, collection, conjunction] = match;
    const segments = [
      ...(lhs ?? collection).slice('formData'.length).matchAll(/\.(?:`([^`]+)`|([A-Za-z_][A-Za-z_0-9]*))/g),
    ].map(part => part[1] ?? part[2]);
    let answer: LegacyPredicate['answer'];
    try {
      answer = JSON.parse(rhs ?? member);
    } catch {
      return [];
    }
    result.push({
      path: segments,
      comparison: collection ? 'includes' : operator === '!=' ? 'is-not' : 'is',
      answer,
    });
    end = atom.lastIndex;
    if (conjunction && end === formula.length) return [];
  }
  return result;
}

export function describeLegacyPredicate(
  predicate: Pick<GeneratedRuleCondition, 'path' | 'comparison' | 'answer'>,
  editor: Pick<FormConfigEditorComponent, 'allNodes' | 'arrangementLabel'>
): string {
  const source = editor.allNodes.find(node => JSON.stringify(answerPath(node)) === JSON.stringify(predicate.path));
  const answer =
    typeof predicate.answer === 'string' && /^(?:yes|no|other)$/.test(predicate.answer)
      ? predicate.answer[0].toUpperCase() + predicate.answer.slice(1)
      : undefined;
  return conditionDescription(
    source ? editor.arrangementLabel(source) : 'Missing field',
    predicate.comparison,
    predicate.answer,
    answer
  );
}

export function legacyRulePredicates(rule: unknown): LegacyPredicate[] {
  if (!isRule(rule)) return [];
  const { target, template, condition, conditionKind } = rule.config;
  if (conditionKind === 'jsonata') return legacyPredicates(condition);
  return typeof target === 'string' && /^(?:field|layout|component)\.(?:visible|disabled|readonly)$/.test(target)
    ? legacyPredicates(template)
    : [];
}

export function authoredRuleSummary(
  rule: unknown,
  editor: Pick<FormConfigEditorComponent, 'allNodes' | 'arrangementLabel' | 'rules'>,
  owner?: Node
): RuleSummary {
  if (!isRule(rule)) return { lead: 'Inspect the authored rule in Raw JSON' };
  const { target, condition, conditionKind, operation } = rule.config;
  const subject = owner ? '“' + editor.arrangementLabel(owner) + '”' : 'this field';
  const lead =
    target === 'form.enabledValidationGroups'
      ? 'Change the active validation groups'
      : operation === RecordMetadataFetchExpressionOperation && !target
        ? 'Fetch record metadata'
        : typeof target === 'string' && target
          ? resultSummaries[target]
            ? resultSummaries[target] + ' ' + subject
            : 'Update ' +
              (targetName(target) === target ? 'a property' : targetName(target).toLowerCase()) +
              ' on ' +
              subject
          : 'Run a rule on ' + subject;
  const predicates = legacyRulePredicates(rule);
  if (predicates.length) {
    const templateSetsState = conditionKind !== 'jsonata';
    const formula = templateSetsState ? rule.config['template'] : condition;
    const matches = predicates.map(predicate => describeLegacyPredicate(predicate, editor)).join(' and ');
    const negative = typeof formula === 'string' && formula.trim().startsWith('$not(');
    if (
      templateSetsState &&
      typeof target === 'string' &&
      (target.endsWith('.visible') || target.endsWith('.disabled'))
    ) {
      const state = target.endsWith('.visible') ? ['Show', 'Hide'] : ['Disable', 'Enable'];
      if (negative) state.reverse();
      return { lead: `${state[0]} ${subject} when ${matches}. Otherwise, ${state[1].toLowerCase()} it.` };
    }
    return { lead: lead + ' when ' + (negative ? 'these conditions fail: ' : '') + matches };
  }
  if (typeof condition !== 'string') return { lead: lead + ' when the form opens or an eligible event occurs' };
  const afterOpening = rule.config['runOnFormReady'] === false ? ' (after opening)' : '';
  if (!conditionKind || conditionKind === 'jsonpointer') {
    const [trigger, event] = condition.split('::');
    const source = Object.entries(editor.rules?.sources ?? {}).find(
      ([, path]) => path.event === trigger || path.layout === trigger
    )?.[0];
    const from = editor.allNodes.find(node => node.pointer === source);
    if (!from) return { lead: lead + ' when the event trigger matches' + afterOpening };
    const end =
      event === 'field.value.changed'
        ? ' changes'
        : event === 'field.ui-attribute.changed'
          ? ' changes appearance'
          : event === 'field.item.selected'
            ? ' has an item selected'
            : ' emits an event';
    return { lead: lead + ' when ', source: editor.arrangementLabel(from), end: end + afterOpening };
  }
  const kind = conditionKind === 'jsonata_query' ? 'form query' : 'data condition';
  return { lead: lead + ' when a ' + kind + ' matches' + afterOpening };
}
