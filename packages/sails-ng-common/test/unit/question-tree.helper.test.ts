import { deepEqual, equal, match } from 'node:assert/strict';
import { QuestionTreeHelper } from '../../src/config/component/question-tree.helper.js';
import type { QuestionTreeQuestion } from '../../src/config/component/question-tree.outline.js';
import { nothingLogger } from '../../src/logger.model.js';

const helper = new QuestionTreeHelper(nothingLogger);
const question = (id: string, rules: QuestionTreeQuestion['rules'] = { op: 'true' }): QuestionTreeQuestion => ({
  id,
  answersMin: 1,
  answersMax: 1,
  answers: [{ value: 'yes' }],
  rules,
});
const refers = (q: string) => ({ op: 'in' as const, q, a: ['yes'] });

describe('Question tree validation', () => {
  it('reports all cyclic participants without marking acyclic dependants', () => {
    const result = helper.validateQuestions([
      question('a', { op: 'or', args: [refers('b'), refers('c')] }),
      question('b', refers('a')),
      question('c', refers('b')),
      question('dependant', refers('a')),
      question('self', refers('self')),
    ]);
    deepEqual([...result.cyclicQuestionIds], ['a', 'b', 'c', 'self']);
    match(result.errors[0], /cycle involving a, b, c, self/);
  });

  it('detects duplicate ids before building the answer map and safely reports missing rule sources', () => {
    const result = helper.validateQuestions([question('start'), question('start'), question('__proto__')]);
    deepEqual([...result.duplicateQuestionIds], ['start']);
    equal(result.errors.length, 1);
    const unknown = helper.validateQuestion(
      question('followup', refers('toString')),
      0,
      [],
      {},
      result.questionAnswerValuesMap
    );
    equal(unknown.length, 1);
    match(unknown[0], /invalid question id 'toString'/);
  });
});
