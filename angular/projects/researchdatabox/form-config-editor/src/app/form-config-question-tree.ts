import {
  calculateQuestionTreeOutcomeInfo,
  isQuestionTreeQuestionActivated,
  isQuestionTreeQuestionRuleTrue,
  nothingLogger,
  QuestionTreeHelper,
  QuestionTreeOutcomeInfoKey,
  questionTreeConditions,
  questionTreeTextKey,
  type QuestionTreeFieldComponentConfigFrame,
  type QuestionTreeMeta,
  type QuestionTreeQuestion,
  type QuestionTreeQuestionRules,
} from '@researchdatabox/sails-ng-common';
import { draftText, isObject, type Node } from './form-config-draft';
import { readableLabel } from './form-config-labels';
import { treeAnyCondition, treeConditionSentence, type DisplayCondition } from './form-config-question-tree-rule';
import { treeValidatorLabel } from './form-config-question-tree-validator-label';

export type QuestionTreeAnswer = string | string[];
export interface TreeQuestion {
  index: number;
  definition: QuestionTreeQuestion;
  prompt: string;
  promptKey: string;
  help: string;
  helpKey: string;
  selection: string;
  answers: Array<{
    value: string;
    label: string;
    key: string;
    outcome?: string;
    outcomeLabel?: string;
    summary: string;
    tags: string[];
  }>;
  outcomes: string[];
  rule: string;
  outlineRule: string;
  operators: string;
  issues: string[];
}

export interface TreeIssue {
  text: string;
  questions: TreeQuestion[];
}

export interface TreeEdge {
  source: number;
  target: number;
  label: string;
  shortLabel: string;
  rule: ReturnType<typeof questionTreeConditions> extends Generator<infer Rule> ? Rule : never;
}

type Resolve = (key: string, fallback: string) => string;
const helper = new QuestionTreeHelper(nothingLogger);
const conditionOps = new Set(['in', 'notin', 'only']);

export const questionLabel = (question: TreeQuestion) => `Q${question.index + 1} ${question.prompt}`;
export const issueCount = (count: number) => `${count} ${count === 1 ? 'issue' : 'issues'}`;
const isString = (value: unknown): value is string => typeof value === 'string';
const validLabel = (value: unknown) => value == null || isString(value);

function ruleShape(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (!Object.keys(value).length || value['op'] === 'true') return true;
  if (value['op'] === 'and' || value['op'] === 'or') {
    return Array.isArray(value['args']) && value['args'].every(ruleShape);
  }
  return (
    isString(value['op']) &&
    conditionOps.has(value['op']) &&
    isString(value['q']) &&
    Array.isArray(value['a']) &&
    value['a'].every(isString)
  );
}

function validQuestion(value: unknown): value is QuestionTreeQuestion {
  return (
    isObject(value) &&
    isString(value['id']) &&
    validLabel(value['label']) &&
    Number.isInteger(value['answersMin']) &&
    Number.isInteger(value['answersMax']) &&
    Array.isArray(value['answers']) &&
    value['answers'].every(
      answer =>
        isObject(answer) &&
        isString(answer['value']) &&
        validLabel(answer['label']) &&
        (answer['outcome'] === undefined || isString(answer['outcome'])) &&
        (answer['meta'] === undefined || (isObject(answer['meta']) && Object.values(answer['meta']).every(isString)))
    ) &&
    ruleShape(value['rules'])
  );
}

