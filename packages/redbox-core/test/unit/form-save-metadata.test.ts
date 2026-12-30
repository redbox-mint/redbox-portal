import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { consoleLogger, type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { FormProjection } from '../../src/forms/FormProjection.js';
import {
  editableFormRowPaths,
  formRowSigner,
  FormRowSave,
  FormSaveInputError,
  loadedFormRowProofs,
  mergeFormSaveMetadata,
} from '../../src/utilities/FormSaveMetadata.js';

describe('Partial form-save metadata', () => {
  const sign = formRowSigner(randomBytes(32), 'record');
  const fields = { properties: { name: { type: 'string' }, notes: { type: 'string' } } };
  const nested = {
    properties: { rows: { elements: { properties: { ...fields.properties, children: { elements: fields } } } } },
  };
  const original = {
    rows: [
      { name: 'Same', private: 'first', children: [{ name: 'Child', hidden: 'A' }] },
      { name: 'Same', private: 'second', children: [{ name: 'Child', hidden: 'B' }] },
    ],
  };
  const list = '["rows"]';
  const child = '["rows",0,"children"]';
  const proofs = loadedFormRowProofs(original, nested, sign);

  it('tracks nested rows through parent moves and renews proofs only for confirmed lists', () => {
    assert.deepEqual(editableFormRowPaths(nested), [list, '["rows",null,"children"]']);
    const rows = new FormRowSave(
      {
        [list]: [{ source: 1, proof: proofs[list][1] }, null],
        [child]: [{ source: 0, proof: proofs['["rows",1,"children"]'][0] }],
      },
      sign
    );
    const expected = mergeFormSaveMetadata(
      original,
      {
        rows: [
          { name: 'Moved', children: [{ name: 'Renamed' }] },
          { name: 'Added', private: 'ignored' },
        ],
      },
      nested,
      rows
    );
    assert.deepEqual(expected, {
      rows: [{ name: 'Moved', private: 'second', children: [{ name: 'Renamed', hidden: 'B' }] }, { name: 'Added' }],
    });
    assert.deepEqual(rows.savedConfirmation(expected, expected), {
      confirmedListPaths: [list, child],
      savedRowProofs: loadedFormRowProofs(expected, nested, sign),
    });
    assert.deepEqual(rows.savedConfirmation(expected, original), { confirmedListPaths: [], savedRowProofs: {} });
  });

  it('refuses row proofs for changed content, another record, another list or reused positions', () => {
    for (const edits of [
      [{ source: 0, proof: sign(['other'], 0, original.rows[0]) }],
      [{ source: 0, proof: proofs[list][1] }],
      [{ source: 0, proof: sign(['rows'], 0, { ...original.rows[0], private: 'changed' }) }],
      [
        { source: 0, proof: proofs[list][0] },
        { source: 0, proof: proofs[list][0] },
      ],
      [{ source: 9, proof: proofs[list][0] }],
    ])
      assert.throws(
        () =>
          mergeFormSaveMetadata(
            original,
            { rows: edits.map(() => ({ name: 'Edited' })) },
            nested,
            new FormRowSave({ [list]: edits }, sign)
          ),
        FormSaveInputError
      );
    const key = randomBytes(32);
    assert.notEqual(
      formRowSigner(key, 'a')(['rows'], 0, original.rows[0]),
      formRowSigner(key, 'b')(['rows'], 0, original.rows[0])
    );
  });

  it('rejects ambiguous untracked edits and accepts explicit removal', () => {
    assert.throws(() => mergeFormSaveMetadata(original, { rows: [{ name: 'Same' }] }, nested), FormSaveInputError);
    assert.deepEqual(mergeFormSaveMetadata(original, { rows: [] }, nested), { rows: [] });
    assert.deepEqual(mergeFormSaveMetadata(original, {}, nested), original);
  });

  it('can only retain or reorder read-only rows using signed positions', () => {
    const readonly = { properties: { rows: { elements: {}, retainExistingRowsOnly: true } } };
    const rows = new FormRowSave({ [list]: [{ source: 1, proof: proofs[list][1], retain: true }] }, sign);
    assert.deepEqual(mergeFormSaveMetadata(original, { rows: [null] }, readonly, rows), { rows: [original.rows[1]] });
    assert.throws(
      () => mergeFormSaveMetadata(original, { rows: [{ name: 'changed' }] }, readonly, rows),
      FormSaveInputError
    );
    assert.deepEqual(mergeFormSaveMetadata(original, { rows: [] }, readonly), original);
  });

  it('distinguishes a hydrated legacy name from an explicit clear and retains omitted fields', () => {
    const previous = { rows: [{ value: 'Legacy', notes: 'Kept' }] };
    const proof = loadedFormRowProofs(previous, nested, sign)[list][0];
    const save = (name: string) =>
      mergeFormSaveMetadata(
        previous,
        { rows: [{ name }] },
        nested,
        new FormRowSave({ [list]: [{ source: 0, proof }] }, sign)
      );
    assert.deepEqual(save('Legacy'), previous);
    assert.deepEqual(save(''), { rows: [{ name: '', value: 'Legacy', notes: 'Kept' }] });
  });

  it('keeps stored-only lookup data on an unchanged selection and validates replacement values', async () => {
    const form: FormConfigFrame = {
      name: 'policy',
      componentDefinitions: [
        {
          name: 'locked',
          model: { class: 'SimpleInputModel', config: { disabled: true } },
          component: { class: 'SimpleInputComponent' },
        },
        {
          name: 'grant',
          model: { class: 'TypeaheadInputModel' },
          component: {
            class: 'TypeaheadInputComponent',
            config: {
              valueMode: 'optionObject',
              optionObjectFields: { name: 'name', numbers: 'numbers' },
              optionObjectPropertyTypes: { numbers: [{ items: ['string'] }] },
            },
          },
        },
      ],
    };
    const schema = await new FormProjection(consoleLogger).buildEditSaveSchema(form);
    const previous = { locked: 'secret', grant: { name: 'Original', numbers: [123], private: 'kept' } };
    const save = (name: string, numbers: unknown[]) =>
      mergeFormSaveMetadata(previous, { locked: 'changed', grant: { name, numbers } }, schema);
    assert.deepEqual(save('Original', [123]), previous);
    assert.throws(() => save('Edited', [456]), FormSaveInputError);
    assert.deepEqual(save('Edited', ['1']), { locked: 'secret', grant: { name: 'Edited', numbers: ['1'] } });
  });
});
