import { expect } from 'chai';
import jsonata from 'jsonata';
import { generatedRulePair, type GeneratedRuleCondition } from '../../src/config/generated-form-rules';
import { evaluateRequiredWhen, requiredPredicates, requiredWhenFromRule } from '../../src/validation/required-when';

describe('Conditional Required', () => {
  const materials: GeneratedRuleCondition = {
    path: ['materials.code'],
    kind: 'code-list',
    comparison: 'includes',
    answer: 'other',
  };
  const yes: GeneratedRuleCondition = { path: ['nested', 'involved'], kind: 'boolean', comparison: 'is', answer: true };
  const tree: GeneratedRuleCondition = { path: ['tree'], kind: 'tree', comparison: 'includes', answer: 'other' };
  const date: GeneratedRuleCondition = { path: ['date'], kind: 'date', comparison: 'is', answer: '2026-12-03' };
  const number: GeneratedRuleCondition = { path: ['number'], kind: 'number', comparison: 'is', answer: 0 };

  it('matches canonical visibility for valid scalar, list, date, tree and AND inputs', async () => {
    const run = async (conditions: GeneratedRuleCondition[], rows: unknown[][]) => {
      const expression = jsonata(
        generatedRulePair('show-when', 'show-when-condition', conditions)[0].config.condition!,
      );
      const required = requiredWhenFromRule(conditions)!;
      const predicates = requiredPredicates(required)!;
      for (const values of rows) {
        const formData = Object.fromEntries(
          conditions.map(({ path }, index) => [
            path[0],
            path.length > 1 ? { [path[1]]: values[index] } : values[index],
          ]),
        );
        const result = evaluateRequiredWhen(required, (path) => {
          const index = predicates.findIndex(
            (predicate) => JSON.stringify(predicate.sourcePath) === JSON.stringify(path),
          );
          return { kind: predicates[index].valueKind, value: values[index] };
        });
        expect(result).to.equal((await expression.evaluate({ formData })) ? 'applies' : 'skipped');
      }
    };
    await run(
      [materials, yes, tree],
      [undefined, [], ['other']].flatMap((list) =>
        [undefined, false, true].flatMap((involved) =>
          [[], [{ notation: 'other' }]].map((selection) => [list, involved, selection]),
        ),
      ),
    );
    await run([date], [[undefined], [null], [''], ['2026-12-03'], ['2026-12-02']]);
    await run([number], [[0], [1], [null]]);
  });

  it('fails strict for absent bindings, malformed answers, unsafe paths and unsupported clauses', () => {
    const condition = requiredWhenFromRule([materials, yes])!;
    const result = (value: unknown) =>
      evaluateRequiredWhen(condition, (path) => (path.length === 1 ? { kind: 'code-list', value } : undefined));
    expect(result([])).to.equal('invalid');
    expect(result(['archive', 5])).to.equal('invalid');
    expect(
      evaluateRequiredWhen(requiredWhenFromRule([tree]), () => ({ kind: 'tree-list', value: [{ value: 'other' }] })),
    ).to.equal('invalid');
    expect(
      evaluateRequiredWhen(requiredWhenFromRule([materials]), () => ({ kind: 'code-list', value: undefined })),
    ).to.equal('skipped');
    const first = requiredPredicates(condition)![0];
    for (const item of [
      null,
      [],
      { all: [] },
      { all: [first, first, first, first] },
      { ...first, sourcePath: ['constructor'] },
    ])
      expect(
        evaluateRequiredWhen(item, () => {
          throw new Error('invalid config was resolved');
        }),
      ).to.equal('invalid');
  });
});