export function inspectQuestionTree(config: Record<string, unknown>, name: string, resolve: Resolve) {
  const outcomes = Array.isArray(config['availableOutcomes'])
    ? config['availableOutcomes'].filter(item => isObject(item) && isString(item['value']) && validLabel(item['label']))
    : [];
  const meta: QuestionTreeMeta = Object.create(null);
  if (isObject(config['availableMeta'])) {
    for (const [group, values] of Object.entries(config['availableMeta'])) {
      if (!isObject(values)) continue;
      meta[group] = Object.fromEntries(
        Object.entries(values).flatMap(([key, text]) => (text === null || isString(text) ? [[key, text]] : []))
      );
    }
  }
  const source = Array.isArray(config['questions']) ? config['questions'] : [];
  const prefix = '@' + (name.trim().replace(/^@+/, '') || 'questiontree');
  const label = (key: string, inline: string | null | undefined, fallback: string) =>
    inline?.trim() && !inline.startsWith('@') ? inline : resolve(inline?.startsWith('@') ? inline : key, fallback);
  const definitions: QuestionTreeQuestion[] = source.filter(validQuestion).map(question => ({
    ...question,
    rules: Object.keys(question.rules).length ? question.rules : { op: 'true' },
  }));
  const runtime: QuestionTreeFieldComponentConfigFrame = {
    questions: definitions,
    availableOutcomes: outcomes,
    availableMeta: meta,
  };
  const issueList = helper.validateQuestions(definitions);
  const { questionAnswerValuesMap, cyclicQuestionIds, duplicateQuestionIds } = issueList;
  const errors: TreeIssue[] = [];
  if (
    definitions.length !== source.length ||
    (config['questions'] !== undefined && !Array.isArray(config['questions']))
  ) {
    errors.push({
      text: 'One or more question definitions are incomplete or use unsupported settings.',
      questions: [],
    });
  }
  const ids = new Map(definitions.map((question, index) => [question.id, index]));
  const outcomeLabel = (value: string, inline?: string | null) =>
    label(prefix + '-outcome-' + value + '-label', inline, value);
  const tagLabel = (group: string, value: string) =>
    label(prefix + '-meta-' + group + '-' + value + '-label', meta[group]?.[value], value);
  const values = outcomes.map(item => item.value);
  const textKey = (
    id: string,
    key: string | undefined,
    inline: string | null | undefined,
    type: 'label' | 'help',
    value?: string
  ) => (inline?.startsWith('@') ? inline : (key ?? questionTreeTextKey(name, id, type, value)));
  const questions: TreeQuestion[] = definitions.map((definition, index) => {
    const promptKey = textKey(definition.id, definition.labelKey, definition.label, 'label');
    const helpKey = textKey(definition.id, definition.helpKey, definition.help, 'help');
    return {
      index,
      definition,
      prompt: label(promptKey, definition.label, readableLabel(definition.id)),
      promptKey,
      help: definition.help === '' ? '' : label(helpKey, definition.help, ''),
      helpKey,
      selection: definition.answersMax === 1 ? 'Single' : `Multi ${definition.answersMin}–${definition.answersMax}`,
      answers: definition.answers.map(answer => {
        const key = textKey(definition.id, answer.labelKey, answer.label, 'label', answer.value);
        const text = label(key, answer.label, readableLabel(answer.value));
        const outcome = answer.outcome || undefined;
        const tags = Object.entries(answer.meta ?? {}).map(([group, value]) => tagLabel(group, value));
        const result = outcome
          ? outcomeLabel(outcome, outcomes.find(item => item.value === outcome)?.label)
          : 'No outcome';
        return {
          value: answer.value,
          label: text,
          key,
          outcome,
          outcomeLabel: outcome ? result : undefined,
          tags,
          summary: `${text} → ${result}${tags.length ? ` (${tags.join(', ')})` : ''}`,
        };
      }),
      outcomes: [
        ...new Set(
          definition.answers.flatMap(answer =>
            answer.outcome
              ? [outcomeLabel(answer.outcome, outcomes.find(item => item.value === answer.outcome)?.label)]
              : []
          )
        ),
      ],
      rule: '',
      outlineRule: '',
      operators: '',
      issues: helper.validateQuestion(definition, index, values, meta, questionAnswerValuesMap, true),
    };
  });
  const edges: TreeEdge[] = [];
  const conditionLabel = (rule: DisplayCondition) => {
    const index = ids.get(rule.q);
    const answers = index === undefined ? [] : questions[index].answers;
    const labels = rule.a.map(value => answers.find(answer => answer.value === value)?.label ?? value);
    return treeConditionSentence(rule, labels);
  };
  const summarize = (rule: QuestionTreeQuestionRules, expanded: boolean, groups: Set<string>): string => {
    if (rule.op === 'true') return 'always';
    const condition = treeAnyCondition(rule) ?? ('q' in rule ? rule : undefined);
    if (!condition && 'args' in rule) {
      if (!rule.args.length) return rule.op === 'and' ? 'always' : 'never';
      if (rule.args.length === 1) return summarize(rule.args[0], expanded, groups);
      groups.add(rule.op.toUpperCase());
      return (
        '(' +
        rule.args.map(child => summarize(child, expanded, groups)).join(rule.op === 'and' ? ' and ' : ' or ') +
        ')'
      );
    }
    if (!condition) return 'never';
    const source = ids.get(condition.q);
    const reference =
      source === undefined
        ? `missing question (${condition.q})`
        : `Q${source + 1}${expanded ? ` (${questions[source].prompt})` : ''}`;
    return reference + ' ' + conditionLabel(condition);
  };
  for (const question of questions) {
    const groups = new Set<string>();
    const summary = summarize(question.definition.rules, false, groups);
    question.rule =
      summary === 'always' ? 'Always shown' : summary === 'never' ? 'Never shown' : 'Shown when ' + summary;
    question.outlineRule =
      groups.size || (summary !== 'always' && summary !== 'never')
        ? 'Shown when ' + summarize(question.definition.rules, true, groups)
        : question.rule;
    question.operators = [...groups].join(' / ');
    for (const rule of questionTreeConditions(question.definition.rules)) {
      const source = ids.get(rule.q);
      if (source !== undefined) {
        const label = conditionLabel(rule);
        edges.push({
          source,
          target: question.index,
          label,
          shortLabel: label.replace(/^(includes|excludes|is only) Data (involving|related to) /i, '$1 '),
          rule,
        });
      }
    }
    errors.push(...question.issues.map(text => ({ text, questions: [question] })));
  }
  const warnings: TreeIssue[] = [];
  for (const question of questions) {
    const addWarning = (text: string) => {
      warnings.push({ text, questions: [question] });
      question.issues.push(text);
    };
    for (const condition of questionTreeConditions(question.definition.rules)) {
      const source = questions[ids.get(condition.q) ?? -1]?.definition;
      if (!condition.a.length) {
        addWarning('This condition has no answers. Choose an answer or remove the condition.');
      } else if (source && condition.op !== 'notin' && new Set(condition.a).size > source.answersMax) {
        addWarning(
          'This condition cannot match. The question allows at most ' + source.answersMax + ' selected at once.'
        );
      }
    }
    const checkAll = (rule: QuestionTreeQuestionRules) => {
      if (!('args' in rule)) return;
      if (rule.op === 'and') {
        const required = new Map<string, Set<string>>();
        for (const child of rule.args) {
          if (!('q' in child) || child.op === 'notin') continue;
          const values = required.get(child.q) ?? new Set<string>();
          child.a.forEach(value => values.add(value));
          required.set(child.q, values);
        }
        for (const [id, values] of required) {
          const source = questions[ids.get(id) ?? -1];
          if (!source || values.size <= source.definition.answersMax) continue;
          const conditions = rule.args.filter(child => 'q' in child && child.q === id && child.op !== 'notin');
          if (conditions.length < 2) continue;
          const names = conditions.map(child => summarize(child, false, new Set()));
          addWarning(
            'These ALL conditions cannot match together. ' +
              names.join(' and ') +
              '. Q' +
              (source.index + 1) +
              ' allows at most ' +
              source.definition.answersMax +
              ' selected at once.'
          );
        }
      }
      rule.args.forEach(checkAll);
    };
    checkAll(question.definition.rules);
    if (question.rule === 'Never shown') addWarning('This rule has no matching conditions.');
  }
  const duplicates = questions.filter(question => duplicateQuestionIds.has(question.definition.id));
  if (duplicates.length) {
    const text = 'These questions reuse an ID. Give each question its own ID.';
    errors.push({ text, questions: duplicates });
    duplicates.forEach(question => question.issues.push(text));
  }
  const cyclic = questions.filter(question => cyclicQuestionIds.has(question.definition.id));
  if (cyclic.length) {
    const text = 'These rules form a loop. Change a rule so a question does not depend on itself.';
    errors.push({ text, questions: cyclic });
    cyclic.forEach(question => question.issues.push(text));
  }
  return {
    runtime,
    questions,
    errors,
    warnings,
    issues: [...errors, ...warnings],
    edges,
    outcomeLabel,
    tagLabel,
    outcomes: outcomes.map(item => ({
      name: outcomeLabel(item.value, item.label),
      uses: questions.flatMap(question => {
        const answers = question.answers.filter(answer => answer.outcome === item.value);
        return answers.length ? [{ question, answers }] : [];
      }),
    })),
    tagCount: Object.values(meta).reduce((count, group) => count + Object.keys(group).length, 0),
  };
}

