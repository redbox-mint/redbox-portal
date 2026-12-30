import { configText } from './config-text.js';
import {
  FormBehaviourActionType,
  FormBehaviourProcessorType,
  checkboxTreeStoredCode,
  ruleValueKind,
  type RuleValueKind,
} from '@researchdatabox/sails-ng-common';
import { formObject, walkFormConfig, type FormConfigFinding } from './FormConfigLint.js';
import { isRuleDataCondition, ruleDataReferences, type FormRuleIndex } from './FormConfigRules.js';

type Row = Record<string, unknown>;
type Relation = 'Starts here' | 'Reads answer' | 'Fills answer' | 'Changes field display' | 'Announces change';
export interface FormBehaviourReference {
  pointer: string;
  name: string;
  relation: Relation;
  paused: boolean;
  fallback: boolean;
}
export interface FormBehaviourIndex {
  uses: Record<string, FormBehaviourReference[]>;
  unresolved: boolean;
}

const changeEvent = '::field.value.changed';
const readyEvent = '::form.definition.ready';
const reservedNames = new Set([
  'value',
  'event',
  'formData',
  'requestParams',
  'runtimeContext',
  'querySource',
  '__proto__',
  'constructor',
  'prototype',
]);
const processorTypes = new Set<string>(Object.values(FormBehaviourProcessorType));
const actionTypes = new Set<string>(Object.values(FormBehaviourActionType));
const pathKinds = new Set(['componentJsonPointer', 'jsonata', 'logical']);
const exactPointer = /^\/(?:[^~]|~[01])+$/;
const readonlyTargets = new Set(['field.disabled', 'model.disabled', 'layout.disabled', 'component.disabled']);
const optionsClasses = new Set([
  'DropdownInputComponent',
  'RadioInputComponent',
  'CheckboxInputComponent',
  'CheckboxTreeComponent',
]);

function literal(text: unknown): unknown {
  if (typeof text !== 'string') return;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function shapeMismatch(kind: RuleValueKind, value: unknown): boolean {
  if (kind === 'code-list') return !Array.isArray(value) || !value.every(item => typeof item === 'string');
  if (kind === 'tree')
    return !Array.isArray(value) || !value.every(item => formObject(item) && typeof item.notation === 'string');
  if (kind === 'date') return typeof value !== 'string' || (value !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(value));
  return typeof value !== kind || (kind === 'number' && !Number.isFinite(value));
}

const shapeNames: Record<RuleValueKind, string> = {
  string: 'text',
  number: 'a number',
  boolean: 'a yes or no answer',
  date: 'a calendar date',
  'code-list': 'a list of choices',
  tree: 'a list of tree choices',
};

function fixedOptions(node: Row): Set<string> | undefined {
  if (!formObject(node.component) || !optionsClasses.has(String(node.component.class))) return;
  const config = node.component.config;
  if (
    !formObject(config) ||
    config.vocabRef ||
    !Array.isArray(config.options) ||
    !config.options.length ||
    (Array.isArray(node.expressions) &&
      node.expressions.some(rule => formObject(rule?.config) && rule.config.target === 'component.options'))
  )
    return;
  const tree = node.component.class === 'CheckboxTreeComponent';
  const choices = new Set<string>();
  const collect = (options: unknown[]) => {
    for (const option of options) {
      if (!formObject(option) || option.disabled === true) continue;
      const code = tree ? checkboxTreeStoredCode(option) : configText(option.value, '');
      if (code) choices.add(code);
      if (Array.isArray(option.children)) collect(option.children);
    }
  };
  collect(config.options);
  return choices;
}

/** Read only the builder's scalar-key ternary grammar. Other formulas require a runtime sample. */
function generatedValues(source: string): Array<{ code: unknown; value: unknown }> | undefined {
  if (!source.startsWith('value = ')) return;
  const entries: Array<{ code: unknown; value: unknown }> = [];
  const word = /"(?:[^"\\]|\\.)*"|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const array = /\[(?:"(?:[^"\\]|\\.)*"(?:,"(?:[^"\\]|\\.)*")*)?\]/y;
  let offset = 0;
  const read = () => {
    word.lastIndex = array.lastIndex = offset;
    const match = source[offset] === '[' ? array.exec(source) : word.exec(source);
    if (!match) return undefined;
    offset += match[0].length;
    return literal(match[0]);
  };
  while (source.startsWith('value = ', offset)) {
    offset += 8;
    const code = read();
    if (code === undefined || Array.isArray(code) || !source.startsWith(' ? ', offset)) return;
    offset += 3;
    const value = read();
    if (value === undefined || !source.startsWith(' : ', offset)) return;
    offset += 3;
    entries.push({ code, value });
  }
  const value = read();
  return value !== undefined && offset === source.length ? [...entries, { code: undefined, value }] : undefined;
}

