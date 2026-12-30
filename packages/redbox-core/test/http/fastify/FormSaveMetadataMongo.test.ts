import { withoutSideEffects } from './noSideEffects.js';
import assert from 'node:assert/strict';
import { mutationDeclarations } from '../../../src/http/mutationRoutes.js';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes.js';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes.js';
import { getReferenceRepositories } from '../../../src/persistence/reference/runtime.js';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture.js';
import { wire, session, seedMutationState } from './mutationDifferentialSupport.js';

describe('Browser partial form saves', function () {
  this.timeout(150000);
  it('binds row edits to the signed-in editor and preserves unrendered metadata across reordered saves', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [...referenceReadDeclarations, ...recordQueryReadDeclarations, ...mutationDeclarations],
      configuration: {
        auth: {
          roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
          rules: [{ path: '/:branding/:portal(/*)', role: 'Admin', can_update: true }],
        },
      },
    });
    try {
      const oid = 'reference-record';
      const login = await session(f);
      await seedMutationState(f, login);
      const refs = getReferenceRepositories(f.owner);
      const form = await refs.forms.findByName('dataRecord', f.brand.id);
      assert(form);
      assert(
        await refs.forms.replaceConfiguration(
          form,
          {
            name: 'dataRecord',
            type: 'dataRecord',
            componentDefinitions: [
              { name: 'title', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } },
              {
                name: 'rows',
                component: {
                  class: 'RepeatableComponent',
                  config: {
                    allowZeroRows: true,
                    elementTemplate: {
                      name: '',
                      component: {
                        class: 'GroupComponent',
                        config: {
                          componentDefinitions: [
                            {
                              name: 'name',
                              component: { class: 'SimpleInputComponent' },
                              model: { class: 'SimpleInputModel' },
                            },
                          ],
                        },
                      },
                      model: { class: 'GroupModel' },
                    },
                  },
                },
                model: { class: 'RepeatableModel' },
              },
            ],
          },
          true
        )
      );
      await f.client
        .db()
        .collection('record')
        .updateOne(
          { redboxOid: oid },
          {
            $set: {
              metadata: {
                title: 'Title',
                privateField: 'unrendered-root',
                rows: [
                  { name: 'First', other: 'unrendered-first' },
                  { name: 'Second', other: 'unrendered-second' },
                ],
              },
            },
          }
        );
      const base = f.url + '/default/rdmp/record';
      const headers = { ...login, Origin: referenceOrigin, 'X-ReDBox-Api-Version': '2.0' };
      const deliver = () =>
        wire(base + '/form/dataRecord/' + oid + '?edit=true&formSave=true&rowEdits=true', 'GET', headers);
      const delivered = await deliver();
      assert.equal(delivered.status, 200, delivered.text);
      assert(!delivered.text.includes('unrendered-'));
      const meta = JSON.parse(delivered.text).meta;
      const path = '["rows"]';
      assert.deepEqual(meta.editableRowPaths, [path]);
      const proofs = meta.rowProofs[path];
      assert.equal(proofs.length, 2);
      const save = (actor: typeof login, edits: unknown[]) =>
        wire(
          base + 'meta/' + oid + '?formSave=true&formName=dataRecord&rowEdits=true',
          'PUT',
          {
            ...headers,
            ...actor,
            'Content-Type': 'application/json',
            'If-Match': String(delivered.headers.etag),
            'X-ReDBox-Form-Fingerprint': meta.formFingerprint,
          },
          JSON.stringify({
            metadata: {
              title: 'Edited',
              privateField: 'ignored',
              rows: [{ name: 'Changed', other: 'ignored' }, { name: 'First' }],
            },
            rowEdits: { [path]: edits },
          })
        );
      const reversed = [
        { source: 1, proof: proofs[1] },
        { source: 0, proof: proofs[0] },
      ];
      const otherSession = await session(f);
      const other = await withoutSideEffects(f, () => save(otherSession, reversed));
      assert.equal(other.status, 400, other.text);
      const duplicate = await withoutSideEffects(f, () => save(login, [reversed[0], reversed[0]]));
      assert.equal(duplicate.status, 400, duplicate.text);
      const saved = await save(login, reversed);
      assert.equal(saved.status, 200, saved.text);
      assert(!saved.text.includes('unrendered-'), saved.text);
      const response = JSON.parse(saved.text);
      assert.equal(response.data.redboxOid, oid);
      assert.deepEqual(response.meta.confirmedListPaths, [path]);
      assert.notDeepEqual(response.meta.savedRowProofs[path], proofs);
      assert.deepEqual((await f.data.storage().getMeta(oid)).metadata, {
        title: 'Edited',
        privateField: 'unrendered-root',
        rows: [
          { name: 'Changed', other: 'unrendered-second' },
          { name: 'First', other: 'unrendered-first' },
        ],
      });
      assert.deepEqual(JSON.parse((await deliver()).text).meta.rowProofs, response.meta.savedRowProofs);
    } finally {
      await f.close();
    }
  });
});
