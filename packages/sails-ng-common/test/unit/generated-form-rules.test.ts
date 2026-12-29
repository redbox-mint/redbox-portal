import { expect } from 'chai';
import jsonata from 'jsonata';
import {
  generatedRulePair,
  readGeneratedRulePair,
  ruleTest,
  type GeneratedRuleCondition,
} from '../../src/config/generated-form-rules';

describe('Generated form rules', () => {
  const materials: GeneratedRuleCondition = {
    path: ['material.code'],
    kind: 'code-list',
    comparison: 'includes',
    answer: 'other',
  };
  const involved: GeneratedRuleCondition = {
    path: ['physical'],
    kind: 'boolean',
    comparison: 'is',
    answer: true,
  };
  const tree: GeneratedRuleCondition = {
    path: ['container', 'key with "; ) and ('],
    kind: 'tree',
    comparison: 'includes',
    answer: 'a"b',
  };

  it('serializes the exact guarded list comparison and inverse', () => {
    const positive = '($v := $lookup(formData, "material.code"); $type($v) = "array" ? ("other" in $v) : false)';
    const pair = generatedRulePair('show-when', 'show-when-material', [materials]);
    expect(pair).to.deep.equal([
      {
        name: 'show-when-material',
        config: {
          condition: positive,
          conditionKind: 'jsonata',
          target: 'field.visible',
          template: 'true',
          runOnFormReady: true,
        },
      },
      {
        name: 'show-when-material-otherwise',
        config: {
          condition: `$not(${positive})`,
          conditionKind: 'jsonata',
          target: 'field.visible',
          template: 'false',
          runOnFormReady: true,
        },
      },
    ]);
  });

  it('recognizes a nested, escaped three-test conjunction and evaluates each truth-table state', async () => {
    const conditions = [materials, involved, tree];
    const pair = generatedRulePair('hide-when', 'hide-when-material-conditions', conditions);
    const resolved = (path: string[]) =>
      conditions.find((item) => JSON.stringify(item.path) === JSON.stringify(path))?.kind;
    expect(readGeneratedRulePair(pair, 0, resolved)?.conditions).to.deep.equal(conditions);
    const match = jsonata(pair[0].config.condition!);
    const other = jsonata(pair[1].config.condition!);
    for (const material of [[], ['other'], 'other']) {
      for (const physical of [undefined, false, true]) {
        for (const treeSelection of [[], [{ notation: 'a"b' }], ['a"b']] as const) {
          const formData = { 'material.code': material, physical, container: { 'key with "; ) and (': treeSelection } };
          const expected =
            Array.isArray(material) &&
            material.length > 0 &&
            physical === true &&
            treeSelection.length > 0 &&
            typeof treeSelection[0] === 'object';
          expect(await match.evaluate({ formData })).to.equal(expected);
          expect(await other.evaluate({ formData })).to.equal(!expected);
        }
      }
    }
  });

  it('rejects authored details, colliding names, wrong source shape and non-adjacent rules', () => {
    const [first, inverse] = generatedRulePair('show-when', 'show-when-material', [materials]);
    expect(readGeneratedRulePair([{ ...first, description: 'Keep me' }, inverse], 0)).to.equal(undefined);
    expect(readGeneratedRulePair([first, { ...inverse, config: { ...inverse.config, extra: false } }], 0)).to.equal(
      undefined,
    );
    expect(readGeneratedRulePair([first, inverse, first], 0)).to.equal(undefined);
    expect(readGeneratedRulePair([first, {}, inverse], 0)).to.equal(undefined);
    expect(readGeneratedRulePair([first, inverse], 0, () => 'string')).to.equal(undefined);
    expect(readGeneratedRulePair([first, inverse], 0, () => 'code-list')?.conditions).to.deep.equal([materials]);
  });

  it('treats null, absent, empty text and empty lists as blank and preserves zero, false and spaces', async () => {
    const blank = jsonata(ruleTest({ path: ['source'], kind: 'string', comparison: 'empty' }));
    for (const source of [undefined, null, '', []])
      expect(await blank.evaluate({ formData: { source } })).to.equal(true);
    for (const source of [false, 0, ' ', [{}]]) expect(await blank.evaluate({ formData: { source } })).to.equal(false);
  });

  it('compares real ISO calendar strings strictly and retains string numeric answers', async () => {
    const before = jsonata(ruleTest({ path: ['source'], kind: 'date', comparison: 'before', answer: '2026-12-03' }));
    for (const [source, result] of [
      ['2026-12-02', true],
      ['2026-12-03', false],
      ['12/02/2026', false],
      [null, false],
    ]) {
      expect(await before.evaluate({ formData: { source } })).to.equal(result);
    }
    const numericText = jsonata(ruleTest({ path: ['source'], kind: 'string', comparison: 'is', answer: '09' }));
    expect(await numericText.evaluate({ formData: { source: '09' } })).to.equal(true);
    expect(await numericText.evaluate({ formData: { source: 9 } })).to.equal(false);
  });
});