export type TreeInspection = ReturnType<typeof inspectQuestionTree>;

export function questionTreeBindings(
  node: Node,
  validators: unknown,
  tree: TreeInspection,
  resolve: Resolve = (_, fallback) => fallback
) {
  const keys = new Set([
    QuestionTreeOutcomeInfoKey as string,
    ...tree.questions.map(question => question.definition.id),
  ]);
  const references = (value: unknown) => {
    if (typeof value !== 'string') return [];
    // JSONata uses backticks for field names with punctuation and quoted strings for lookup keys.
    const terms = value.matchAll(/`([^`]*)`|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([\w-]+)/g);
    return [...new Set([...terms].map(term => term.slice(1).find(Boolean) ?? '').filter(term => keys.has(term)))];
  };
  const expressions = (node.siblings ?? []).flatMap((sibling, index) =>
    (sibling !== node.definition && Array.isArray(sibling.expressions) ? sibling.expressions : []).flatMap(
      expression => {
        const config = isObject(expression) && expression['config'];
        if (!isObject(config)) return [];
        const matches = [...new Set([...references(config['template']), ...references(config['condition'])])];
        const pointer = node.pointer.slice(0, node.pointer.lastIndexOf('/') + 1) + index;
        return matches.length
          ? [
              {
                label: readableLabel(String(sibling.name)),
                detail: draftText(expression['name'] ?? 'Expression'),
                name: String(sibling.name ?? ''),
                pointer,
                matches,
              },
            ]
          : [];
      }
    )
  );
  const checks = (Array.isArray(validators) ? validators : []).flatMap((check, index) => {
    if (!isObject(check)) return [];
    const config = check['config'];
    const target = isObject(check['targetField']) ? check['targetField']['dataModel'] : undefined;
    const matches = [
      ...new Set([
        ...references(isObject(config) ? config['expression'] : undefined),
        ...(Array.isArray(target) ? target.filter(key => keys.has(key)) : []),
      ]),
    ];
    const name = 'Form validator ' + (index + 1);
    const label = treeValidatorLabel(check, index, resolve);
    const detail = (isObject(config) ? config['description'] : undefined) ?? check['message'];
    return matches.length
      ? [{ label, name, detail: isString(detail) ? detail : '', pointer: '/validators/' + index, matches }]
      : [];
  });
  return [...expressions, ...checks];
}

export function simulateQuestionTree(tree: TreeInspection, answers: ReadonlyMap<number, QuestionTreeAnswer>) {
  const { runtime, questions, edges, errors } = tree;
  if (errors.length) return { active: new Set<number>(), edges: new Set<TreeEdge>(), outcome: null };
  const data = Object.fromEntries(
    questions.map(({ index, definition }) => [definition.id, answers.get(index) ?? null])
  );
  let active = new Set<number>();
  // Preview settles one visibility change at a time. Repeat activation until hidden answers are cleared.
  for (;;) {
    active = new Set(
      questions
        .filter(({ definition }) => isQuestionTreeQuestionActivated(definition.id, runtime.questions ?? [], data))
        .map(question => question.index)
    );
    const hidden = questions.filter(({ index, definition }) => !active.has(index) && data[definition.id] !== null);
    if (!hidden.length) break;
    for (const { definition } of hidden) data[definition.id] = null;
  }
  const traced = new Set(
    edges.filter(
      edge => active.has(edge.source) && active.has(edge.target) && isQuestionTreeQuestionRuleTrue(edge.rule, data)
    )
  );
  return { active, edges: traced, outcome: calculateQuestionTreeOutcomeInfo(runtime, data) };
}
