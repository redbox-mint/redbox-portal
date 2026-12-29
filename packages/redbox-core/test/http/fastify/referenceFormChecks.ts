import { request } from 'node:http';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import * as grants from '../../../src/RecordRouteForm';
import { INITIAL_RECORD_REVISION } from '../../../src/RecordStorageConcurrency';
import { formatRecordEntityTag } from '../../../src/RecordEntityTag';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { recordMutationRoutes } from '../../../src/http/mutationRoutes';
import { session, settleMutationWork, type Fixture, type Wire } from './mutationDifferentialSupport';
import { referenceOrigin } from './referenceProductionFixture';

type Send = (url: string, method: string, headers: Record<string, string>, body?: string) => Promise<Wire>;
const oid = 'reference-record';
const base = '/default/rdmp/record/form/dataRecord/' + oid;
const path = JSON.stringify(['rows']);
const alternate = '?edit=true&rowEdits=true&formName=reviewForm';
const version = { 'X-ReDBox-API-Version': '2.0' };

export function referenceFormScope(send: Send) {
  const update = recordMutationRoutes.find(row => row.controller === 'RecordController' && row.action === 'update');
  assert(update);
  return {
    declarations: [...referenceReadDeclarations, update],
    referenceForms: {
      async beforeActivation(url: string) {
        const early = await send(url + base, 'GET', version);
        assert.equal(early.status, 503);
        assert.deepEqual(JSON.parse(early.text), { error: 'application-not-ready' });
        assert.equal(early.headers['set-cookie'], undefined);
      },
    },
  };
}

// FM-023 delivers serialized JSON. Disconnect after the first network chunk,
// then require the same authenticated session to read the whole representation.
async function interruptForm(url: string, cookie: string) {
  await new Promise<void>((resolve, reject) => {
    const req = request(url, { agent: false, headers: { ...version, Cookie: cookie } }, res => {
      res.once('error', reject);
      res.once('data', (chunk: Buffer) => {
        try {
          assert.equal(res.statusCode, 200);
          assert(chunk.length > 0 && chunk.length < Number(res.headers['content-length']));
          res.once('close', resolve);
        } catch (error) { reject(error); }
        finally { res.destroy(); }
      });
      res.once('end', () => reject(new Error('Expected interrupted form response')));
    });
    req.setTimeout(15000, () => req.destroy(new Error('Form read timed out')));
    req.once('error', reject);
    req.end();
  });
}

