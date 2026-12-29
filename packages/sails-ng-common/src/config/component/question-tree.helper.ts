import {
  QuestionTreeFieldComponentDefinitionOutline,
  QuestionTreeFieldComponentConfigFrame,
  QuestionTreeMeta,
  QuestionTreeModelValueType,
  QuestionTreeOutcome,
  QuestionTreeOutcomeInfo,
  QuestionTreeOutcomeInfoKey,
  QuestionTreeQuestion,
  QuestionTreeQuestionRules,
} from './question-tree.outline';
import { AvailableFormComponentDefinitionFrames } from '../dictionary.outline';
import { ReusableFormComponentDefinitionFrame } from './reusable.outline';
import { LineagePaths } from '../names/naming-helpers';
import { ILogger } from '../../logger.model';
import { guessType } from '../helpers';

export class QuestionTreeHelper {
  private readonly logName = 'QuestionTreeHelper';
  private readonly logger: ILogger;

  constructor(logger: ILogger) {
    this.logger = logger;
  }

  public validateQuestions(questions: QuestionTreeQuestion[]) {
    // Prepare question and answer info to assist checking for valid structure
    const questionAnswerValuesMap: Record<string, string[]> = Object.create(null);
    const duplicateQuestionIds = new Set<string>();
    for (const question of questions) {
      if (Object.hasOwn(questionAnswerValuesMap, question.id)) duplicateQuestionIds.add(question.id);
      questionAnswerValuesMap[question.id] = question.answers.map((answer) => answer.value);
    }

    const errors: string[] = [];
    if (duplicateQuestionIds.size > 0) {
      errors.push(`Question ids must be unique, these were not ${Array.from(duplicateQuestionIds).sort().join(', ')}.`);
    }

    const cyclicQuestionIds = questionTreeCycles(questions);
    if (cyclicQuestionIds.size) {
      errors.push(`Question rules contain a cycle involving ${[...cyclicQuestionIds].sort().join(', ')}.`);
    }
    return { errors, questionAnswerValuesMap, duplicateQuestionIds, cyclicQuestionIds };
  }

