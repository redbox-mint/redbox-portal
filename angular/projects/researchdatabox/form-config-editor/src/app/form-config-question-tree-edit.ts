import {
  questionTreeTextKey,
  type QuestionTreeMeta,
  type QuestionTreeOutcome,
  type QuestionTreeQuestion,
  type QuestionTreeQuestionAnswer,
  type QuestionTreeQuestionRules,
} from '@researchdatabox/sails-ng-common';
import { isObject, json } from './form-config-draft';
import { readableLabel } from './form-config-labels';
import { compileEditedRule, endTreeSentence, treeAnyCondition } from './form-config-question-tree-rule';
import { treeReachable } from './form-config-question-tree-layout';
import { inspectQuestionTree, questionLabel, type TreeInspection } from './form-config-question-tree';

export type TreeRule = QuestionTreeQuestionRules;
export type TreeCondition = Extract<TreeRule, { q: string }>;
export type TreeGroup = Extract<TreeRule, { args: TreeRule[] }>;
export type TreeConfig = Record<string, unknown> & {
  questions?: QuestionTreeQuestion[];
  availableOutcomes?: QuestionTreeOutcome[];
  availableMeta?: QuestionTreeMeta;
};
export type FollowUpChoice = 'keep' | 'delete';

export function moveTreeItem<T>(items: T[], from: number, to: number): boolean {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return false;
  const [item] = items.splice(from, 1);
  items.splice(to, 0, item);
  return true;
}

export function newTreeValue(base: string, values: readonly string[]): string {
  let number = 1;
  while (values.includes(base + '-' + number)) number++;
  return base + '-' + number;
}

export function editableTreeRule(rule: unknown, depth = 1): boolean {
  if (!isObject(rule)) return false;
  const keys = Object.keys(rule);
  if (!keys.length) return true;
  if (rule['op'] === 'true') return keys.length === 1;
  if (treeAnyCondition(rule)) return true;
  if (rule['op'] === 'and' || rule['op'] === 'or') {
    return (
      depth <= 3 &&
      keys.length === 2 &&
      Array.isArray(rule['args']) &&
      rule['args'].every(child => editableTreeRule(child, depth + 1))
    );
  }
  return (
    keys.length === 3 &&
    ['in', 'notin', 'only'].includes(String(rule['op'])) &&
    typeof rule['q'] === 'string' &&
    Array.isArray(rule['a']) &&
    rule['a'].every(value => typeof value === 'string')
  );
}

/** Rewrite leaves with structural sharing. An undefined result represents false, including inside nested groups. */
export function rewriteTreeRule(
  rule: TreeRule,
  replace: (condition: TreeCondition) => TreeRule | undefined
): TreeRule | undefined {
  if ('q' in rule) return replace(rule);
  if (!('args' in rule)) return rule;

  const children = rule.args.map(child => rewriteTreeRule(child, replace));
  if (children.every((child, index) => child === rule.args[index])) return rule;
  if (rule.op === 'and' && children.includes(undefined)) return undefined;
  const args = children.filter((child): child is TreeRule => child !== undefined);
  return args.length ? { ...rule, args } : undefined;
}

export function candidatesForRule(tree: TreeInspection, index: number) {
  const descendants = treeReachable(index, tree.edges, 'descendants');
  return tree.questions.filter(question => question.index !== index && !descendants.has(question.index));
}

function simplifyInherited(rule: TreeRule): TreeRule {
  if (!('args' in rule) || Object.keys(rule).length !== 2) return rule;
  const args: TreeRule[] = [];
  for (const child of rule.args.map(simplifyInherited)) {
    if (child.op === 'true' || !Object.keys(child).length) {
      if (rule.op === 'or') return { op: 'true' };
    } else if (!args.some(arg => json(arg) === json(child))) args.push(child);
  }
  return !args.length ? { op: 'true' } : args.length === 1 ? args[0] : { ...rule, args };
}

function flattenInherited(rule: TreeRule): TreeRule {
  while ('args' in rule && rule.args.length === 1 && Object.keys(rule).length === 2) rule = rule.args[0];
  return rule;
}

