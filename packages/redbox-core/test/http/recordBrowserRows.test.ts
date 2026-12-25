import { randomUUID } from 'node:crypto';
import { Forms, type FormsInput } from '../../src/forms/Forms';
import { httpRecordPagesFixture } from '../helpers/httpRecordPagesFixture';
import { strict as assert } from 'node:assert';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import type { FormConfigFrame, FormRowProofs } from '@researchdatabox/sails-ng-common';
import { FormProjection } from '../../src/forms/FormProjection';
import { RecordSaveResponse } from '../../src/RecordSaveResponse';
import { editableFormRowPaths, formRowSigner, loadedFormRowProofs } from '../../src/utilities/FormSaveMetadata';
import { httpRecordMutationsFixture } from '../helpers/httpRecordMutationsFixture';

type Data = Record<string, unknown>;

describe('Browser form row ownership and confirmation', () => {
  let f: Awaited<ReturnType<typeof httpRecordMutationsFixture>>;
  let stored: Data;
  let hook: (metadata: Data) => Data;
  const rows = '["contributors"]';
  const notes = '["contributors",0,"notes"]';
  const details = '["contributors",0,"notes",0,"details"]';
  const keywords = '["keywords"]';
  const at = (proofs: FormRowProofs, path: string, source: number) => ({ source, proof: proofs[path][source] });
  const retain = (proofs: FormRowProofs, path: string, source: number) => ({ ...at(proofs, path, source), retain: true });

  // Effective edit controls only. Private properties exist solely on the server.
  const input = (name: string) => ({
    name,
    model: { class: 'SimpleInputModel' as const, config: {} },
    component: { class: 'SimpleInputComponent' as const },
  });
  const conditionalInput = {
    ...input('conditional'),
    model: { class: 'SimpleInputModel' as const, config: { disabled: true } },
    expressions: [{ name: 'toggle', config: { target: 'model.disabled' as const, template: 'false' } }],
  };
  const fundingSelection = {
    model: { class: 'TypeaheadInputModel' as const },
    component: {
      class: 'TypeaheadInputComponent' as const,
      config: {
        valueMode: 'optionObject' as const,
        optionObjectFields: {
          dc_title: 'dc_title', dc_identifier: 'dc_identifier', dc_description: 'dc_description', ID: 'ID',
        },
      },
    },
  };
  const repeatable = (name: string) => ({
    name,
    model: { class: 'RepeatableModel' as const, config: {} },
    component: { class: 'RepeatableComponent' as const, config: { elementTemplate: input('') } },
  });
  const formConfig: FormConfigFrame = {
    name: 'publication-draft',
    type: 'dataPublication',
    componentDefinitions: [
      input('title'),
      {
        name: 'details',
        model: { class: 'GroupModel', config: {} },
        component: {
          class: 'GroupComponent',
          config: { componentDefinitions: [
            input('summary'),
            { ...input('locked'), model: { class: 'SimpleInputModel', config: { disabled: true } } },
            repeatable('members'),
            conditionalInput,
          ] },
        },
      },
      {
        name: 'newGroup',
        model: { class: 'GroupModel', config: {} },
        component: {
          class: 'GroupComponent',
          config: { componentDefinitions: [
            input('summary'),
            {
              ...repeatable('readOnlyRows'),
              component: {
                class: 'RepeatableComponent',
                config: { elementTemplate: {
                  ...input(''),
                  model: { class: 'SimpleInputModel', config: { disabled: true } },
                } },
              },
            },
          ] },
        },
      },
      repeatable('keywords'),
      {
        ...repeatable('displayOnly'),
        component: {
          class: 'RepeatableComponent',
          config: { elementTemplate: {
            ...input(''),
            model: { class: 'SimpleInputModel', config: { disabled: true } },
            layout: { class: 'RepeatableElementLayout', config: { disabled: true } },
          } },
        },
      },
      {
        ...repeatable('displayOnlyGroups'),
        component: {
          class: 'RepeatableComponent',
          config: { elementTemplate: {
            name: '',
            model: { class: 'GroupModel', config: {} },
            component: { class: 'GroupComponent', config: { componentDefinitions: [
              { ...input('name'), model: { class: 'SimpleInputModel', config: { disabled: true } } },
            ] } },
          } },
        },
      },
      {
        ...repeatable('orderedReadOnly'),
        component: {
          class: 'RepeatableComponent',
          config: { allowZeroRows: true, canSort: true, elementTemplate: {
            name: '',
            model: { class: 'GroupModel', config: { disabled: true } },
            component: { class: 'GroupComponent', config: { componentDefinitions: [
              input('name'),
            ] } },
          } },
        },
      },
      {
        ...repeatable('nameAndValue'),
        component: {
          class: 'RepeatableComponent',
          config: { elementTemplate: {
            name: '',
            model: { class: 'GroupModel' },
            component: { class: 'GroupComponent', config: { componentDefinitions: [input('name'), input('value')] } },
          } },
        },
      },
      {
        name: 'contributors',
        model: { class: 'RepeatableModel', config: {} },
        component: {
          class: 'RepeatableComponent',
          config: {
            elementTemplate: {
              name: '',
              model: { class: 'GroupModel', config: {} },
              component: {
                class: 'GroupComponent',
                config: { componentDefinitions: [
                  input('name'),
                  input('orcid'),
                  input('email'),
                  input('optionalNote'),
                  conditionalInput,
                  { name: 'fundingBody', ...fundingSelection },
                  {
                    name: 'notes',
                    model: { class: 'RepeatableModel', config: {} },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: '',
                          model: { class: 'GroupModel', config: {} },
                          component: {
                            class: 'GroupComponent',
                            config: { componentDefinitions: [input('text'), conditionalInput, repeatable('details')] },
                          },
                        },
                      },
                    },
                  },
                ] },
              },
            },
          },
        },
      },
    ],
  };

  function configure(metadata: Data, frame: FormConfigFrame = formConfig) {
    stored = structuredClone(metadata);
    const { name, type } = frame;
    f.recordTypes.get.returns(of({ id: 'record-type-1', name: type }));
    f.forms.getForm.resolves({ name, branding: 'brand-1', configuration: frame });
    f.forms.buildClientFormConfig.resolves(frame);
    f.records.getMeta.callsFake(async () => ({
      ...f.record, metaMetadata: { ...f.record.metaMetadata, type, form: name }, metadata: structuredClone(stored),
    }));
  }

  beforeEach(async () => {
    f = await httpRecordMutationsFixture();
    f.settings.returnMetadataOnSave = false;
    hook = metadata => metadata;
    f.records.updateMeta.callsFake(async (...args: unknown[]) => {
      stored = hook(structuredClone((args[7] as { metadata: Data }).metadata));
      const result = new RecordSaveResponse('00000000-0000-4000-8000-000000000012');
      result.success = true;
      result.oid = 'record-1';
      result.outcome = 'saved';
      return result;
    });
    configure({});
  });

  afterEach(async () => {
    try { await f?.close(); } finally { sinon.restore(); }
  });

  async function load(frame: FormConfigFrame = formConfig) {
    const schema = await new FormProjection(f.log).buildEditSaveSchema(structuredClone(frame));
    const sign = formRowSigner(f.browser, 'record-1');
    return { paths: editableFormRowPaths(schema), proofs: loadedFormRowProofs(stored, schema, sign) };
  }

  async function save(metadata: Data, expected: Data | null, rowEdits?: Data, transition = false) {
    const count = f.records.updateMeta.callCount;
    const query = '?formSave=true' + (rowEdits ? '&rowEdits=true' : '') + (transition ? '&targetStep=review' : '');
    const response = await f.request('/default/portal/recordmeta/record-1' + query, {
      method: 'PUT', headers: { 'X-ReDBox-Api-Version': '2.0' }, body: rowEdits ? { metadata, rowEdits } : metadata,
    });
    assert.equal(response.status, expected === null ? 400 : 200);
    assert.equal(f.records.updateMeta.callCount, count + (expected === null ? 0 : 1));
    assert.ok(!response.text.includes('PRIVATE'));
    if (expected !== null) {
      const args = f.records.updateMeta.lastCall.args;
      assert.deepEqual(args[7], { metadata: expected, mode: 'replace' });
      assert.deepEqual(args[6], transition ? { name: 'review' } : undefined);
      assert.equal(response.body.data.redboxOid, 'record-1');
      assert.ok(!Object.hasOwn(response.body.data, 'metadata'));
    }
    return response.body.meta;
  }

  // 536 830
  it('retains a concealed row, imports clean data and discards outgoing identity on transition', async () => {
    const keep = { name: 'Disabled', internalCode: 'PRIVATE', known_ids: ['keep'] };
    configure({ contributors: [{ name: 'Remove' }, keep] });
    const { proofs } = await load();
    const imported = { name: 'Imported' };
    const meta = await save({ contributors: [null, { ...imported, internalCode: 'forged' }] },
      { contributors: [keep, imported] }, { [rows]: [retain(proofs, rows, 1), null] });
    assert.deepEqual(meta.savedRowProofs, (await load()).proofs);
    const edited = { name: 'Edited import' };
    const visible = { contributors: [null, edited] };
    const expected = { contributors: [keep, edited] };
    const next = await save(visible, expected,
      { [rows]: [retain(meta.savedRowProofs, rows, 0), at(meta.savedRowProofs, rows, 1)] });
    await save({ contributors: [null] }, { contributors: [keep] }, { [rows]: [retain(next.savedRowProofs, rows, 0)] });
    stored.contributors = [keep, { ...edited, known_ids: ['outgoing-identity'] }];
    f.workflows.get.returns(of({ name: 'review' }));
    await save(visible, expected, { [rows]: [retain((await load()).proofs, rows, 0), null] }, true);
  });

  // 591 606 1428
  it('refuses uncertain ownership but follows unchanged rows through removal, sorting and append', async () => {
    const first = { name: 'First', internalCode: 'PRIVATE' };
    const last = { name: 'Last', source: 'PRIVATE', notes: [{ text: 'Nested', internalCode: 'PRIVATE' }] };
    const visible = { name: 'Last', notes: [{ text: 'Nested' }] };
    configure({ contributors: [first, { name: 'Removed', internalCode: 'PRIVATE' }, last] });
    await save({ contributors: [{ name: 'First edited' }, { name: 'Removed' }, visible] }, null);
    await save({ contributors: [visible, { name: 'First' }] }, { contributors: [last, first] });
    await save({ contributors: [visible, { name: 'First' }, { name: 'New' }] },
      { contributors: [last, first, { name: 'New' }] });
  });

  // 617 1416
  it('appends beside interchangeable rows and supports ordinary edits and explicit deletion', async () => {
    const ordinary = { name: 'Ordinary' };
    const contributors = [{ name: 'Protected', internalCode: 'PRIVATE' }, ordinary, ordinary];
    configure({ contributors });
    await save({ contributors: [{ name: 'Protected' }, ordinary, ordinary, { name: 'New' }] },
      { contributors: [...contributors, { name: 'New' }] });
    configure({ contributors: [ordinary] });
    const edited = { contributors: [{ name: 'Edited' }, { name: 'Added' }] };
    await save(edited, edited);
    await save({ contributors: [] }, { contributors: [] });
  });

  // 857
  it('keeps the disabled member when the last enabled group member is removed', async () => {
    const path = '["details","members"]';
    configure({ details: { internalCode: 'PRIVATE', members: ['Disabled', 'Remove'] } });
    await save({ details: { members: [null] } }, { details: { internalCode: 'PRIVATE', members: ['Disabled'] } },
      { [path]: [retain((await load()).proofs, path, 0)] });
  });

  // 868 930
  it('describes empty nested lists but excludes locked lists from paths, proofs and writes', async () => {
    const initial = { contributors: [], displayOnly: ['Keep'], displayOnlyGroups: [{ name: 'Keep' }] };
    configure(initial);
    const { paths, proofs } = await load();
    for (const key of [rows, '["contributors",null,"notes"]', '["contributors",null,"notes",null,"details"]']) {
      assert.ok(paths.includes(key));
    }
    for (const key of ['["displayOnly"]', '["displayOnlyGroups"]']) {
      assert.ok(!paths.includes(key));
      assert.ok(!Object.hasOwn(proofs, key));
    }
    assert.ok(!Object.hasOwn(proofs, notes));
    await save({ title: 'Edited', displayOnly: [], displayOnlyGroups: [] }, { ...initial, title: 'Edited' });
  });

  // 882 1059
  it('requires distinct retain positions for sortable read-only rows and refreshes their indices', async () => {
    const path = '["orderedReadOnly"]';
    const a = { name: 'A', internalCode: 'PRIVATE-A' }, b = { name: 'B', internalCode: 'PRIVATE-B' };
    configure({ orderedReadOnly: [a, b] });
    const { proofs, paths } = await load();
    assert.ok(paths.includes(path));
    const first = retain(proofs, path, 0);
    await save({ orderedReadOnly: [null, null] }, null, { [path]: [first, first] });
    await save({ orderedReadOnly: [{ name: 'Forged' }] }, null, { [path]: [at(proofs, path, 0)] });
    const meta = await save({ orderedReadOnly: [null, null] }, { orderedReadOnly: [b, a] },
      { [path]: [retain(proofs, path, 1), first] });
    await save({ orderedReadOnly: [null] }, null, { [path]: [first] });
    await save({ orderedReadOnly: [null] }, { orderedReadOnly: [a] },
      { [path]: [retain(meta.savedRowProofs, path, 1)] });
  });

  // 917 1438
  it('rejects group clears that would discard read-only rows or server fields', async () => {
    configure({ newGroup: { summary: 'Before', readOnlyRows: ['Keep'] }, details: { internalCode: 'PRIVATE' } });
    assert.ok((await load()).paths.includes('["newGroup","readOnlyRows"]'));
    await save({ newGroup: null }, null);
    await save({ details: null }, null);
  });

  // 949
  it('invalidates a moved row but accepts the original position after unrelated changes', async () => {
    const a = { name: 'A', internalCode: 'PRIVATE-A' }, b = { name: 'B', internalCode: 'PRIVATE-B' };
    configure({ contributors: [a, b] });
    const edits = { [rows]: [retain((await load()).proofs, rows, 0)] };
    stored.contributors = [b, a];
    await save({ contributors: [null] }, null, edits);
    stored = { title: 'Concurrent', contributors: [a, b] };
    await save({ contributors: [null] }, { title: 'Concurrent', contributors: [a] }, edits);
  });

  // 976
  it('returns reusable parent proofs and empty nested confirmations across two saves', async () => {
    const contributor = { name: 'Alpha', notes: [], internalCode: 'PRIVATE' };
    configure({ contributors: [contributor] });
    let { proofs } = await load();
    for (const title of ['First', 'Second']) {
      const meta = await save({ title, contributors: [{ name: 'Alpha', notes: [{ text: null, details: [null] }] }] },
        { title, contributors: [contributor] }, { [rows]: [at(proofs, rows, 0)], [notes]: [null], [details]: [null] });
      assert.deepEqual(meta.savedRowProofs, { ...(await load()).proofs, [notes]: [], [details]: [] });
      proofs = meta.savedRowProofs;
    }
  });

  // 1000
  it('withholds child confirmations when a hook changes a parent but confirms independent lists', async () => {
    const contributor = { name: 'Alpha', notes: [{ text: 'Keep' }] };
    const initial = { contributors: [contributor], keywords: ['First'] };
    configure(initial);
    const { proofs } = await load();
    hook = data => ({ ...data, contributors: [{ ...contributor, name: 'Hook' }] });
    const meta = await save(initial, initial, {
      [rows]: [at(proofs, rows, 0)], [notes]: [at(proofs, notes, 0)], [keywords]: [at(proofs, keywords, 0)],
    });
    assert.deepEqual(meta.confirmedListPaths, [keywords]);
    assert.deepEqual(meta.savedRowProofs, { [keywords]: proofs[keywords] });
  });

  // 1017
  it('preserves a hook location through a title save and confirms an explicit later clear', async () => {
    const selector: FormConfigFrame = {
      ...formConfig,
      componentDefinitions: [...formConfig.componentDefinitions!, {
        name: 'dataLocations',
        model: { class: 'PublishDataLocationSelectorModel' },
        component: { class: 'PublishDataLocationSelectorComponent' },
      }],
    };
    const added = { type: 'url', location: 'https://example.test/hook' };
    configure({ dataLocations: [{ type: 'url', location: 'https://example.test/original' }] }, selector);
    hook = data => ({ ...data, dataLocations: [added] });
    const edit = { dataLocations: [], keywords: ['Rebuilt'] };
    const meta = await save(edit, edit, {});
    assert.deepEqual(meta.confirmedListPaths, [keywords]);
    assert.equal(meta.savedRowProofs[keywords].length, 1);
    hook = data => data;
    await save({ title: 'Edited' }, { ...edit, title: 'Edited', dataLocations: [added] });
    const cleared = await save({ dataLocations: [] }, { ...edit, title: 'Edited' }, {});
    assert.deepEqual(cleared.confirmedListPaths, ['["dataLocations"]']);
    assert.deepEqual(cleared.savedRowProofs, { '["dataLocations"]': [] });
  });

  // 1189
  it('edits an identified ORCID email without dropping private fields', async () => {
    const visible = { name: 'Creator', orcid: '0000-0002-1825-0097', email: 'old@example.test' };
    configure({ contributors: [{ ...visible, internalCode: 'PRIVATE' }] });
    const edited = { ...visible, email: 'corrected@example.test' };
    await save({ contributors: [edited] }, { contributors: [{ ...edited, internalCode: 'PRIVATE' }] },
      { [rows]: [at((await load()).proofs, rows, 0)] });
  });

  // 1203 1218
  it('distinguishes omitted and cleared conditional children at both row levels', async () => {
    const a = { name: 'Alpha', conditional: 'Stored' }, b = { name: 'Beta' };
    configure({ contributors: [a, b] });
    await save({ contributors: [b, { name: 'Alpha' }] }, { contributors: [b, a] });
    const cleared = { contributors: [{ name: 'Alpha', conditional: null }, b] };
    await save(cleared, cleared);
    const note = { text: 'Retained', conditional: 'Stored' };
    configure({ contributors: [{ name: 'Alpha', notes: [{ text: 'Removed' }, note] }] });
    await save({ contributors: [{ name: 'Alpha', notes: [{ text: 'Retained' }] }] },
      { contributors: [{ name: 'Alpha', notes: [note] }] });
  });

  // 1235
  it('resolves ambiguous ownership with parent and child proofs at shifted paths', async () => {
    const a = { name: 'Alpha', internalCode: 'PRIVATE-A', notes: [{ text: 'Keep', internalCode: 'PRIVATE-1' }] };
    const b = { name: 'Alpha', internalCode: 'PRIVATE-B', notes: [{ text: 'Drop' }, { text: 'Keep', internalCode: 'PRIVATE-2' }] };
    configure({ contributors: [a, b] });
    const visible = { contributors: [{ name: 'Alpha', notes: [{ text: 'Keep' }] }] };
    const { proofs } = await load();
    await save(visible, null);
    await save(visible, null, { [rows]: [at(proofs, rows, 1)], [notes]: [at(proofs, notes, 0)] });
    const meta = await save(visible, { contributors: [{ ...b, notes: [b.notes[1]] }] },
      { [rows]: [at(proofs, rows, 1)], [notes]: [at(proofs, '["contributors",1,"notes"]', 1)] });
    assert.deepEqual(meta.savedRowProofs, (await load()).proofs);
  });

  // 1267
  it('replaces a legacy funding selection without discarding contributor ownership', async () => {
    const a = { name: 'Alpha', internalCode: 'PRIVATE', fundingBody: { label: 'Legacy', value: 'legacy-id' } };
    configure({ contributors: [a] });
    const fundingBody = { dc_title: 'Selected', dc_identifier: 'new-id' };
    await save({ contributors: [{ name: 'Alpha', fundingBody }] }, { contributors: [{ ...a, fundingBody }] });
  });

  // 1282
  it('ignores initialized blanks but clears an existing inner list', async () => {
    const a = { name: 'Alpha', internalCode: 'PRIVATE' };
    configure({ contributors: [a] });
    for (const blank of [[], [{ text: null }]]) {
      await save({ contributors: [{ name: 'Alpha', notes: blank }] }, { contributors: [a] });
    }
    configure({ contributors: [{ ...a, notes: [{ text: 'Remove' }] }] });
    for (const blank of [[], [{ text: null }]]) {
      await save({ contributors: [{ name: 'Alpha', notes: blank }] }, { contributors: [{ ...a, notes: [] }] });
    }
  });

  // 1325 1340 1405
  it('allows a single clear but rejects unassigned protected values before writing', async () => {
    const a = { optionalNote: 'Before', internalCode: 'PRIVATE' };
    configure({ contributors: [a] });
    await save({ contributors: [{ optionalNote: null }, { optionalNote: 'Added' }] }, null);
    for (const optionalNote of [null, '']) {
      configure({ contributors: [a] });
      await save({ contributors: [{ name: null, optionalNote }] }, { contributors: [{ ...a, optionalNote }] });
    }
    configure({ contributors: [{ name: 'Alpha', conditional: 'Stored' }] });
    await save({ contributors: [{ name: 'Renamed' }] }, null);
  });

  // 1070
  it('keeps private lookup attributes on identical visible rows until a signed replacement', async () => {
    const fundingBody = { dc_title: 'Funding', dc_identifier: 'funding-id' };
    const contributors = [1, 2].map(index => ({
      name: 'Alpha', internalCode: 'PRIVATE' + index, fundingBody: { ...fundingBody, externalTag: 'Legacy' + index },
    }));
    configure({ contributors });
    const visible = { name: 'Alpha', fundingBody };
    await save({ title: 'Edited', contributors: [visible, visible] }, { title: 'Edited', contributors });
    const replacement = { dc_title: 'Replacement', dc_identifier: 'different-id' };
    const { proofs } = await load();
    await save({ contributors: [{ ...visible, fundingBody: replacement }, visible] },
      { title: 'Edited', contributors: [{ ...contributors[0], fundingBody: replacement }, contributors[1]] },
      { [rows]: [at(proofs, rows, 0), at(proofs, rows, 1)] });
  });

  // 1094 1112 1130 1157
  it('keeps legacy values through a projected name, an omission, a rename and explicit clears', async () => {
    const legacy = { value: 'Older label', internalCode: 'PRIVATE' };
    const other = { value: 'Independent value' };
    const path = '["nameAndValue"]';
    const initial = { contributors: [legacy], nameAndValue: [other] };
    configure(initial);
    await save({ contributors: [{ name: legacy.value }] }, initial);
    for (const name of [undefined, 'Renamed', null, '']) {
      const { proofs } = await load();
      const fields = name === undefined ? {} : { name };
      await save({ contributors: [fields], nameAndValue: [fields] },
        { contributors: [{ ...legacy, ...fields }], nameAndValue: [{ ...other, ...fields }] },
        { [rows]: [at(proofs, rows, 0)], [path]: [at(proofs, path, 0)] });
    }
  });

  // 1309 1354
  it('avoids materializing absent controls on duplicate rows but clears populated controls', async () => {
    const contributors = ['First', 'Second'].map(conditional => ({ name: 'Alpha', conditional }));
    configure({ contributors });
    const visible = { name: 'Alpha', optionalNote: null };
    await save({ title: 'Edited', contributors: [visible, visible] }, { title: 'Edited', contributors });
    for (const extra of [{}, { optionalNote: 'Before' }]) {
      const a = { name: 'Alpha', internalCode: 'PRIVATE' };
      configure({ contributors: [{ ...a, ...extra }] });
      await save({ contributors: [visible] }, { contributors: [Object.hasOwn(extra, 'optionalNote') ? { ...a, optionalNote: null } : a] });
    }
  });

  const grantField = 'foaf:fundedBy_vivo:Grant';
  const grantPath = JSON.stringify([grantField]);
  function useGrantForm(type: 'dataRecord' | 'dataPublication' | 'rdmp', grants: unknown[]) {
    const name = type === 'dataPublication' ? 'publication-draft' : `${type}-draft`;
    const historicalText = ['string', 'null', { items: ['string'] }] as const;
    const configuration: FormConfigFrame = {
      ...formConfig,
      name,
      type,
      componentDefinitions: [{
        ...repeatable(grantField),
        component: { class: 'RepeatableComponent', config: { elementTemplate: {
          name: '',
          model: { class: 'TypeaheadInputModel' },
          component: { class: 'TypeaheadInputComponent', config: {
            sourceType: 'namedQuery',
            queryId: 'activity_title',
            labelField: 'title',
            valueField: 'dc_title',
            requireSelection: false,
            valueMode: 'optionObject',
            optionObjectFields: {
              title: 'title', folio: 'folio', description: 'description', summary: 'summary', refId: 'refId',
              keyword: 'keyword', startDate: 'startDate', endDate: 'endDate', organization: 'organization',
              fundingSource: 'fundingSource', rmId: 'rmId', dc_title: 'dc_title',
            },
            optionObjectPropertyTypes: {
              grant_number: historicalText, foaf_name: historicalText, dc_identifier: historicalText,
              known_ids: historicalText, repository_name: historicalText,
              ...(type === 'rdmp' ? {} : { label: historicalText }),
            },
            ...(type === 'rdmp' ? {} : { freeTextValueMode: 'string' }),
          } },
        } } },
      }],
    };
    configure({ [grantField]: grants }, configuration);
    return configuration;
  }

  // 755
  it('accepts copied publication grants with historical labels, arrays and free text', async () => {
    useGrantForm('dataPublication', []);
    const data = { [grantField]: [
      { title: 'Stored title', label: 'Legacy label' },
      { dc_title: 'Synthetic Mint grant', grant_number: ['G-1', 'G-2'], label: null },
      'Free-text grant',
    ] };
    await save(data, data, { [grantPath]: [null, null, null] });
  });

  for (const type of ['dataRecord', 'dataPublication'] as const) {
    // 772
    it('rejects numeric grant numbers on addition and replacement for ' + type, async () => {
      const dc_title = 'Synthetic grant';
      useGrantForm(type, []);
      await save({ [grantField]: [{ dc_title, grant_number: [42] }] }, null, { [grantPath]: [null] });
      const frame = useGrantForm(type, [{ dc_title, grant_number: ['G-1'] }]);
      const { proofs } = await load(frame);
      await save({ [grantField]: [{ dc_title, grant_number: ['G-1', 42] }] }, null,
        { [grantPath]: [at(proofs, grantPath, 0)] });
    });

    // 789
    it('keeps unchanged historical numeric arrays with and without proofs for ' + type, async () => {
      const grants = [{ dc_title: 'Synthetic grant', grant_number: [42] }];
      const { proofs } = await load(useGrantForm(type, grants));
      const data = { [grantField]: grants };
      await save(data, data, { [grantPath]: [at(proofs, grantPath, 0)] });
      await save(data, data);
    });
  }

  for (const type of ['dataRecord', 'dataPublication', 'rdmp'] as const) {
    // 807
    it('filters new and replaced labels but preserves the legacy selection for ' + type, async () => {
      const legacy = { label: 'Legacy', value: 'legacy-id' };
      const expected = (label: string) => ({ [grantField]: [type === 'rdmp' ? {} : { label }] });
      useGrantForm(type, []);
      await save({ [grantField]: [{ label: 'Legacy', value: 'fresh' }] }, expected('Legacy'), { [grantPath]: [null] });
      const { proofs } = await load(useGrantForm(type, [legacy]));
      const edits = { [grantPath]: [at(proofs, grantPath, 0)] };
      const data = { [grantField]: [legacy] };
      await save(data, data, edits);
      await save({ [grantField]: [{ label: 'Replacement', value: 'fresh' }] }, expected('Replacement'), edits);
    });
  }

  describe('Delivered edit controls and browser saves', () => {
    let pages: Awaited<ReturnType<typeof httpRecordPagesFixture>> | undefined;
    const fundingField = 'foaf:fundedBy_foaf:Agent';
    const url = '/default/portal/recordmeta/record-1';
    const put = (query: string, body: Data) => f.request(url + query, {
      method: 'PUT', headers: { 'X-ReDBox-Api-Version': '2.0' }, body,
    });

    beforeEach(() => {
      f.browser.session.formRowProofKey = randomUUID();
    });

    afterEach(async () => {
      const current = pages;
      pages = undefined;
      await current?.close();
    });

    // Both mounted routes build their own client configuration from the authored frame.
    function edit(initial: Data, frame: FormConfigFrame = formConfig) {
      configure(initial, frame);
      const ports: Partial<FormsInput> = {
        log: f.log, config: { appmode: {} }, recordTypes: f.recordTypes,
        vocabulary: {
          defaultBrand: () => 'default', getEntries: async () => null, inspectNamedQueryLookup: async () => [],
        },
        records: { ...f.records, resolveRelatedMetadata: sinon.stub().rejects(new Error('Unexpected related read')),
          hasTransitionRoleAuthorization: sinon.stub().returns(true) },
      };
      const forms = new Forms(ports as FormsInput);
      const build = forms.buildClientFormConfig.bind(forms);
      f.forms.buildClientFormConfig.callsFake(build);
      return async () => {
        pages ??= await httpRecordPagesFixture();
        const page = pages;
        page.delivery.recordTypes.get.returns(of({ name: frame.type }));
        page.forms.getForm.resolves({ name: frame.name, branding: 'brand-1', configuration: structuredClone(frame) });
        page.forms.buildClientFormConfig.callsFake(build);
        page.loadRecord.callsFake(async (oid: string) => {
          if (oid !== 'record-1') throw new Error('Unexpected record');
          // The page fixture creates a new request session. Share just this editor's proof key.
          const session = page.rowSession();
          if (!session || typeof session !== 'object') throw new Error('Missing GET session');
          Object.assign(session, { formRowProofKey: f.browser.session.formRowProofKey });
          return { ...f.record, metaMetadata: { ...f.record.metaMetadata, form: frame.name, type: frame.type },
            metadata: structuredClone(stored) };
        });
        const response = await page.request('/default/portal/record/form/auto/record-1?edit=true&rowEdits=true&apiVersion=2.0');
        assert.equal(response.status, 200);
        assert.equal(response.body.meta.oid, 'record-1');
        assert.equal(response.body.meta.formName, frame.name);
        assert.ok(!response.text.includes('PRIVATE'));
        const config = response.body.data as FormConfigFrame;
        return {
          value: (key: string) => config.componentDefinitions?.find(field => field.name === key)?.model?.config?.value,
          proofs: response.body.meta.rowProofs as FormRowProofs,
          paths: response.body.meta.editableRowPaths as string[],
        };
      };
    }

    // 378
    it('hydrates a stored data location with a header action on the edit route', async () => {
      const location = { type: 'url', location: 'https://example.test/data' };
      const configuration: FormConfigFrame = {
        ...formConfig,
        componentDefinitions: [{
          name: 'dataLocations',
          model: { class: 'PublishDataLocationSelectorModel' },
          component: {
            class: 'PublishDataLocationSelectorComponent',
            config: { headerActions: [input('refreshLabel')] },
          },
        }],
      };
      const get = edit({ dataLocations: [location], refreshLabel: 'Refresh' }, configuration);
      assert.deepEqual((await get()).value('dataLocations'), [location]);
    });

    // 404
    it('loads, edits and reloads shared and per-option checkbox details', async () => {
      const stored = [{ value: 'other', details: { volume: '20 GB', description: 'Archive' } }];
      const detail = (name: string, defaultValue: string) => ({
        ...input(name),
        model: { class: 'SimpleInputModel' as const, config: { defaultValue } },
      });
      const configuration: FormConfigFrame = {
        ...formConfig,
        componentDefinitions: [{
          name: 'formats',
          model: { class: 'CheckboxWithDetailsModel' },
          component: {
            class: 'CheckboxWithDetailsComponent',
            config: {
              options: [{ value: 'other', label: 'Other' }],
              detailFields: [detail('volume', '10 GB')],
              detailFieldsByValue: { other: [detail('description', 'Custom exports')] },
            },
          },
        }],
      };
      const get = edit({ formats: stored }, configuration);
      assert.deepEqual((await get()).value('formats'), stored);
      const formats = [{ value: 'other', details: { volume: '40 GB', description: 'Archive' } }];
      await save({ formats }, { formats });
      assert.deepEqual((await get()).value('formats'), formats);
    });

    // 443
    it('binds the related display contract while writing only local metadata', async () => {
      const configuration: FormConfigFrame = {
        ...formConfig,
        type: 'dataPublication',
        componentDefinitions: [
          input('title'),
          input('primaryActivity'),
          {
            name: 'activitySource',
            component: { class: 'RelatedObjectDataComponent', config: { relationId: 'primaryActivity' } },
          },
          { ...input('activityTitle'), relatedDisplay: { relationId: 'primaryActivity' } },
        ],
      };
      const initial = { title: 'Draft', primaryActivity: 'activity-1', omitted: 'PRIVATE' };
      edit(initial, configuration);
      f.recordTypes.get.returns(of({
        name: 'dataPublication',
        relatedTo: [{
          id: 'primaryActivity', recordType: 'related-activity',
          localField: 'metadata.primaryActivity', foreignField: 'redboxOid',
          cardinality: 'one', direction: 'outbound', resolution: { metadataFields: ['/title'] },
        }],
      }));
      await save({ title: 'Updated' }, { ...initial, title: 'Updated' });
      sinon.assert.calledTwice(f.recordTypes.get);
    });

    // 475
    it('preserves omitted and role-protected data across a workflow submission', async () => {
      const frame: FormConfigFrame = {
        ...formConfig, attachmentFields: ['files'],
        componentDefinitions: [
          ...formConfig.componentDefinitions!, input('description'), repeatable('emptied'),
          { ...input('adminStatus'), constraints: { authorization: { allowRoles: ['Custodian'] } } },
          { ...input('internalNotes'), constraints: { allowModes: ['view'] } },
          {
            name: 'files',
            model: { class: 'FileUploadModel', config: {} },
            component: { class: 'FileUploadComponent', config: {} },
          },
          {
            name: 'option',
            model: { class: 'TypeaheadInputModel', config: {} },
            component: { class: 'TypeaheadInputComponent', config: { valueMode: 'optionObject' } },
          },
        ],
      };
      const initial = {
        title: 'Draft', description: 'Clear', datatype: 'dataset', citation_doi: '10.0000/example',
        adminStatus: 'approved', internalNotes: 'Internal', keywords: ['keep', 'remove'], emptied: ['remove'],
        details: { summary: 'Before', internalCode: 'PRIVATE', locked: 'server', conditional: 'before' },
        files: [{ fileId: 'old', name: 'old.txt' }], option: { label: 'Old', value: 'old', historical: true },
      };
      edit(initial, frame);
      f.workflows.get.returns(of({ name: 'review' }));
      const files = [{ fileId: 'new', name: 'new.txt' }];
      const changes = {
        title: 'Edited', description: '', keywords: ['keep'], emptied: [], files, option: { label: 'New', value: 'new' },
      };
      await save({
        ...changes, adminStatus: 'forged', internalNotes: 'forged',
        details: { summary: null, internalCode: 'forged', locked: 'forged', conditional: 'enabled' },
        newGroup: { summary: 'Added', internalCode: 'forged' },
      }, {
        ...initial, ...changes, details: { ...initial.details, summary: null, conditional: 'enabled' },
        newGroup: { summary: 'Added' },
      }, undefined, true);
      sinon.assert.calledOnce(f.forms.getForm);
      const args = f.records.updateMeta.firstCall.args;
      assert.deepEqual(args[2].metadata, initial);
      assert.deepEqual(args.slice(4, 6), [true, true]);
      assert.deepEqual(f.forms.getForm.firstCall.args.slice(1, 4), ['publication-draft', true, '']);
      assert.equal(f.forms.getForm.firstCall.args[0].id, 'brand-1');
    });

    // 515
    it('refuses a stale editor then requests reload when submission advances the stored form', async () => {
      edit({ title: 'Draft' });
      const stale = await put('?formSave=true&formName=previous-form', { title: 'Discarded' });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.errors[0].code, 'form-definition-changed');
      sinon.assert.notCalled(f.records.updateMeta);
      f.workflows.get.returns(of({ name: 'review' }));
      f.records.getMeta.onCall(f.records.getMeta.callCount + 1).resolves({
        ...f.record, metaMetadata: { ...f.record.metaMetadata, type: 'dataPublication', form: 'review-form' },
        metadata: { title: 'Ready' },
      });
      const result = await put('?formSave=true&loadedWorkflowForm=publication-draft&targetStep=review', { title: 'Ready' });
      assert.equal(result.status, 200);
      assert.equal(result.body.meta.reloadEditForm, true);
      sinon.assert.calledOnce(f.records.updateMeta);
      assert.deepEqual(f.records.updateMeta.firstCall.args.slice(6, 8),
        [{ name: 'review' }, { metadata: { title: 'Ready' }, mode: 'replace' }]);
    });

    // 577
    it('keeps raw replace and merge deltas distinct without invoking edit construction', async () => {
      const body = { title: 'Replacement', keywords: [] };
      for (const mode of ['replace', 'merge']) {
        const response = await put(mode === 'merge' ? '?merge=true' : '', body);
        assert.equal(response.status, 200);
        assert.deepEqual(f.records.updateMeta.lastCall.args[7], { metadata: body, mode, arrayMergeMode: 'replace' });
      }
      sinon.assert.calledTwice(f.records.updateMeta);
      sinon.assert.notCalled(f.forms.getForm);
      sinon.assert.notCalled(f.forms.getFormByName);
      sinon.assert.notCalled(f.forms.buildClientFormConfig);
    });

    // 629
    it('round trips legacy funding pairs and distinguishes replacement from explicit clear', async () => {
      const frame: FormConfigFrame = {
        ...formConfig, componentDefinitions: [...formConfig.componentDefinitions!,
          {
            ...repeatable(fundingField),
            component: {
              class: 'RepeatableComponent',
              config: { elementTemplate: { name: '', ...fundingSelection } },
            },
          },
        ],
      };
      const legacy = { label: 'Legacy funding body', value: 'legacy-id' };
      const selected = { dc_title: 'New funding body', dc_identifier: 'new-id' };
      const initial = { [fundingField]: [legacy], contributors: [{ name: 'Before', fundingBody: legacy }] };
      const get = edit(initial, frame);
      const loaded = await get();
      assert.deepEqual(loaded.value('contributors'), initial.contributors);
      assert.deepEqual(loaded.value(fundingField), [legacy]);
      const renamed = { ...initial, title: 'Edited', contributors: [{ name: 'After', fundingBody: legacy }] };
      await save(renamed, renamed);
      for (const fundingBody of [selected, null]) {
        stored = structuredClone(initial);
        const changes = { [fundingField]: [fundingBody], contributors: [{ name: 'Before', fundingBody }] };
        await save(changes, changes);
        assert.deepEqual((await get()).value('contributors'), changes.contributors);
      }
    });

    // 666
    it('accepts copied funding pairs on insertion and signed replacement in Publication', async () => {
      const legacy = { label: 'Example funding body', value: 'legacy-id' };
      const fundingPath = JSON.stringify([fundingField]);
      const configuration: FormConfigFrame = {
        ...formConfig,
        componentDefinitions: [{
          ...repeatable(fundingField),
          component: { class: 'RepeatableComponent', config: { elementTemplate: {
            name: '',
            model: { class: 'TypeaheadInputModel' },
            component: { class: 'TypeaheadInputComponent', config: {
              sourceType: 'namedQuery',
              queryId: 'funding',
              labelField: 'title',
              valueField: 'title',
              valueMode: 'optionObject',
              freeTextValueMode: 'string',
              optionObjectFields: { title: 'title', ID: 'ID', description: 'description' },
            } },
          } } },
        }],
      };
      const data = { [fundingField]: [legacy] };
      const get = edit({ [fundingField]: [] }, configuration);
      await save(data, data, { [fundingPath]: [null] });
      stored = { [fundingField]: [{ title: 'Previous funding body', ID: 'previous-id' }] };
      const { proofs } = await get();
      await save(data, data, { [fundingPath]: [at(proofs, fundingPath, 0)] });
    });

    // 1000
    it('ignores concealed edits and confirms only the visible list preserved by the hook', async () => {
      const frame: FormConfigFrame = {
        ...formConfig, componentDefinitions: [...formConfig.componentDefinitions!,
          { ...repeatable('concealed'), constraints: { authorization: { allowRoles: ['Custodian'] } } },
        ],
      };
      const hidden = '["concealed"]';
      const initial = { contributors: [{ name: 'First', internalCode: 'PRIVATE' }], keywords: ['keep', 'remove'],
        concealed: ['PRIVATE-secret'] };
      const get = edit(initial, frame);
      const { paths, proofs } = await get();
      assert.ok(!paths.includes(hidden));
      assert.ok(!Object.hasOwn(proofs, hidden));
      hook = data => ({ ...data, keywords: ['Hook changed this'] });
      const meta = await save({ contributors: [{ name: 'First' }], keywords: initial.keywords, concealed: ['Forged'] },
        initial, { [rows]: [at(proofs, rows, 0)], [keywords]: [at(proofs, keywords, 0), at(proofs, keywords, 1)],
          [hidden]: [{ source: 0, proof: 'untrusted' }] });
      assert.deepEqual(meta.confirmedListPaths, [rows]);
      assert.deepEqual(meta.savedRowProofs, { [rows]: proofs[rows] });
      assert.deepEqual(stored, { ...initial, keywords: ['Hook changed this'] });
    });

    // 1374
    it('honors component enablement while retaining independent layout and component locks', async () => {
      const dynamicField = {
        ...input('conditional'),
        model: { class: 'SimpleInputModel' as const, config: { disabled: true } },
        component: { class: 'SimpleInputComponent' as const, config: { disabled: true } },
        expressions: [{ name: 'enable', config: { target: 'component.disabled' as const, template: 'false' } }],
      };
      const frame: FormConfigFrame = {
        ...formConfig, componentDefinitions: [
          dynamicField,
          { ...dynamicField, name: 'lockedLayout', layout: { class: 'DefaultLayout', config: { disabled: true } } },
          { ...dynamicField, name: 'lockedComponent', expressions: [{
            name: 'enable-model-only', config: { target: 'model.disabled', template: 'false' },
          }] },
        ],
      };
      const initial = { conditional: 'Before', lockedLayout: 'Keep layout', lockedComponent: 'Keep component' };
      edit(initial, frame);
      await save({ conditional: 'Edited', lockedLayout: 'Ignore', lockedComponent: 'Ignore' },
        { ...initial, conditional: 'Edited' });
    });

    // 1094 1112 1130 1157
    for (const rename of [false, true]) {
      it('reloads explicit clears without resurrecting the legacy label, rename=' + rename, async () => {
        for (const name of ['', null]) {
          const original = { value: 'Older label', internalCode: 'PRIVATE' };
          const other = { value: 'Independent value' };
          const path = '["nameAndValue"]';
          const get = edit({ contributors: [original], nameAndValue: [other] });
          const first = await get();
          assert.deepEqual(first.value('contributors'), [{ name: original.value }]);
          let proofs = first.proofs;
          if (rename) {
            const meta = await save({ contributors: [{ name: 'Renamed' }] },
              { contributors: [{ ...original, name: 'Renamed' }], nameAndValue: [other] },
              { [rows]: [at(proofs, rows, 0)] });
            const reloaded = await get();
            assert.deepEqual(reloaded.value('contributors'), [{ name: 'Renamed' }]);
            assert.deepEqual(meta.savedRowProofs[rows], reloaded.proofs[rows]);
            proofs = reloaded.proofs;
          }
          const changed = { contributors: [{ ...original, name }], nameAndValue: [{ ...other, name }] };
          await save({ contributors: [{ name }], nameAndValue: [{ name }] }, changed,
            { [rows]: [at(proofs, rows, 0)], [path]: [at(proofs, path, 0)] });
          const after = await get();
          assert.deepEqual(after.value('contributors'), [{ name }]);
          assert.deepEqual(after.value('nameAndValue'), changed.nameAndValue);
        }
      });
    }

    // 789 807
    for (const type of ['dataRecord', 'dataPublication', 'rdmp'] as const) {
      it('submits the delivered historical grant unchanged for ' + type, async () => {
        const grants = type === 'rdmp' ? [{ label: 'Legacy', value: 'legacy-id' }] :
          [{ dc_title: 'Historical', grant_number: [42] }, { label: 'Legacy', value: 'legacy-id' }];
        const frame = useGrantForm(type, grants);
        const data = { [grantField]: grants };
        const get = edit(data, frame);
        const first = await get();
        assert.deepEqual(first.value(grantField), grants);
        await save({ [grantField]: first.value(grantField) }, data,
          { [grantPath]: grants.map((_, index) => at(first.proofs, grantPath, index)) });
        assert.deepEqual((await get()).value(grantField), grants);
      });
    }

    // 830
    it('retains a disabled contributor using only its GET proof and removes omitted rows', async () => {
      const a = { name: 'Disabled', internalCode: 'PRIVATE' };
      const b = { name: 'Editable' };
      const get = edit({ contributors: [a, b] });
      const first = await get();
      assert.deepEqual(first.value('contributors'), [{ name: 'Disabled' }, b]);
      const keep = retain(first.proofs, rows, 0);
      const meta = await save({ title: 'Edited', contributors: [null, b] }, { title: 'Edited', contributors: [a, b] },
        { [rows]: [keep, at(first.proofs, rows, 1)] });
      assert.deepEqual(meta.savedRowProofs, { [rows]: first.proofs[rows] });
      await save({ contributors: [null] }, { title: 'Edited', contributors: [a] }, { [rows]: [keep] });
      assert.deepEqual((await get()).value('contributors'), [{ name: 'Disabled' }]);
    });

    // 868 882 917 930
    it('delivers editable paths separately from positions and accepts the delivered retain proof', async () => {
      const first = { name: 'First', internalCode: 'PRIVATE-A' };
      const second = { name: 'Second', internalCode: 'PRIVATE-B' };
      const initial = {
        contributors: [], displayOnly: ['Keep'], displayOnlyGroups: [{ name: 'Keep' }],
        orderedReadOnly: [first, second], newGroup: { readOnlyRows: ['Keep'] },
      };
      const get = edit(initial);
      const loaded = await get();
      const path = '["orderedReadOnly"]';
      for (const key of [rows, path, '["newGroup","readOnlyRows"]', '["contributors",null,"notes"]',
        '["contributors",null,"notes",null,"details"]']) assert.ok(loaded.paths.includes(key));
      for (const key of ['["displayOnly"]', '["displayOnlyGroups"]']) {
        assert.ok(!loaded.paths.includes(key));
        assert.ok(!Object.hasOwn(loaded.proofs, key));
      }
      assert.ok(!Object.hasOwn(loaded.proofs, notes));
      assert.equal(loaded.proofs[path].length, 2);
      const meta = await save({ orderedReadOnly: [null] }, { ...initial, orderedReadOnly: [second] },
        { [path]: [retain(loaded.proofs, path, 1)] });
      assert.deepEqual(meta.savedRowProofs[path], (await get()).proofs[path]);
    });

    // 1070 1189 1218 1235
    it('projects private lookup and nested fields out of the editor and preserves them on a signed move', async () => {
      const fundingBody = { dc_title: 'Funding', dc_identifier: 'funding-id' };
      const visible = { name: 'Alpha', orcid: '0000-0002-1825-0097', email: 'old@example.test', fundingBody };
      const note = { text: 'Keep', conditional: 'Stored', internalCode: 'PRIVATE-note' };
      const a = { ...visible, internalCode: 'PRIVATE-A', fundingBody: { ...fundingBody, externalTag: 'PRIVATE-a' },
        notes: [{ text: 'Keep', internalCode: 'PRIVATE-first' }] };
      const b = { ...visible, internalCode: 'PRIVATE-B', fundingBody: { ...fundingBody, externalTag: 'PRIVATE-b' },
        notes: [{ text: 'Drop' }, note] };
      const get = edit({ contributors: [a, b] });
      const first = await get();
      assert.deepEqual(first.value('contributors'), [
        { ...visible, notes: [{ text: 'Keep' }] },
        { ...visible, notes: [{ text: 'Drop' }, { text: 'Keep', conditional: 'Stored' }] },
      ]);
      const email = 'corrected@example.test';
      const meta = await save({ contributors: [{ ...visible, email, notes: [{ text: 'Keep' }] }] },
        { contributors: [{ ...b, email, notes: [note] }] },
        { [rows]: [at(first.proofs, rows, 1)], [notes]: [at(first.proofs, '["contributors",1,"notes"]', 1)] });
      const after = await get();
      assert.deepEqual(after.value('contributors'), [{ ...visible, email, notes: [{ text: 'Keep', conditional: 'Stored' }] }]);
      assert.deepEqual(meta.savedRowProofs, after.proofs);
    });

    // 1267
    it('replaces a delivered legacy lookup without sending private contributor fields', async () => {
      const visible = { name: 'Alpha', fundingBody: { label: 'Legacy', value: 'legacy-id' } };
      const contributor = { ...visible, internalCode: 'PRIVATE' };
      const get = edit({ contributors: [contributor] });
      assert.deepEqual((await get()).value('contributors'), [visible]);
      const fundingBody = { dc_title: 'Selected', dc_identifier: 'new-id' };
      await save({ contributors: [{ ...visible, fundingBody }] }, { contributors: [{ ...contributor, fundingBody }] });
      assert.deepEqual((await get()).value('contributors'), [{ ...visible, fundingBody }]);
    });

    // 1309
    it('keeps distinct conditional data when the editor omits it on otherwise identical rows', async () => {
      const contributors = ['First', 'Second'].map(conditional => ({ name: 'Alpha', conditional }));
      const get = edit({ contributors });
      assert.deepEqual((await get()).value('contributors'), contributors);
      await save({ title: 'Edited', contributors: contributors.map(({ name }) => ({ name, optionalNote: null })) },
        { title: 'Edited', contributors });
      assert.deepEqual((await get()).value('contributors'), contributors);
    });

    // 1282 1325 1354
    it('reloads absent optional controls separately from explicit clears and empty placeholders', async () => {
      const a = { name: 'Alpha', internalCode: 'PRIVATE' };
      const get = edit({ contributors: [a] });
      assert.deepEqual((await get()).value('contributors'), [{ name: 'Alpha' }]);
      await save({ contributors: [{ name: 'Alpha', optionalNote: null, notes: [{ text: null }] }] },
        { contributors: [a] });
      assert.deepEqual((await get()).value('contributors'), [{ name: 'Alpha' }]);
      stored = { contributors: [{ optionalNote: 'Before', internalCode: 'PRIVATE' }] };
      assert.deepEqual((await get()).value('contributors'), [{ optionalNote: 'Before' }]);
      await save({ contributors: [{ name: null, optionalNote: null }] },
        { contributors: [{ optionalNote: null, internalCode: 'PRIVATE' }] });
      assert.deepEqual((await get()).value('contributors'), [{ optionalNote: null }]);
    });
  });
});