  /**
   * Validate a question tree's questions to ensure they are internally consistent.
   * @param question A question tree question definition.
   * @param questionIndex The question index.
   * @param availableOutcomeValues The available outcome ids.
   * @param availableMeta The available meta data.
   * @param questionAnswerValuesMap A map of question answer values.
   * @return An array of errors, an empty array indicates no errors.
   */
  public validateQuestion(
    question: QuestionTreeQuestion,
    questionIndex: number,
    availableOutcomeValues: string[],
    availableMeta: QuestionTreeMeta,
    questionAnswerValuesMap: { [k: string]: string[] },
    plainLanguage = false,
  ): string[] {
    const id = question.id;
    const answersMin = question.answersMin;
    const answersMax = question.answersMax;
    const answers = question.answers;
    const rules = question.rules;

    const errors: string[] = [];
    const report = (diagnostic: string, guidance: string) => errors.push(plainLanguage ? guidance : diagnostic);

    // validate question structure
    if (!id) {
      report(`Question ${questionIndex + 1} has no id.`, 'Give this question a unique ID.');
    }

    const msgQ = `Question ${questionIndex + 1} '${id}'`;
    if (answersMin < 1 || answersMin > answersMax) {
      report(
        `${msgQ} answer min (${answersMin}) must be 1 or greater and equal or less than max (${answersMax}).`,
        `Set the minimum number of answers to at least 1 and no more than the maximum (${answersMax}).`,
      );
    }
    if (answersMax < 1 || answersMin > answersMax || answersMax > answers.length) {
      report(
        `${msgQ} answer max (${answersMax}) must be 1 or greater, equal or greater than min (${answersMin}), and equal or less than the number of answers (${answers.length}).`,
        `Set the maximum number of answers between the minimum (${answersMin}) and the number offered (${answers.length}).`,
      );
    }
    if (answers.length < 1) {
      report(`${msgQ} must have at least one answer.`, 'Add at least one answer.');
    }
    if (Object.keys(rules).length === 0) {
      // Must have at least one rule - add a rule that always matches, so the question always shows.
      rules.op = 'true';
    }

    // All answer outcome property keys and values must match a defined outcome.
    answers.forEach((answer, answerIndex) => {
      const outcome = answer.outcome;
      if (outcome && !availableOutcomeValues.includes(outcome)) {
        report(
          `${msgQ} answer ${answerIndex + 1} '${answer.value}' outcome is unknown '${outcome}', available are '${availableOutcomeValues.join(', ')}'.`,
          `Answer ${answerIndex + 1} uses an outcome that does not exist (${outcome}). Choose a configured outcome.`,
        );
      }

      const meta = answer.meta ?? {};
      for (const [metaKey, metaValue] of Object.entries(meta)) {
        if (!Object.hasOwn(availableMeta, metaKey)) {
          report(
            `${msgQ} answer ${answerIndex + 1} '${answer.value}' meta key is unknown '${metaKey}', available are '${Object.keys(availableMeta).join(', ')}'.`,
            `Answer ${answerIndex + 1} uses a tag group that does not exist (${metaKey}). Choose a configured group.`,
          );
        }
        if (
          Object.hasOwn(availableMeta, metaKey) &&
          availableMeta[metaKey] &&
          !Object.hasOwn(availableMeta[metaKey], metaValue)
        ) {
          report(
            `${msgQ} answer ${answerIndex + 1} '${answer.value}' meta key '${metaKey}' has unknown value '${metaValue}', available are '${Object.keys(availableMeta[metaKey]).join(', ')}'.`,
            `Answer ${answerIndex + 1} uses a tag that does not exist (${metaValue}). Choose a tag from ${metaKey}.`,
          );
        }
      }
    });

    // All rules that reference questions or answer values must use valid values.
    const rulesToCheck = [rules];
    while (rulesToCheck.length > 0) {
      const currentRule = rulesToCheck.shift();
      if (!currentRule) {
        continue;
      }
      switch (currentRule.op) {
        case 'true':
          continue;
        case 'and':
        case 'or':
          rulesToCheck.push(...currentRule.args);
          break;
        case 'in':
        case 'notin':
        case 'only':
          if (!Object.hasOwn(questionAnswerValuesMap, currentRule.q)) {
            report(
              `${msgQ} rule op '${currentRule.op}' references an invalid question id '${currentRule.q}'.`,
              `This rule refers to a question that does not exist (${currentRule.q}). Choose an existing question.`,
            );
            break;
          }
          const questionAnswers = questionAnswerValuesMap[currentRule.q];
          for (const ruleAnswerValue of currentRule.a) {
            if (!questionAnswers.includes(ruleAnswerValue)) {
              report(
                `${msgQ} rule op '${currentRule.op}' question '${currentRule.q}' references an invalid answer value '${ruleAnswerValue}'.`,
                `This rule refers to an answer that does not exist (${ruleAnswerValue}). Choose an answer from the referenced question.`,
              );
            }
          }
          break;
        default:
          // Setting currentRule to a variable typed with never ensures that all possible switch cases
          // are present. TypeScript compile will fail if there are any possible cases missing.
          const _unexpected: never = currentRule;
          report(
            `${msgQ} unknown rule ${JSON.stringify(_unexpected)}.`,
            'Replace the unrecognised rule with a supported condition.',
          );
          break;
      }
    }

    return errors;
  }

  /**
   * Transform a question tree question to a reusable form definition to be used in the form config.
   * @param name The question tree name.
   * @param lineagePath The question tree lineage path.
   * @param item The question tree component config.
   * @param modelData The full question tree model data.
   * @param questionId The question config to transform.
   * @param questions The questions config.
   * @return A reusable form definition representing the question and available answers.
   */
  public transformQuestionConfig(
    name: string,
    lineagePath: LineagePaths,
    item: QuestionTreeFieldComponentDefinitionOutline,
    modelData: unknown,
    questionId: string,
    questions: QuestionTreeQuestion[],
  ): ReusableFormComponentDefinitionFrame {
    if (!lineagePath.angularComponentsJsonPointer) {
      throw new Error(
        `${this.logName}: Did not provide lineage path JSON pointer ${JSON.stringify({
          name,
          lineagePath,
          item,
        })}`,
      );
    }
    if (modelData !== undefined && (guessType(modelData) !== 'object' || typeof modelData !== 'object')) {
      throw new Error(`${this.logName}: Expected model data to be an object, but got ${modelData}`);
    }

    const question = questions.find((q) => q.id === questionId);
    if (question === undefined) {
      throw new Error(`${this.logName}: Could not find question id ${questionId}`);
    }
    const id = questionId;
    const answersMax = question.answersMax;
    const answers = question.answers;

    const isVisible = isQuestionTreeQuestionActivated(id, questions, modelData as Record<string, unknown>);

    // build reusable component
    const hasOneAnswer = answersMax === 1;
    const componentOptions = answers.map((a) => {
      return {
        value: a.value,
        label: a.label?.trim() ? a.label : a.labelKey || questionTreeTextKey(name, id, 'label', a.value),
      };
    });
    const questionLabel = question.label?.trim()
      ? question.label
      : question.labelKey || questionTreeTextKey(name, id, 'label');
    const questionHelpText = question.help ?? question.helpKey ?? questionTreeTextKey(name, id, 'help');
    const componentAnswerOne: AvailableFormComponentDefinitionFrames = {
      overrides: { reusableFormName: 'questiontree-answer-one' },
      name: '',
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'questiontree_answer_one',
              overrides: { replaceName: id },
              layout: {
                class: 'DefaultLayout',
                config: { label: questionLabel, helpText: questionHelpText, visible: isVisible },
              },
              component: { class: 'RadioInputComponent', config: { options: componentOptions, visible: isVisible } },
            },
          ],
        },
      },
    };
    const componentAnswerMore: AvailableFormComponentDefinitionFrames = {
      overrides: { reusableFormName: 'questiontree-answer-one-more' },
      name: '',
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'questiontree_answer_one_more',
              overrides: { replaceName: id },
              layout: {
                class: 'DefaultLayout',
                config: { label: questionLabel, helpText: questionHelpText, visible: isVisible },
              },
              component: { class: 'CheckboxInputComponent', config: { options: componentOptions, visible: isVisible } },
            },
          ],
        },
      },
    };
    return hasOneAnswer ? componentAnswerOne : componentAnswerMore;
  }
}