export function deleteTreeAnswer(
  config: TreeConfig,
  tree: TreeInspection,
  index: number,
  row: number,
  choice: FollowUpChoice
) {
  const source = config.questions!;
  const parent = source[index];
  const answers = parent.answers.filter((_, position) => position !== row);
  const value = parent.answers[row].value;
  const rewritten = new Set<number>();
  const inherited = new Set<number>();
  const parentRule = Object.keys(parent.rules).length ? parent.rules : ({ op: 'true' } as const);
  const questions = source.map((question, position) => {
    if (position === index) return { ...parent, answers };
    if (answers.some(answer => answer.value === value)) return question;
    const removeAnswer = (condition: TreeCondition): TreeRule | undefined => {
      if (condition.q !== parent.id || !condition.a.includes(value)) return condition;
      // Both "includes all" and "is exactly" require every listed answer.
      if (condition.op !== 'notin') return undefined;
      const a = condition.a.filter(item => item !== value);
      return a.length ? { ...condition, a } : undefined;
    };
    const remaining = rewriteTreeRule(question.rules, removeAnswer);
    if (remaining === question.rules) return question;
    rewritten.add(position);
    if (remaining) return { ...question, rules: flattenInherited(remaining) };
    inherited.add(position);
    if (choice === 'delete') return question;
    // Only an unreachable follow-up needs inheritance. Revisit the original
    // leaves so a failed ALL does not discard its other requirements.
    const kept = rewriteTreeRule(question.rules, condition => removeAnswer(condition) ?? structuredClone(parentRule));
    return { ...question, rules: simplifyInherited(kept!) };
  });

  // Propagate false through downstream dependencies too. A surviving OR branch
  // keeps its question even when another branch loses its source question.
  const dependent = new Set(inherited);
  const removed = new Set<number>();
  const deletedQuestions = questions.slice();
  for (const position of dependent) {
    const id = source[position].id;
    for (const edge of tree.edges) {
      if (edge.source !== position || dependent.has(edge.target)) continue;
      const child = deletedQuestions[edge.target];
      const rules = rewriteTreeRule(child.rules, condition => (condition.q === id ? undefined : condition));
      if (!rules) dependent.add(edge.target);
      else if (rules !== child.rules) {
        deletedQuestions[edge.target] = { ...child, rules: flattenInherited(rules) };
        if (choice === 'delete') rewritten.add(edge.target);
      }
    }
  }
  if (choice === 'delete') for (const position of dependent) removed.add(position);
  const result = choice === 'delete' ? deletedQuestions.filter((_, position) => !removed.has(position)) : questions;
  return { config: { ...config, questions: result }, removed, rewritten, dependent, inherited };
}

export function deleteTreeQuestion(config: TreeConfig, tree: TreeInspection, index: number, choice: FollowUpChoice) {
  const source = config.questions!;
  const deleted = source[index];
  const inherited = Object.keys(deleted.rules).length ? deleted.rules : ({ op: 'true' } as const);
  const removed = choice === 'delete' ? treeReachable(index, tree.edges, 'descendants') : new Set<number>();
  removed.add(index);
  const rewritten = new Set<number>();
  const questions = source.flatMap((question, position) => {
    if (removed.has(position)) return [];
    const rules = rewriteTreeRule(question.rules, condition => {
      if (condition.q === deleted.id) return structuredClone(inherited);
      return condition;
    })!;
    if (rules === question.rules) return [question];
    rewritten.add(position);
    return [{ ...question, rules: simplifyInherited(rules) }];
  });
  return { config: { ...config, questions }, removed, rewritten, inherited: rewritten };
}

export function shortTreeAnswer(label: string): string {
  const prefix = label.split(/\s+Note:\s/i, 1)[0];
  return prefix.length <= 75 ? prefix : prefix.slice(0, 72).replace(/\s+\S*$/, '') + '…';
}

export function treeUsage(config: TreeConfig, group: string | undefined, value: string) {
  return (config.questions ?? []).flatMap((question, index) => {
    const answers = question.answers.flatMap((answer, answerIndex) =>
      (group === undefined ? answer.outcome : answer.meta?.[group]) === value ? [answerIndex] : []
    );
    return answers.length ? [{ index, answers }] : [];
  });
}