export function analyseFormBehaviours(
  form: Row,
  index: FormRuleIndex,
  findings: FormConfigFinding[],
  label: (pointer: string, node: Row) => string,
  answerKinds?: Record<string, string>,
  only?: number,
  projected?: ReadonlySet<string>
): FormBehaviourIndex {
  const result: FormBehaviourIndex = { uses: {}, unresolved: false };
  if (form.behaviours === undefined) return result;
  if (!Array.isArray(form.behaviours)) {
    findings.push({
      code: 'behaviour-invalid-shape',
      pointer: '/behaviours',
      severity: 'warning',
      message: 'Review the behaviours list in form JSON.',
    });
    return result;
  }
  const nodes = new Map<string, Row>();
  walkFormConfig(form, (node, at, slot) => {
    if (slot) nodes.set(at, node);
  });
  const knownEvents = new Map<string, string[]>();
  const knownAnswers = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, owner: string) => {
    const entries = map.get(key) ?? [];
    if (!entries.includes(owner)) map.set(key, [...entries, owner]);
  };
  for (const [owner, source] of Object.entries(index.sources)) {
    if (source.repeatable) continue;
    add(knownEvents, source.event, owner);
    add(knownEvents, source.layout, owner);
    if (source.data) add(knownAnswers, JSON.stringify(source.data), owner);
  }
  const starters = new Map<string, number[]>();
  const announcements: Array<{ index: number; path: string; pointer: string; name: string }> = [];
  const names = new Map<number, string>();
  for (const [position, behaviour] of form.behaviours.entries()) {
    if (only !== undefined && only !== position) continue;
    const owner = '/behaviours/' + position;
    const name =
      formObject(behaviour) && typeof behaviour.name === 'string' && behaviour.name.trim()
        ? behaviour.name
        : 'Behaviour ' + (position + 1);
    names.set(position, name);
    const issue = (at: string, code: string, message: string, blocking = true) =>
      findings.push({
        owner,
        pointer: owner + at,
        code: 'behaviour-' + code,
        severity: only !== undefined && blocking ? 'error' : 'warning',
        message: `“${name}” ${message}`,
      });
    if (!formObject(behaviour)) {
      issue('', 'invalid-shape', 'needs a behaviour object.');
      continue;
    }

    function relation(fields: string[] | undefined, at: string, kind: Relation) {
      if (!fields?.length) return;
      const available = projected ? fields.filter(field => projected.has(field)) : fields;
      if (available.length !== 1 && (kind === 'Reads answer' || projected)) {
        result.unresolved = true;
        return;
      }
      for (const field of available) {
        const entries = (result.uses[field] ??= []);
        if (!entries.some(entry => entry.pointer === owner + at && entry.relation === kind)) {
          entries.push({
            pointer: owner + at,
            name,
            relation: kind,
            paused: behaviour.enabled === false,
            fallback: at.startsWith('/onError/'),
          });
        }
      }
    }

    function references(formula: unknown, at: string) {
      if (typeof formula !== 'string') return;
      try {
        const { paths, dynamic } = ruleDataReferences(formula);
        result.unresolved ||= dynamic;
        for (const path of paths) {
          const matches = knownAnswers.get(JSON.stringify(path));
          if (matches) relation(matches, at, 'Reads answer');
          else result.unresolved = true;
        }
      } catch {
        // The template compiler reports this with the same authored path.
      }
    }

    if (typeof behaviour.name !== 'string' || !behaviour.name.trim()) issue('/name', 'invalid-shape', 'needs a name.');
    if (behaviour.enabled !== undefined && typeof behaviour.enabled !== 'boolean')
      issue('/enabled', 'invalid-shape', 'needs an enabled or paused status.');
    if (behaviour.runOnFormReady !== undefined && typeof behaviour.runOnFormReady !== 'boolean')
      issue('/condition', 'invalid-shape', 'has an invalid setting for when the form opens.');
    if (
      behaviour.debounceMs !== undefined &&
      (!Number.isSafeInteger(behaviour.debounceMs) || Number(behaviour.debounceMs) < 0)
    )
      issue('/debounceMs', 'invalid-shape', 'needs a nonnegative whole number for the wait.');
    const condition = behaviour.condition;
    const conditionKind = behaviour.conditionKind;
    let source: string | undefined;
    if (typeof condition !== 'string' || !condition.trim()) issue('/condition', 'invalid-shape', 'needs a trigger.');
    else if (isRuleDataCondition(conditionKind)) references(condition, '/condition');
    else if (conditionKind === undefined || conditionKind === 'jsonpointer') {
      const path = condition.split('::')[0];
      if (condition.endsWith(changeEvent) && exactPointer.test(path) && !path.includes('*')) {
        const matches = knownEvents.get(path)?.filter(field => !!index.sources[field]?.data);
        const available = projected && matches?.filter(field => projected.has(field));
        if (!matches?.length && !/\/\d+(?:\/|$)/.test(path))
          issue(
            '/condition',
            'source-missing',
            'needs a new source field. Its field was removed or cannot announce a change.'
          );
        else if (projected && matches?.length && !available?.length)
          issue('/condition', 'source-unavailable', 'has a source unavailable in Edit for the selected roles.');
        relation(matches, '/condition', 'Starts here');
        source = (available ?? matches)?.length === 1 ? (available ?? matches)![0] : undefined;
        if (behaviour.enabled !== false) starters.set(path, [...(starters.get(path) ?? []), position]);
      } else if (condition !== readyEvent) result.unresolved = true;
    } else issue('/condition', 'invalid-shape', 'has an unrecognised condition type.');

    const sourceNode = source && nodes.get(source);
    const sourceKind = ruleValueKind(sourceNode);
    let processedKind = sourceKind;
    for (const list of ['processors', 'actions', 'onError'] as const) {
      const steps = behaviour[list];
      if (list === 'onError') processedKind = sourceKind;
      if (list === 'actions' && (!Array.isArray(steps) || !steps.length)) {
        issue('/actions', 'invalid-shape', 'needs at least one action.');
        continue;
      }
      if (steps === undefined) continue;
      if (!Array.isArray(steps)) {
        issue('/' + list, 'invalid-shape', 'needs a list of steps.');
        continue;
      }
      for (const [i, step] of steps.entries()) {
        const at = '/' + list + '/' + i;
        if (!formObject(step) || typeof step.type !== 'string') {
          issue(at, 'invalid-shape', 'has an invalid step.');
          continue;
        }
        if (!(list === 'processors' ? processorTypes : actionTypes).has(step.type)) {
          issue(at, 'unknown-step', 'has an unrecognised step. Review it in Raw JSON.', false);
          result.unresolved = true;
          continue;
        }
        const config = step.config;
        if (step.type === 'fetchMetadata') {
          processedKind = undefined;
          if (config !== undefined && !formObject(config)) issue(at, 'invalid-shape', 'has invalid lookup settings.');
          continue;
        }
        if (!formObject(config)) {
          issue(at, 'invalid-shape', 'has a step with missing settings.');
          continue;
        }
        const cfg = at + '/config';
        if (step.type === 'runTemplate' || step.type === 'jsonataTransform') {
          if (typeof config.template !== 'string' || !config.template.trim())
            issue(cfg + '/template', 'invalid-shape', 'needs a formula for this step.');
          else references(config.template, cfg + '/template');
          if (step.type === 'jsonataTransform' && config.template !== '$trim(value)') processedKind = undefined;
          if (step.type === 'runTemplate') {
            if (
              config.resultKey !== undefined &&
              (typeof config.resultKey !== 'string' ||
                !/^[A-Za-z_]\w*$/.test(config.resultKey) ||
                reservedNames.has(config.resultKey))
            )
              issue(cfg + '/resultKey', 'invalid-shape', 'needs a valid, non-reserved formula result name.');
            if (config.applyResults === true) result.unresolved = true;
            else if (config.resultKey === undefined) processedKind = undefined;
          }
          continue;
        }
        const type = step.type;
        const plural = type === 'setValues' ? 'values' : type === 'setUIProperties' ? 'properties' : undefined;
        const entries = plural ? config[plural] : [config];
        if (!Array.isArray(entries) || !entries.length) {
          issue(cfg, 'invalid-shape', 'needs at least one destination in this step.');
          continue;
        }
        for (const [j, entry] of entries.entries()) {
          const rowAt = plural ? cfg + '/' + plural + '/' + j : cfg;
          if (!formObject(entry)) {
            issue(rowAt, 'invalid-shape', 'has an invalid destination row.');
            continue;
          }
          const emits = type === 'emitEvent';
          const ui = type === 'setUIProperty' || type === 'setUIProperties';
          if (ui && (typeof entry.target !== 'string' || !entry.target.trim())) {
            issue(rowAt + '/target', 'invalid-shape', 'needs a field setting.');
            continue;
          }
          const target = ui ? entry.target : 'model.value';
          const group = target === 'form.enabledValidationGroups';
          const pathRow =
            type === 'setUIProperties' &&
            !Object.hasOwn(entry, 'fieldPath') &&
            !Object.hasOwn(entry, 'hasFieldPathTemplate')
              ? config
              : entry;
          const path = emits ? entry.fieldId : pathRow.fieldPath;
          const pathKind = emits ? 'componentJsonPointer' : (pathRow.fieldPathKind ?? 'componentJsonPointer');
          const pathAt = rowAt + (emits ? '/fieldId' : '/fieldPath');
          if (
            emits &&
            (entry.eventType !== 'field.value.changed' || typeof entry.sourceId !== 'string' || !entry.sourceId)
          )
            issue(rowAt, 'invalid-shape', 'needs an answer-change announcement and its source.');
          if (!pathKinds.has(configText(pathKind)) || (pathKind === 'logical' && list === 'onError')) {
            issue(pathAt, 'invalid-shape', 'uses a field path that is unavailable in this step.');
            continue;
          }
          if (
            entry.valueTemplate !== undefined &&
            (typeof entry.valueTemplate !== 'string' || !entry.valueTemplate.trim())
          )
            issue(rowAt + '/valueTemplate', 'invalid-shape', 'needs a value formula.');
          else references(entry.valueTemplate, rowAt + '/valueTemplate');
          if (pathKind === 'jsonata') {
            result.unresolved = true;
            if (typeof path !== 'string' || !path.trim())
              issue(pathAt, 'invalid-shape', 'needs a destination formula.');
            else references(path, pathAt);
            continue;
          }
          if (group) continue;
          if (typeof path !== 'string' || !exactPointer.test(path)) {
            issue(pathAt, 'invalid-shape', 'needs a destination field.');
            continue;
          }
          const matches = knownEvents.get(path);
          if (pathKind === 'logical') {
            const repeatable =
              /\/\d+(?:\/|$)/.test(path) &&
              Object.values(index.sources).some(source => source.repeatable && path.startsWith(source.event + '/'));
            if (!repeatable)
              issue(pathAt, 'invalid-shape', 'uses a logical path that does not identify a repeatable row.');
            else result.unresolved = true;
            continue;
          }
          const fields = matches?.filter(field => emits || !!index.sources[field]?.data);
          const available = projected && fields?.filter(field => projected.has(field));
          if (!fields?.length) {
            if (/\/\d+(?:\/|$)/.test(path)) result.unresolved = true;
            else
              issue(
                pathAt,
                'target-missing',
                'needs a new destination. Its field was removed or has no answer control.'
              );
          } else if (projected && !available?.length) {
            issue(pathAt, 'target-unavailable', 'has a destination unavailable for the selected roles and form modes.');
          }
          const kind = emits ? 'Announces change' : target === 'model.value' ? 'Fills answer' : 'Changes field display';
          relation(fields, pathAt, kind);
          if (behaviour.enabled !== false && (emits || (ui && target === 'model.value'))) {
            const notificationPath = emits && entry.sourceId !== '*' ? String(entry.sourceId) : path;
            announcements.push({ index: position, path: notificationPath, pointer: owner + pathAt, name });
          }
          const resolved = available ?? fields;
          if (resolved?.length !== 1) continue;
          const field = nodes.get(resolved[0]);
          if (!field) continue;
          const caption = label(resolved[0], field);
          const formula = entry.valueTemplate;
          const literalValue = formula === undefined ? (ui ? entry.value : undefined) : literal(formula);
          const choices = fixedOptions(field);
          const sourceChoices = sourceNode ? fixedOptions(sourceNode) : undefined;
          const mapping = typeof formula === 'string' ? generatedValues(formula) : undefined;
          const supplied = mapping?.map(item => item.value) ?? (literalValue !== undefined ? [literalValue] : []);
          const valueAt = rowAt + (formula === undefined && ui ? '/value' : '/valueTemplate');
          if (
            typeof target === 'string' &&
            readonlyTargets.has(target) &&
            literalValue === true &&
            answerKinds?.[resolved[0]] !== 'calculated'
          ) {
            const pointer = owner + rowAt + '/target';
            const repair = { owner: resolved[0], changes: [{ pointer, before: target, after: 'field.readonly' }] };
            findings.push({
              owner,
              pointer,
              severity: 'warning',
              code: 'behaviour-disabled-stored-answer',
              fix: 'make-read-only',
              repair,
              message: `“${caption}” stores an answer. Disabling it in “${name}” can leave its answer out when saving. Use Read-only instead.`,
            });
          }
          const targetKind =
            ui && target !== 'model.value'
              ? typeof target === 'string' && /\.(?:visible|readonly|disabled)$/.test(target)
                ? 'boolean'
                : undefined
              : ruleValueKind(field);
          if (
            targetKind &&
            (supplied.some(value => shapeMismatch(targetKind, value)) ||
              (formula === undefined && !ui && processedKind && processedKind !== targetKind))
          ) {
            issue(
              valueAt,
              'wrong-value',
              `supplies the wrong answer type. “${caption}” expects ${shapeNames[targetKind]}.`
            );
          } else if (
            (choices &&
              supplied.some(value =>
                [value].flat().some(code => typeof code === 'string' && code !== '' && !choices.has(code))
              )) ||
            (sourceChoices && mapping?.some(item => typeof item.code === 'string' && !sourceChoices.has(item.code)))
          ) {
            issue(valueAt, 'wrong-option', `uses a choice unavailable for “${caption}”.`);
          }
          if (
            only === undefined &&
            target &&
            !emits &&
            behaviour.enabled !== false &&
            Array.isArray(field.expressions)
          ) {
            for (const [ruleIndex, rule] of field.expressions.entries()) {
              if (!formObject(rule) || !formObject(rule.config) || rule.config.target !== target) continue;
              findings.push({
                owner,
                pointer: owner + pathAt,
                related: resolved[0] + '/expressions/' + ruleIndex,
                severity: 'warning',
                code: 'behaviour-rule-writer',
                message: `“${name}” and rule “${configText(rule.name, 'Rule ' + (ruleIndex + 1))}” change the same state on “${caption}”. The behaviour runs on its trigger and the rule on its own condition.`,
              });
            }
          }
        }
      }
    }
  }
  if (only === undefined) addCycleFindings(index, nodes, starters, announcements, names, findings);
  return result;
}

