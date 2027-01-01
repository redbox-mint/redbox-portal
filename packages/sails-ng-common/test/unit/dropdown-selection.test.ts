import { deepStrictEqual, strictEqual } from 'node:assert';
import { applyDropdownSelections } from '../../src/config/dropdown-selection.js';

describe('dropdown defaults', () => {
  const base = { name: 'choice', componentClass: 'DropdownInputComponent', writesValue: true, children: [] };
  const group = { name: '', componentClass: 'GroupComponent', writesValue: true, children: [base] };
  const repeatable = {
    name: 'rows',
    componentClass: 'RepeatableComponent',
    writesValue: true,
    children: [],
    item: group,
  };

  it('starts missing and null dropdown answers blank', () => {
    deepStrictEqual(applyDropdownSelections([base], {}), { choice: '' });
    deepStrictEqual(applyDropdownSelections([base], { choice: null }), { choice: '' });
  });

  it('fills named groups and existing repeatable rows without creating extra rows', () => {
    const sample = { rows: [null, { choice: 'retired', note: 'Preserved' }], empty: [] };
    const draft = applyDropdownSelections(
      [{ ...group, name: 'group' }, repeatable, { ...repeatable, name: 'empty' }],
      sample
    );
    deepStrictEqual(draft, { group: { choice: '' }, rows: [{ choice: '' }, sample.rows[1]], empty: [] });
    strictEqual(draft.empty, sample.empty);
    strictEqual(sample.rows[0], null);
  });

  it('preserves stored codes and explicit empty values', () => {
    for (const choice of ['', 'second', 'retired']) {
      const sample = { choice };
      strictEqual(applyDropdownSelections([base], sample), sample);
    }
  });
});