export function treeUsageLabel(uses: ReturnType<typeof treeUsage>): string {
  const answers = uses.reduce((count, use) => count + use.answers.length, 0);
  return `${answers} ${answers === 1 ? 'answer' : 'answers'} in ${uses.length} ${uses.length === 1 ? 'question' : 'questions'}`;
}

export interface TreeReviewItem {
  text: string;
  question?: number;
  warning?: boolean;
  note?: string;
  destructive?: boolean;
}

export function questionTreeWarnings(tree: TreeInspection): TreeReviewItem[] {
  if (tree.errors.length) return [];
  const questions = new Map(tree.questions.map(question => [question.definition.id, question]));
  const reachable = new Map<string, boolean>();
  function reachableRule(rule: TreeRule): boolean {
    if ('args' in rule) return rule.op === 'or' ? rule.args.some(reachableRule) : rule.args.every(reachableRule);
    if (!('q' in rule)) return true;
    if (!questionReachable(rule.q)) return false;
    const { answersMax } = questions.get(rule.q)!.definition;
    const count = new Set(rule.a).size;
    return rule.op === 'notin' || count <= answersMax;
  }
  function questionReachable(id: string): boolean {
    if (!reachable.has(id)) reachable.set(id, reachableRule(questions.get(id)!.definition.rules));
    return reachable.get(id)!;
  }
  return [
    ...tree.questions.flatMap(question =>
      questionReachable(question.definition.id)
        ? []
        : [
            {
              text: `${questionLabel(question)} has an impossible visibility rule.`,
              question: question.index,
              warning: true,
            },
          ]
    ),
    ...tree.outcomes.flatMap(outcome =>
      outcome.uses.some(use => questionReachable(use.question.definition.id))
        ? []
        : [{ text: `No reachable answers trigger “${outcome.name}”.`, warning: true }]
    ),
  ];
}

export function ruleAudience(rule: string, number: string): string {
  if (rule === 'Always shown') return 'Everyone will be asked this question';
  const gate = rule.replace(/^Shown when /, '');
  const single = /^Q(\d+) includes (“[^”]+”)$/.exec(gate);
  return single
    ? `Everyone choosing ${single[2]} in Q${single[1]} will see ${number}`
    : `Everyone who meets the rule will see ${number}`;
}

export function visibleStoredValue(value: string): string {
  return value.replace(/^\s+|\s+$/g, spaces => '␠'.repeat(spaces.length));
}

export function trimAnswer(value: string): string {
  // JSONata $trim also collapses runs of whitespace inside the string.
  return value.replace(/[ \t\n\r]+/g, ' ').trim();
}

export class QuestionTreeDraft {
  readonly config: TreeConfig;
  private readonly originalQuestions = new WeakMap<QuestionTreeQuestion, QuestionTreeQuestion>();
  private readonly originalAnswers = new WeakMap<QuestionTreeQuestionAnswer, QuestionTreeQuestionAnswer>();
  private readonly pendingRules = new WeakMap<QuestionTreeQuestion, TreeRule>();
  private readonly generatedIds = new WeakSet<QuestionTreeQuestion>();
  private readonly answerNotes = new Map<
    QuestionTreeQuestionAnswer,
    { question: QuestionTreeQuestion; label: string }
  >();

  constructor(
    readonly source: TreeConfig,
    readonly name: string,
    readonly translate: (key: string, fallback: string) => string
  ) {
    this.config = structuredClone(source);
    this.questions.forEach((question, index) => {
      if (!isObject(question)) return;
      const original = source.questions![index];
      this.originalQuestions.set(question, original);
      if (Array.isArray(question.answers))
        question.answers.forEach((answer, row) => {
          if (isObject(answer)) this.originalAnswers.set(answer, original.answers[row]);
        });
    });
  }

  get changed(): boolean {
    return json(this.source) !== json(this.config);
  }
  get questions(): QuestionTreeQuestion[] {
    return Array.isArray(this.config.questions) ? this.config.questions : [];
  }
  get outcomes(): QuestionTreeOutcome[] {
    return Array.isArray(this.config.availableOutcomes) ? this.config.availableOutcomes : [];
  }
  get metadata(): QuestionTreeMeta {
    return isObject(this.config.availableMeta) ? this.config.availableMeta : {};
  }