export function questionTreeTextKey(name: string, id: string, type: 'label' | 'help', value?: string): string {
  const prefix = (name ?? '').trim().replace(/^@+/, '') || 'questiontree';
  return `@${prefix}-item-${id}${value === undefined ? '' : '-' + value}-${type}`;
}

/**
 * Determine whether a question should be 'activated' based on the provided question tree form model data.
 * - An activated question is visible and can have a non-null data model. A question is active if its rules evaluate to true.
 * - A deactivated question is not visible and its form model data must be null.
 * @param questionId The question id.
 * @param questions The questions config.
 * @param data The current question tree form data.
 */
export function isQuestionTreeQuestionActivated(
  questionId: string,
  questions: QuestionTreeQuestion[],
  data: Record<string, unknown>,
): boolean {
  const questionIdsToCheck = [questionId];
  while (questionIdsToCheck.length > 0) {
    const currentQuestionId = questionIdsToCheck.shift();
    const currentQuestion = questions.find((q) => q.id === currentQuestionId);
    if (currentQuestion === undefined) {
      return false;
    }

    const rulesToCheck = [currentQuestion?.rules];
    while (rulesToCheck.length > 0) {
      const currentRule = rulesToCheck.shift();
      if (currentRule === undefined) {
        return false;
      }

      if (!isQuestionTreeQuestionRuleTrue(currentRule, data)) {
        return false;
      }
      switch (currentRule?.op) {
        case 'true':
          continue;
        case 'and':
          rulesToCheck.push(...currentRule.args);
          continue;
        case 'or':
          rulesToCheck.push(...currentRule.args.filter((rule) => isQuestionTreeQuestionRuleTrue(rule, data)));
          continue;
        case 'in':
        case 'notin':
        case 'only':
          if (currentRule.q) {
            questionIdsToCheck.push(currentRule.q);
          }
          continue;
        default:
          throw new Error(`Unknown question tree question rule ${JSON.stringify(currentRule)}.`);
      }
    }
  }
  return true;
}

/**
 * Determine whether a rule is true given the data.
 * @param rule The question tree question rule to check.
 * @param data The question tree data.
 */
export function isQuestionTreeQuestionRuleTrue(
  rule: QuestionTreeQuestionRules,
  data: Record<string, unknown>,
): boolean {
  switch (rule.op) {
    case 'true':
      return true;

    case 'and':
      return rule.args.every((rule) => isQuestionTreeQuestionRuleTrue(rule, data));

    case 'or':
      return rule.args.some((rule) => isQuestionTreeQuestionRuleTrue(rule, data));

    case 'in':
      const valueIn = data?.[rule.q] ?? '';
      const actualIn = Array.isArray(valueIn) ? valueIn : [valueIn];
      const expectedIn = Array.isArray(rule.a) ? rule.a : [rule.a];
      return expectedIn.every((e) => actualIn.filter((a) => !!a).includes(e));

    case 'notin':
      const valueNotIn = data?.[rule.q] ?? '';
      const actualNotIn = Array.isArray(valueNotIn) ? valueNotIn : [valueNotIn];
      const expectedNotIn = Array.isArray(rule.a) ? rule.a : [rule.a];
      return expectedNotIn.every((e) => !actualNotIn.filter((a) => !!a).includes(e));

    case 'only':
      const valueOnly = data?.[rule.q] ?? '';
      const actualOnly = Array.isArray(valueOnly) ? valueOnly : [valueOnly];
      const expectedOnly = Array.isArray(rule.a) ? rule.a : [rule.a];
      return (
        actualOnly.length === expectedOnly.length &&
        expectedOnly.every((e) => actualOnly.filter((a) => !!a).includes(e)) &&
        actualOnly.every((a) => expectedOnly.filter((e) => !!e).includes(a))
      );

    default:
      throw new Error(`Unknown question tree question rule ${JSON.stringify(rule)}.`);
  }
}

