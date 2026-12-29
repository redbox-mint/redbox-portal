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
const persistence = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const vocabulary = () => persistence.getVocabularyRepositories(current().owner);
async function fixtureCount(name: string, where: object) {
  return name === 'Vocabulary' ? vocabulary().countVocabularies(where) : vocabulary().countEntries(where);
}
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
function isolateRegistry() {
  const owner = service('RvaImportService');
  const previous = owner.resourcesClient;
  const suffix = randomUUID();
  const metadata = sinon.stub().callsFake(async (id: number) => {
    expect([316, 317]).to.include(id);
    return { data: { id, slug: 'offline-rva-' + id, title: 'Offline ' + suffix + id,
      version: [{ id: id + 1000, status: 'current' }] } };
  });
  const concepts = sinon.stub().callsFake(async (version: number) => {
    expect([1316, 1317]).to.include(version);
    return { data: [{ id: '08', label: 'Computing', children: [{ id: '0801', label: 'AI' }] }] };
  });
  cleanup.push(async () => { owner.resourcesClient = previous; });
  owner.resourcesClient = { getVocabularyById: metadata, getVersionArtefactConceptTree: concepts };
  return { metadata, concepts };
}

import { expect } from 'chai';

describe('RvaImportService integration', function () {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { slug: 'offline-rva-316' };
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
  after(async () => { await release(); });
  it('imports RVA vocabulary 316 from offline registry responses', async function () {
    this.timeout(60000);
    const { metadata, concepts } = isolateRegistry();
    const imported = await service('RvaImportService').importRvaVocabulary('316');
    sinon.assert.calledOnceWithExactly(metadata, 316, true, true, true, true, { headers: { Accept: 'application/json' } });
    sinon.assert.calledOnceWithExactly(concepts, 1316, { headers: { Accept: 'text/plain' } });
    expect(imported).to.exist;
    expect(imported.source).to.equal('rva');
    expect(String(imported.sourceId)).to.equal('316');
    expect(imported.sourceVersionId).to.be.a('string');
    expect(String(imported.sourceVersionId)).to.not.equal('');

    const entryCount = await fixtureCount("VocabularyEntry", { vocabulary: imported.id });
    expect(entryCount).to.be.greaterThan(0);
  });
});