  inspect(config = this.config): TreeInspection {
    const tree = inspectQuestionTree(config, this.name, this.translate);
    if (config === this.config) {
      for (const question of tree.questions) {
        if (!this.incomplete(this.questions[question.index])) continue;
        const text = 'Incomplete condition. Finish or remove it. The last complete rule still applies.';
        const issue = { text, questions: [question] };
        question.issues.push(text);
        tree.warnings.push(issue);
        tree.issues.push(issue);
      }
    }
    return tree;
  }

  ruleFor(question: QuestionTreeQuestion): TreeRule {
    return this.pendingRules.get(question) ?? question.rules;
  }

  setRule(question: QuestionTreeQuestion, rule: TreeRule, advanced = false): void {
    const compiled = advanced ? rule : compileEditedRule(rule);
    const previous = this.pendingRules.get(question);
    if (
      compiled &&
      (!previous || compileEditedRule(previous) || json(compileEditedRule(question.rules)) !== json(compiled))
    )
      question.rules = compiled;
    // Keep the group controls editable even when compilation flattens a singleton.
    if (!advanced && compiled !== rule) this.pendingRules.set(question, rule);
    else this.pendingRules.delete(question);
  }

  incomplete(question: QuestionTreeQuestion): boolean {
    const pending = this.pendingRules.get(question);
    return !!pending && !compileEditedRule(pending);
  }

  hasTranslation(key?: string): boolean {
    if (!key?.startsWith('@')) return false;
    const resolved = this.translate(key, '').trim();
    return !!resolved && resolved !== key;
  }

