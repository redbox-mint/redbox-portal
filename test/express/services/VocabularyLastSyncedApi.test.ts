export {};
const { current, service } = require('../../helpers/portalFixture.cjs');
const cleanup: Array<() => Promise<unknown>> = [];
async function release(tasks = cleanup.splice(0).reverse()) {
  const errors: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Vocabulary fixture cleanup failed');
}
import { csrf as csrfToken } from '../../helpers/csrf';
function ownSession(agent: supertest.Agent, branding = 'default') {
  cleanup.push(async () => {
    const token = await csrfToken(agent);
    await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).expect(302);
  });
}
const persistence = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const vocabulary = () => persistence.getVocabularyRepositories(current().owner);
async function fixtureCreate(name: string, values: object) {
  if (name === 'Vocabulary') return vocabulary().createVocabulary(values);
  if (name === 'VocabularyEntry') return vocabulary().createEntry(values);
  throw new Error('Unknown vocabulary fixture ' + name);
}
async function fixtureRemove(name: string, where: any) {
  const ids = [where.id ?? where.vocabulary].flat();
  await release(ids.map(id => async () => {
    if (name === 'VocabularyEntry') return vocabulary().removeVocabularyEntries(id);
    if (name === 'Vocabulary') return vocabulary().removeVocabulary(id);
    throw new Error('Unknown vocabulary fixture ' + name);
  }));
}

import { randomUUID } from 'node:crypto';
import supertest from 'supertest';

describe('Vocabulary last successful sync API', function () {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { name };
    const saved = await table.find(filter).toArray();
    const ids = saved.map((row: any) => row._id);

    cleanup.push(async () => {
      const rows = await table.find(filter).toArray();
      const affected = rows.map((row: any) => row._id).filter((id: any) => !ids.some((old: any) => old.equals(id)));
      await release([
        () => entries.deleteMany({ vocabulary: { $in: affected } }),
        () => table.deleteMany({ _id: { $in: affected } }),
      ]);
    });
  });
  this.timeout(60_000);
  let admin: supertest.Agent;
  let vocabulary: any;
  const name = `last-sync-api-${randomUUID()}`;
  const app = () => current().server;
  before(async () => {
    admin = supertest.agent(app());
    await admin.get('/default/rdmp/user/login').expect(200);
    const csrf = (await admin.get('/csrfToken').expect(200)).body._csrf;
    await admin.post('/user/login_local').set('X-CSRF-Token', csrf).set('X-Source', 'jsclient')
      .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' }).expect(200);
    ownSession(admin);
    const brand = service('BrandingService').getDefault();
    vocabulary = await fixtureCreate('Vocabulary', { branding: brand.id, name, slug: name, type: 'flat', source: 'rva', sourceId: name, lastSyncedAt: '2026-01-02T03:04:05.000Z' });
  });
  after(async () => {
    await release([
      async () => { if (vocabulary) await fixtureRemove('Vocabulary', { id: vocabulary.id }); },
      () => release(),
    ]);
  });
  it('returns the stored last successful RVA timestamp in the vocabulary list', async () => {
    const result = (await admin.get('/default/rdmp/api/vocabulary').set('X-ReDBox-Api-Version', '2.0').query({ q: name }).expect(200)).body.data;
    expect(result.records.find((row: any) => String(row.id) === String(vocabulary.id)).lastSyncedAt).to.equal('2026-01-02T03:04:05.000Z');
  });
});