function addCycleFindings(
  index: FormRuleIndex,
  nodes: ReadonlyMap<string, Row>,
  starters: Map<string, number[]>,
  announcements: Array<{ index: number; path: string; pointer: string; name: string }>,
  names: Map<number, string>,
  findings: FormConfigFinding[]
): void {
  const notifying = new Map<string, Set<string>>();
  for (const [field, dependents] of Object.entries(index.uses)) {
    const from = index.sources[field]?.event;
    if (!from) continue;
    for (const pointer of dependents) {
      const [owner, position] = pointer.split('/expressions/');
      const rules = nodes.get(owner)?.expressions;
      const rule = Array.isArray(rules) && rules[Number(position)];
      const to = index.sources[owner]?.event;
      if (to && rule?.config?.target === 'model.value') {
        let targets = notifying.get(from);
        if (!targets) notifying.set(from, (targets = new Set()));
        targets.add(to);
      }
    }
  }
  const edges = announcements.map(announcement => {
    const seen = new Set<string>();
    const pending = [announcement.path];
    while (pending.length) {
      const path = pending.pop()!;
      if (seen.has(path)) continue;
      seen.add(path);
      for (const target of notifying.get(path) ?? []) pending.push(target);
    }
    const destinations = [
      ...new Set(
        [...seen].flatMap(path =>
          [...starters].flatMap(([trigger, ids]) => (path === trigger || path.startsWith(trigger + '/') ? ids : []))
        )
      ),
    ];
    return { ...announcement, destinations };
  });
  const graph = new Map<number, Set<number>>();
  for (const edge of edges) {
    let targets = graph.get(edge.index);
    if (!targets) graph.set(edge.index, (targets = new Set()));
    for (const id of edge.destinations) targets.add(id);
  }
  // Tarjan's algorithm assigns each behaviour to its strongly connected component.
  const visits = new Map<number, number>();
  const low = new Map<number, number>();
  const active = new Set<number>();
  const stack: number[] = [];
  const components = new Map<number, number>();
  const visit = (id: number) => {
    const serial = visits.size;
    visits.set(id, serial);
    low.set(id, serial);
    stack.push(id);
    active.add(id);
    for (const next of graph.get(id) ?? []) {
      if (!visits.has(next)) {
        visit(next);
        low.set(id, Math.min(low.get(id)!, low.get(next)!));
      } else if (active.has(next)) low.set(id, Math.min(low.get(id)!, visits.get(next)!));
    }
    if (low.get(id) === serial) {
      let member: number;
      do {
        member = stack.pop()!;
        active.delete(member);
        components.set(member, id);
      } while (member !== id);
    }
  };
  for (const id of graph.keys()) if (!visits.has(id)) visit(id);
  for (const edge of edges) {
    const recipient = edge.destinations.find(id => components.get(id) === components.get(edge.index));
    if (recipient === undefined) continue;
    findings.push({
      severity: 'warning',
      code: 'behaviour-circular-trigger',
      owner: '/behaviours/' + edge.index,
      pointer: edge.pointer,
      related: '/behaviours/' + recipient + '/condition',
      message:
        recipient === edge.index
          ? `“${edge.name}” can announce a change that starts it again. ReDBox stops repeats within the same event chain.`
          : `“${edge.name}” and “${names.get(recipient)}” can trigger a cycle. ReDBox stops repeats within the same event chain.`,
    });
  }
}