/** Walk the leaf conditions of a question rule in their authored order. */
export function* questionTreeConditions(
  rule: QuestionTreeQuestionRules,
): Generator<Extract<QuestionTreeQuestionRules, { q: string }>> {
  if (!rule || typeof rule !== 'object') return;
  if ('q' in rule) yield rule;
  else if ('args' in rule && Array.isArray(rule.args)) {
    for (const child of rule.args) yield* questionTreeConditions(child);
  }
}

function questionTreeCycles(questions: QuestionTreeQuestion[]): Set<string> {
  const dependencies = new Map(
    questions.map((question) => [question.id, [...questionTreeConditions(question.rules)].map((rule) => rule.q)]),
  );
  return new Set(
    [...dependencies]
      .filter(([id, upstream]) => {
        const pending = [...upstream];
        const visited = new Set<string>();
        while (pending.length) {
          const next = pending.pop()!;
          if (next === id) return true;
          if (visited.has(next)) continue;
          visited.add(next);
          pending.push(...(dependencies.get(next) ?? []));
        }
        return false;
      })
      .map(([id]) => id),
  );
}

/**
 * Provide the question tree data model to calculate the outcome and metadata structure.
 * @param config The question tree component config that contains the available outcome and meta settings.
 * @param data The question tree data model.
 */
export function calculateQuestionTreeOutcomeInfo(
  config: QuestionTreeFieldComponentConfigFrame,
  data: QuestionTreeModelValueType,
): QuestionTreeOutcomeInfo | null {
  const availableOutcomes = Object.fromEntries((config.availableOutcomes ?? []).map((o) => [o.value, o]));
  const availableMeta = config.availableMeta ?? {};

  const availableOutcomeIndexes = Object.fromEntries(
    (config.availableOutcomes ?? []).map((a, index) => [a.value, index]),
  );
  const questions = config.questions ?? [];

  const collectedOutcomes = new Set<string>();
  const collectedMeta: { outcome: QuestionTreeOutcome; [key: string]: QuestionTreeOutcome }[] = [];

  const outcomeKeys: string[] = [QuestionTreeOutcomeInfoKey];

  // Collect the outcomes and meta.
  for (const [key, value] of Object.entries(data ?? {})) {
    if (outcomeKeys.includes(key)) {
      // ignore the outcome data model keys
      continue;
    }
    const question = questions.find((q) => q.id === key);
    if (question === undefined) {
      throw new Error(`QuestionTreeComponent: Unknown question id '${key}'.`);
    }
    const answers = question.answers.filter((a) => {
      if (Array.isArray(value)) {
        return value.includes(a.value);
      } else {
        return value === a.value;
      }
    });
    for (const answer of answers) {
      if (answer.outcome) {
        collectedOutcomes.add(answer.outcome);
        collectedMeta.push({
          outcome: availableOutcomes[answer.outcome],
          ...Object.fromEntries(
            Object.entries(answer.meta ?? {}).map(([metaKey, metaValue]) => [
              metaKey,
              { value: metaValue, label: availableMeta?.[metaKey]?.[metaValue] ?? null },
            ]),
          ),
        });
      }
    }
  }

  // Calculate the most sensitive outcome (0 = least, length - 1 = most).
  let outcome: QuestionTreeOutcome | null = null;
  for (const current of collectedOutcomes) {
    if (outcome === null) {
      outcome = availableOutcomes[current];
    } else {
      const prevIndex = availableOutcomeIndexes[outcome.value];
      const currentIndex = availableOutcomeIndexes[current];
      if (currentIndex > prevIndex) {
        outcome = availableOutcomes[current];
      }
    }
  }

  if (!outcome) {
    return null;
  }
  return { outcome: outcome, meta: collectedMeta };
}
