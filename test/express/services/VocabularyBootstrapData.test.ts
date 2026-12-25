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
async function fixtureRows(name: string, where: object = {}, page?: object): Promise<any[]> {
  return name === 'Vocabulary' ? vocabulary().listVocabularies(where, page) : vocabulary().listEntries(where, page);
}
async function fixtureRow(name: string, where: object) {
  return (await fixtureRows(name, where))[0] ?? null;
}
async function fixtureCount(name: string, where: object) {
  return name === 'Vocabulary' ? vocabulary().countVocabularies(where) : vocabulary().countEntries(where);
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
import sinon from 'sinon';
import * as path from 'node:path';

describe('Vocabulary bootstrap data integration', function () {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { $or: [{ slug: 'anzsrc-toa' }, { source: 'rva', sourceId: { $in: ['316', '317'] } }] };
    const saved = await table.find(filter).toArray();
    const ids = saved.map((row: any) => row._id);
    const children = await entries.find({ vocabulary: { $in: ids } }).toArray();
    cleanup.push(async () => {
      const rows = await table.find(filter).toArray();
      const affected = [...ids, ...rows.map((row: any) => row._id)];
      await release([
        () => entries.deleteMany({ vocabulary: { $in: affected } }),
        () => table.deleteMany({ _id: { $in: affected } }),
        ...saved.map((row: any) => () => table.replaceOne({ _id: row._id }, row, { upsert: true })),
        ...children.map((row: any) => () => entries.replaceOne({ _id: row._id }, row, { upsert: true })),
      ]);
    });
  });
  let importStub: sinon.SinonSpy;
  const getVocabularyService = (): { bootstrapData: () => Promise<void> } => {
    return service('VocabularyService') as { bootstrapData: () => Promise<void> };
  };

  const cleanupBootstrapVocabularies = async (): Promise<void> => {
    const existing = await fixtureRows("Vocabulary", {
      or: [
        { slug: 'anzsrc-toa' },
        { source: 'rva', sourceId: ['316', '317'] }
      ]
    });
    const ids = existing.map((vocabulary: { id: string }) => vocabulary.id);
    if (ids.length > 0) {
      await fixtureRemove("VocabularyEntry", { vocabulary: ids });
      await fixtureRemove("Vocabulary", { id: ids });
    }
  };

  before(async function () {
    this.timeout(60000);
    await cleanupBootstrapVocabularies();

    const input = service('VocabularyService').input;
    const original = input.config;
    cleanup.push(async () => { input.config = original; });
    input.config = {
      ...original,
      bootstrap: { ...original.bootstrap, bootstrapDataPath: path.resolve(process.cwd(), 'bootstrap-data') },
      vocab: { ...original.vocab, bootstrapRvaImports: true },
    };
    isolateRegistry();
    importStub = sinon.spy(service('RvaImportService'), 'importRvaVocabulary');
    cleanup.push(async () => importStub.restore());
    cleanup.push(() => service('VocabularyService').drain());
  });

  after(async () => { await release(); });

  it('creates local and RVA vocabularies on first bootstrap', async function () {
    this.timeout(60000);

    await getVocabularyService().bootstrapData();

    const local = await fixtureRow("Vocabulary", { slug: 'anzsrc-toa' });
    expect(local).to.exist;

    const entryCount = await fixtureCount("VocabularyEntry", { vocabulary: local?.id });
    expect(entryCount).to.equal(4);

    const importedCount = await fixtureCount("Vocabulary", { source: 'rva', sourceId: ['316', '317'] });
    expect(importedCount).to.equal(2);
    expect(importStub.callCount).to.equal(2);
  });

  it('is idempotent when bootstrapData is called repeatedly', async function () {
    this.timeout(60000);

    await getVocabularyService().bootstrapData();

    const localCount = await fixtureCount("Vocabulary", { slug: 'anzsrc-toa' });
    const importedCount = await fixtureCount("Vocabulary", { source: 'rva', sourceId: ['316', '317'] });

    expect(localCount).to.equal(1);
    expect(importedCount).to.equal(2);
    expect(importStub.callCount).to.equal(2);
  });
});