  suggestId(index: number): boolean {
    const question = this.questions[index];
    if (!this.generatedIds.delete(question)) return false;
    const slug = question.label
      ?.toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!slug || slug === 'new-question') return false;
    const ids = this.questions.map(item => item.id);
    const next = ids.includes(slug) ? newTreeValue(slug, ids) : slug;
    this.rewriteRules(condition => (condition.q === question.id ? { ...condition, q: next } : condition));
    question.id = next;
    return true;
  }

  originalId(question: QuestionTreeQuestion): string | undefined {
    return this.originalQuestions.get(question)?.id;
  }

  deletedAnswerChange(index: number, row: number) {
    const question = this.questions[index];
    const answer = this.originalAnswers.get(question.answers[row]);
    const id = this.originalId(question);
    if (!id || !answer || question.answers.some((other, i) => i !== row && other.value === answer.value)) return;
    return { kind: 'answer' as const, question: id, oldValue: answer.value };
  }

  answerChanges() {
    return this.questions.flatMap(question => {
      const original = this.originalQuestions.get(question);
      if (!original) return [];
      return original.answers.flatMap(before => {
        const after = question.answers.find(answer => this.originalAnswers.get(answer) === before);
        if (before.value === after?.value || (!after && question.answers.some(answer => answer.value === before.value)))
          return [];
        const trimCollision =
          !!after &&
          (question.answers.some(other => other !== after && trimAnswer(other.value) === trimAnswer(after.value)) ||
            original.answers.some(other => other !== before && trimAnswer(other.value) === trimAnswer(before.value)));
        return [
          {
            kind: 'answer' as const,
            question: original.id,
            oldValue: before.value,
            newValue: after?.value,
            trimCollision,
          },
        ];
      });
    });
  }

  questionChanges() {
    return this.questions.flatMap(question => {
      const oldValue = this.originalId(question);
      return oldValue && oldValue !== question.id ? [{ oldValue, newValue: question.id }] : [];
    });
  }

  addQuestion(rule: TreeRule = { op: 'true' }): number {
    const questions = (this.config.questions ??= []);
    questions.push({
      id: newTreeValue(
        'question',
        questions.map(question => question.id)
      ),
      label: 'New question',
      answersMin: 1,
      answersMax: 1,
      answers: [
        { value: 'yes', label: 'Yes' },
        { value: 'no', label: 'No' },
      ],
      rules: rule,
    });
    this.generatedIds.add(questions.at(-1)!);
    return questions.length - 1;
  }

  private retainKey<T extends { labelKey?: string; label?: string | null }>(
    target: T,
    original: T | undefined,
    initialKey: string,
    nextKey: string
  ): void {
    if (original && Object.hasOwn(original, 'labelKey')) target.labelKey = original.labelKey;
    else if (target.label?.startsWith('@') || initialKey === nextKey) delete target.labelKey;
    else target.labelKey = initialKey;
  }

  private rewriteRules(replace: (condition: TreeCondition) => TreeRule): void {
    for (const other of this.questions) {
      other.rules = rewriteTreeRule(other.rules, replace)!;
      const pending = this.pendingRules.get(other);
      if (pending) this.pendingRules.set(other, rewriteTreeRule(pending, replace)!);
    }
  }

  renameQuestion(index: number, id: string): boolean {
    const question = this.questions[index];
    if (!id.trim() || this.questions.some((other, row) => row !== index && other.id === id)) return false;
    this.generatedIds.delete(question);
    if (question.id === id) return true;
    const before = question.id;
    const original = this.originalQuestions.get(question);
    const oldId = original?.id ?? before;
    this.retainKey(
      question,
      original,
      questionTreeTextKey(this.name, oldId, 'label'),
      questionTreeTextKey(this.name, id, 'label')
    );
    if (original && Object.hasOwn(original, 'helpKey')) question.helpKey = original.helpKey;
    else if (oldId === id) delete question.helpKey;
    else question.helpKey = questionTreeTextKey(this.name, oldId, 'help');
    for (const answer of question.answers) {
      const prior = this.originalAnswers.get(answer);
      this.retainKey(
        answer,
        prior,
        questionTreeTextKey(this.name, oldId, 'label', prior?.value ?? answer.value),
        questionTreeTextKey(this.name, id, 'label', answer.value)
      );
    }
    question.id = id;
    this.rewriteRules(condition => (condition.q === before ? { ...condition, q: id } : condition));
    return true;
  }

  private setLabel<T extends { label?: string | null; labelKey?: string }>(
    target: T,
    original: T | undefined,
    label: string | undefined,
    key: string,
    fallback: string
  ): void {
    const originalLabel = original?.label;
    const inline = originalLabel?.trim() && !originalLabel.startsWith('@');
    const initial = inline
      ? originalLabel
      : this.translate(originalLabel?.startsWith('@') ? originalLabel : key, fallback);
    if (label === initial && original && Object.hasOwn(original, 'label')) target.label = original.label;
    else if (label === undefined && original?.label?.startsWith('@')) target.label = original.label;
    else if (label === undefined || (label === initial && original)) delete target.label;
    else target.label = label;
    if (label !== undefined && original?.label?.startsWith('@') && target.label !== original.label) {
      target.labelKey = original.label;
    } else if (original?.label?.startsWith('@')) {
      if (Object.hasOwn(original, 'labelKey')) target.labelKey = original.labelKey;
      else delete target.labelKey;
    }
  }

  setPrompt(index: number, value: string | undefined, tree: TreeInspection): void {
    const question = this.questions[index];
    const original = this.originalQuestions.get(question);
    this.setLabel(
      question,
      original,
      value,
      tree.questions[index].promptKey,
      readableLabel(original?.id ?? question.id)
    );
  }

  setHelp(index: number, value: string | undefined, tree: TreeInspection): void {
    const question = this.questions[index];
    const original = this.originalQuestions.get(question);
    const translated = this.translate(tree.questions[index].helpKey, '');
    if (value === original?.help || value === translated || value === undefined) {
      if (original && Object.hasOwn(original, 'help') && value === original.help) question.help = original.help;
      else delete question.help;
    } else question.help = value;
  }

  setAnswerLabel(index: number, row: number, value: string | undefined, tree: TreeInspection): void {
    const answer = this.questions[index].answers[row];
    const display = tree.questions[index].answers[row];
    const original = this.originalAnswers.get(answer);
    this.setLabel(answer, original, value, display.key, readableLabel(original?.value ?? answer.value));
  }

  renameAnswer(index: number, row: number, value: string): boolean {
    const question = this.questions[index];
    const answer = question.answers[row];
    if (!value.trim() || question.answers.some((other, position) => position !== row && other.value === value))
      return false;
    const before = answer.value;
    if (before === value) return true;
    const original = this.originalAnswers.get(answer);
    this.retainKey(
      answer,
      original,
      questionTreeTextKey(this.name, this.originalId(question) ?? question.id, 'label', original?.value ?? before),
      questionTreeTextKey(this.name, question.id, 'label', value)
    );
    answer.value = value;
    this.rewriteRules(condition =>
      condition.q === question.id && condition.a.includes(before)
        ? { ...condition, a: condition.a.map(stored => (stored === before ? value : stored)) }
        : condition
    );
    return true;
  }

  deleteAnswer(index: number, row: number, label: string): void {
    const question = this.questions[index];
    const candidate = deleteTreeAnswer(this.config, this.inspect(), index, row, 'keep');
    const [answer] = question.answers.splice(row, 1);
    for (const position of candidate.rewritten) {
      const target = this.questions[position];
      target.rules = candidate.config.questions[position].rules;
      this.pendingRules.delete(target);
    }
    if (this.originalAnswers.has(answer)) this.answerNotes.set(answer, { question, label });
  }

  setOutcome(answer: QuestionTreeQuestionAnswer, value: string): void {
    if (value) answer.outcome = value;
    else if (this.originalAnswers.get(answer)?.outcome === '') answer.outcome = '';
    else delete answer.outcome;
  }

  setTag(answer: QuestionTreeQuestionAnswer, group: string, value: string): void {
    if (value)
      Object.defineProperty((answer.meta ??= {}), group, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    else if (answer.meta) {
      delete answer.meta[group];
      if (!Object.keys(answer.meta).length && !this.originalAnswers.get(answer)?.meta) delete answer.meta;
    }
  }

  replaceUsage(group: string | undefined, before: string, after: string): void {
    for (const question of this.questions) {
      for (const answer of question.answers) {
        if (group === undefined && answer.outcome === before) this.setOutcome(answer, after);
        else if (group !== undefined && answer.meta?.[group] === before) this.setTag(answer, group, after);
      }
    }
  }

  review(tree: TreeInspection, skipRules = new Set<number>()): TreeReviewItem[] {
    if (!this.changed) return [];
    const result: TreeReviewItem[] = [];
    const renames = this.answerChanges().filter(change => change.newValue !== undefined);
    const follows = new Map<(typeof renames)[number], string[]>();
    const automatic = new Set<number>();
    for (const { index } of tree.questions) {
      const current = this.questions[index];
      const original = this.originalQuestions.get(current);
      if (!original || skipRules.has(index) || !renames.length) continue;
      const used = new Set<(typeof renames)[number]>();
      const updated = rewriteTreeRule(original.rules, condition => {
        const a = condition.a.map(value => {
          const change = renames.find(item => item.question === condition.q && item.oldValue === value);
          if (!change) return value;
          used.add(change);
          return change.newValue!;
        });
        return { ...condition, a };
      });
      if (used.size && json(updated) === json(current.rules)) {
        automatic.add(index);
        for (const change of used) follows.set(change, [...(follows.get(change) ?? []), 'Q' + (index + 1)]);
      }
    }
    for (const question of tree.questions) {
      const current = this.questions[question.index];
      const original = this.originalQuestions.get(current);
      const add = (text: string, warning = false) => result.push({ text, question: question.index, warning });
      const number = 'Q' + (question.index + 1);
      if (!original) {
        const answers = question.answers.map(
          answer => '“' + answer.label + '” → ' + (answer.outcomeLabel ?? 'No outcome')
        );
        add(
          endTreeSentence('Add ' + questionLabel(question)) +
            ' ' +
            answers.join(', ') +
            '. ' +
            endTreeSentence(question.rule)
        );
        continue;
      }
      if (original.id !== current.id) add(`Rename ${number} from “${original.id}” to “${current.id}”.`);
      if (json(current.label) !== json(original.label)) add(`Change the prompt for ${number} to “${question.prompt}”.`);
      if (json(current.help) !== json(original.help)) add(`Change help text for ${number}.`);
      if (current.answersMin !== original.answersMin || current.answersMax !== original.answersMax) {
        add(`Change selection for ${number} to ${question.selection}.`);
      }
      if (
        !skipRules.has(question.index) &&
        !automatic.has(question.index) &&
        json(current.rules) !== json(original.rules)
      ) {
        const prior = original.rules;
        const currentRule = current.rules;
        const removedRequirement =
          prior.op === 'and' &&
          prior.args.length > 1 &&
          (currentRule.op === 'and' ? currentRule.args : [currentRule]).every(child =>
            prior.args.some(before => json(before) === json(child))
          ) &&
          (currentRule.op !== 'and' || currentRule.args.length < prior.args.length);
        add(
          endTreeSentence(
            `Change the rule for ${number}. ${question.rule === 'Always shown' ? number + ' now always shows' : question.rule}`
          ) +
            (removedRequirement || question.rule === 'Always shown'
              ? ' ' + ruleAudience(question.rule, number) + '.'
              : '')
        );
      }
      for (const [row, answer] of current.answers.entries()) {
        const before = this.originalAnswers.get(answer);
        const label = shortTreeAnswer(question.answers[row].label);
        if (!before) add(`Add answer “${label}” to ${number} → ${question.answers[row].outcomeLabel ?? 'No outcome'}.`);
        else if (answer.value !== before.value) {
          const change = renames.find(item => item.question === original.id && item.oldValue === before.value);
          const targets = change && follows.get(change);
          add(
            `Change the stored value for ${number} answer “${label}” from “${visibleStoredValue(before.value)}” to “${visibleStoredValue(answer.value)}”.` +
              (targets ? ' Rules for ' + targets.join(', ') + ' follow the new value.' : '')
          );
        }
        if (
          before &&
          (answer.label !== before.label ||
            answer.outcome !== before.outcome ||
            json(answer.meta) !== json(before.meta))
        ) {
          const settings = [
            answer.label !== before.label && 'label',
            answer.outcome !== before.outcome && 'outcome',
            json(answer.meta) !== json(before.meta) && 'tags',
          ]
            .filter(Boolean)
            .join(', ');
          add(`Change ${settings} for ${number} answer “${label}”.`);
        }
      }
      const priorOrder = current.answers.flatMap(answer => {
        const source = this.originalAnswers.get(answer);
        return source ? [original.answers.indexOf(source)] : [];
      });
      if (priorOrder.some((value, index) => index > 0 && priorOrder[index - 1] > value))
        add(`Reorder answers for ${number}.`);
    }
    for (const note of this.answerNotes.values()) {
      const index = this.questions.indexOf(note.question);
      if (index < 0) continue;
      result.push({
        text: `Delete answer “${shortTreeAnswer(note.label)}” from Q${index + 1}.`,
        destructive: true,
        question: index,
      });
    }
    const order = this.questions.flatMap(question => {
      const original = this.originalQuestions.get(question);
      return original ? [this.source.questions!.indexOf(original)] : [];
    });
    if (order.some((row, index) => index > 0 && order[index - 1] > row))
      result.push({ text: 'Change the question order.' });
    if (json(this.config.availableOutcomes) !== json(this.source.availableOutcomes)) {
      const order = this.source.availableOutcomes?.map(outcome => outcome.value) ?? [];
      const moved = this.outcomes.flatMap((high, index) =>
        this.outcomes
          .slice(0, index)
          .flatMap((low, lower) =>
            order.includes(high.value) && order.indexOf(high.value) < order.indexOf(low.value)
              ? [tree.outcomes[index].name + ' now ranks above ' + tree.outcomes[lower].name + '.']
              : []
          )
      );
      result.push({
        text: [
          ...moved,
          'Outcome ladder (lowest to highest) ' + tree.outcomes.map(outcome => outcome.name).join(', ') + '.',
        ].join(' '),
      });
    }
    if (json(this.config.availableMeta) !== json(this.source.availableMeta))
      result.push({ text: 'Change the metadata groups and tags.' });
    return groupTreeChanges(result);
  }
}

export function groupTreeChanges(items: TreeReviewItem[]): TreeReviewItem[] {
  const result: TreeReviewItem[] = [];
  for (const item of items) {
    const prior = item.question === undefined ? undefined : result.find(row => row.question === item.question);
    if (!prior) result.push({ ...item });
    else {
      prior.text += ' ' + item.text;
      prior.destructive ||= item.destructive;
      prior.note = item.note ?? prior.note;
    }
  }
  return result;
}