// Run after the read matrix so a successful write cannot change its oracle.
export async function checkReferenceForms(f: Fixture, send: Send) {
  const records = f.client.db().collection('record');
  const match = { redboxOid: oid };
  const seeded = await records.updateOne(match, { $set: {
    workflow: { stage: 'draft', stageLabel: 'Draft' },
    metaMetadata: { brandId: f.brand.id, type: 'dataRecord', form: 'dataRecord', searchCore: 'default',
      attachmentFields: [], createdBy: 'pilot-admin', createdOn: '2026-01-02T00:00:00.000Z', packageType: 'dataRecord' },
    'metadata.rows': ['first', 'second'], 'metadata.privateRows': ['outside-form-marker'],
  } });
  assert.equal(seeded.matchedCount, 1);
  const large = 'form-stream-'.repeat(16384);
  await records.updateOne(match, { $set: { 'metadata.title': large } });
  const login = await session(f);
  const second = await session(f);
  assert(login.Cookie !== second.Cookie);
  const get = (suffix: string, cookie = login.Cookie, method = 'GET') =>
    send(f.url + base + suffix, method, { ...version, Cookie: cookie });
  const conflict = (response: Wire) => {
    assert.equal(response.status, 409);
    assert.equal(JSON.parse(response.text).errors[0].code, 'form-definition-changed');
  };
  await interruptForm(f.url + base, login.Cookie);
  const complete = await get('');
  assert.equal(complete.status, 200);
  assert.equal(Number(complete.headers['content-length']), Buffer.byteLength(complete.text));
  assert(complete.text.includes(large));
  await records.updateOne(match, { $set: { 'metadata.title': 'Reference' } });
  const before = await records.findOne(match);
  assert(before);
  // Storage owns the initial revision regardless of the create candidate.
  assert.equal(before.revision, INITIAL_RECORD_REVISION);
  const savedRevision = INITIAL_RECORD_REVISION + 1;
  const initial = await get('?edit=true');
  assert.equal(initial.status, 200);
  const original = JSON.parse(initial.text).meta;
  assert.equal(original.formName, 'dataRecord');
  assert.equal(original.oid, oid);
  assert.equal(original.revision, INITIAL_RECORD_REVISION);
  assert.equal(original.entityTag, formatRecordEntityTag(oid, INITIAL_RECORD_REVISION));
  assert.equal(initial.headers.etag, original.entityTag);
  assert.match(original.formFingerprint, /^sha256:[0-9a-f]{64}$/);
  assert(!Object.hasOwn(original, 'rowProofs'));
  conflict(await get(alternate));
  const foreign = await send(f.url + base.replace(oid, 'foreign-record') + '?edit=true', 'GET',
    { ...version, Cookie: login.Cookie });
  assert.equal(foreign.status, 403);
  assert.equal(JSON.parse(foreign.text).errors[0].code, 'view-error-no-permissions');
  assert.equal((await get('?edit=true&rowEdits[]=true')).status, 400);

  // The page that issues the name grant is outside FM-023. Use the real
  // request's store once, then require independent reads and saves to find it.
  const read = grants.readRouteForm;
  const issue = sinon.stub(grants, 'readRouteForm').callsFake(async (scope, id, selector) => {
    assert.equal(id, oid);
    assert.deepEqual(selector, { formName: 'reviewForm' });
    assert.equal(scope.user?.username, 'pilot-admin');
    await grants.storeRouteForm(scope, {
      oid, brandId: f.brand.id, username: 'pilot-admin', recordType: 'dataRecord',
      storedForm: 'dataRecord', stage: 'draft', formName: 'reviewForm',
    });
    return read(scope, id, selector);
  });
  try {
    assert.equal((await get(alternate)).status, 200);
    sinon.assert.calledOnce(issue);
  } finally {
    issue.restore();
  }
  conflict(await get(alternate, second.Cookie));
  conflict(await get(alternate + '&targetStep=unreachable'));
  conflict(await get('?edit=false&formName=reviewForm'));
  const unavailable = sinon.stub(grants, 'storeRouteForm').rejects(new Error('private-grant-diagnostic'));
  let storeFailure: Wire;
  try {
    storeFailure = await get(alternate);
    sinon.assert.calledOnce(unavailable);
    assert.equal(storeFailure.status, 500);
    assert.doesNotMatch(storeFailure.text, /private-grant-diagnostic|formRowProofKey|rowProofs/);
    assert.equal(typeof JSON.parse(storeFailure.text).errors[0].title, 'string');
  } finally {
    unavailable.restore();
  }
  const delivered = await get(alternate);
  assert.equal(delivered.status, 200);
  assert.doesNotMatch(delivered.text, /outside-form-marker|formRowProofKey/);
  const { meta } = JSON.parse(delivered.text);
  assert.equal(meta.formName, 'reviewForm');
  assert.equal(meta.revision, INITIAL_RECORD_REVISION);
  assert.equal(meta.entityTag, original.entityTag);
  assert.match(meta.formFingerprint, /^route:sha256:[0-9a-f]{64}$/);
  assert.deepEqual(meta.editableRowPaths, [path]);
  assert.deepEqual(Object.keys(meta.rowProofs), [path]);
  const proofs: string[] = meta.rowProofs[path];
  assert.equal(proofs.length, 2);
  for (const proof of proofs) assert.match(proof, /^[A-Za-z0-9_-]{43}$/);
  assert(proofs[0] !== proofs[1]);
  const repeat = await get(alternate);
  assert.equal(repeat.status, 200);
  assert.deepEqual(JSON.parse(repeat.text).meta.rowProofs, meta.rowProofs);
  const head = await get(alternate, login.Cookie, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  assert.equal(head.headers.etag, original.entityTag);
  assert.equal(Number(head.headers['content-length']), Buffer.byteLength(delivered.text));

  const save = (actor: typeof login, proof: string, csrf = true) => send(
    f.url + '/default/rdmp/recordmeta/' + oid + '?formSave=true&rowEdits=true&formName=reviewForm',
    'PUT', {
      ...version, Cookie: actor.Cookie, Origin: referenceOrigin, 'Content-Type': 'application/json',
      ...(csrf ? { 'X-CSRF-Token': actor['X-CSRF-Token'] } : {}),
      'If-Match': original.entityTag, 'X-ReDBox-Form-Fingerprint': meta.formFingerprint,
    },
    JSON.stringify({ metadata: { rows: ['revised'] }, rowEdits: { [path]: [{ source: 1, proof }] } })
  );
  assert.equal((await save(login, proofs[1], false)).status, 403);
  conflict(await save(second, proofs[1]));
  const wrongRow = await save(login, proofs[0]);
  assert.equal(wrongRow.status, 400);
  assert.match(JSON.parse(wrongRow.text).errors[0].detail, /repeatable row/);
  assert.deepEqual(await records.findOne(match), before);
  const saved = await save(login, proofs[1]);
  assert.equal(saved.status, 200);
  assert.doesNotMatch(saved.text, /outside-form-marker|formRowProofKey/);
  const result = JSON.parse(saved.text);
  assert.equal(result.meta.success, true);
  assert.equal(result.data.redboxOid, oid);
  assert.deepEqual(result.meta.confirmedListPaths, [path]);
  await settleMutationWork(f);
  const after = await records.findOne(match);
  assert(after);
  assert.equal(after.revision, savedRevision);
  assert.equal(after.metaMetadata.form, 'dataRecord');
  assert.equal(after.workflow.stage, 'draft');
  assert.deepEqual(after.metadata.rows, ['revised']);
  assert.deepEqual(after.metadata.privateRows, ['outside-form-marker']);
  const refreshed = await get(alternate);
  assert.equal(refreshed.status, 200);
  const next = JSON.parse(refreshed.text).meta;
  assert.equal(next.revision, savedRevision);
  assert.equal(next.entityTag, formatRecordEntityTag(oid, savedRevision));
  assert.equal(refreshed.headers.etag, next.entityTag);
  assert.equal(next.formFingerprint, meta.formFingerprint);
  assert.deepEqual(next.rowProofs[path], result.meta.savedRowProofs[path]);
  assert.equal(next.rowProofs[path].length, 1);
  assert(!proofs.includes(next.rowProofs[path][0]));
  return {
    storeFailure: storeFailure.text, initial: original.formFingerprint, selected: meta.formFingerprint, etag: next.entityTag,
    confirmed: result.meta.confirmedListPaths, outcome: result.meta.outcome,
    rows: after.metadata.rows, title: after.metadata.title, stage: after.workflow.stage, revision: after.revision,
  };
}
