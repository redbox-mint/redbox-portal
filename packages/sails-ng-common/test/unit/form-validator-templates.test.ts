import assert from 'node:assert/strict';
import jsonata from 'jsonata';
import {
  currentFormValidatorExpression,
  formValidatorTemplateExpression,
  recogniseFormValidatorTemplate,
} from '../../src/config/form-validator-templates';

describe('Form validator templates', () => {
  it('checks calendar order, allowing missing dates and rejecting invalid or equal dates', async () => {
    const paths = [['date.start'], ['project', 'end']];
    const source = formValidatorTemplateExpression('date-order', paths);
    const check = jsonata(source);
    assert.deepEqual(recogniseFormValidatorTemplate(source), { kind: 'date-order', paths });
    for (const [start, end, result] of [
      [undefined, undefined, true],
      [null, '2026-04-01', true],
      ['2026-04-01', '  ', true],
      ['2024-02-29', '2024-03-01', true],
      ['2023-02-29', '2023-03-01', false],
      ['2024-04-31', undefined, false],
      ['2024-13-01', '2025-01-01', false],
      ['2024-05-03', '2024-05-03T21:32:20.567Z', false],
      ['2024-05-03', '2024-05-02', false],
      ['2024-05-03', '2024-05-04T00:00:00+12:00', true],
      ['2024-05-03', '2024-05-04T24:00:00Z', false],
    ])
      assert.equal(await check.evaluate({ 'date.start': start, project: { end } }), result);
    assert.equal(recogniseFormValidatorTemplate(source.replace(' > ', ' >= ')), undefined);
  });

  it('counts only nonblank text for either presence policy and supports nested literal keys', async () => {
    const paths = [['a"b'], ['nested', 'x.y'], ['third']];
    const expression = (kind: 'presence-any' | 'presence-all') => {
      const source = formValidatorTemplateExpression(kind, paths);
      assert.deepEqual(recogniseFormValidatorTemplate(source), { kind, paths });
      return jsonata(source);
    };
    const any = expression('presence-any');
    const all = expression('presence-all');
    for (const [sample, expectedAny, expectedAll] of [
      [{}, false, false],
      [{ 'a"b': '\u00a0\t \n' }, false, false],
      [{ 'a"b': true, nested: { 'x.y': 1 }, third: [] }, false, false],
      [{ 'a"b': '  answer  ', nested: { 'x.y': '  ' } }, true, false],
      [{ 'a"b': 'A', nested: { 'x.y': 'B' }, third: 'C' }, true, true],
    ] as const) {
      assert.equal(await any.evaluate(sample), expectedAny);
      assert.equal(await all.evaluate(sample), expectedAll);
    }
  });

  for (const ancestors of [[], ['group'], ['group', 'subgroup']]) {
    for (const count of [1, 2, 3]) {
      it(`counts ${count} selected answer(s) at path depth ${ancestors.length + 1}`, async () => {
        const keys = ['a', 'b', 'c'].slice(0, count);
        const paths = keys.map((key) => [...ancestors, key]);
        const wrap = (answers: Record<string, string>) =>
          ancestors.reduceRight<object>((child, key) => ({ [key]: child }), answers);
        const every = jsonata(formValidatorTemplateExpression('presence-all', paths));
        const any = jsonata(formValidatorTemplateExpression('presence-any', paths));
        for (let answered = 0; answered <= count; answered++) {
          const answers = Object.fromEntries(keys.slice(0, answered).map((key) => [key, 'answered']));
          const withWhitespace = Object.fromEntries(keys.map((key) => [key, answers[key] ?? ' \t\u00a0\n']));
          for (const sample of [wrap(answers), wrap(withWhitespace)]) {
            assert.equal(await every.evaluate(sample), answered === count);
            assert.equal(await any.evaluate(sample), answered > 0);
          }
        }
      });
    }
  }

  it('corrects older generated expressions while leaving a custom expression unchanged', async () => {
    const paths = [
      ['group', 'a'],
      ['group', 'b'],
    ];
    for (const kind of ['presence-any', 'presence-all'] as const) {
      const current = formValidatorTemplateExpression(kind, paths);
      const legacy = current.replace(
        '$sum([$map($paths, function($path) { $present($path) ? 1 : 0 })])',
        '$count($filter($paths, $present))',
      );
      assert.deepEqual(recogniseFormValidatorTemplate(legacy), { kind, paths });
      assert.equal(currentFormValidatorExpression(legacy), current);
      assert.equal(
        await jsonata(currentFormValidatorExpression(legacy)).evaluate({ group: { a: 'A' } }),
        kind === 'presence-any',
      );
      const custom = legacy.replace('function($path)', 'function($path) ');
      assert.equal(currentFormValidatorExpression(custom), custom);
    }
  });
});
