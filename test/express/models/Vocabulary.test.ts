export {};
const { current } = require('../../helpers/portalFixture.cjs');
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
async function fixtureCreate(name: string, values: object) {
  if (name === 'Vocabulary') return vocabulary().createVocabulary(values);
  if (name === 'VocabularyEntry') return vocabulary().createEntry(values);
  throw new Error('Unknown vocabulary fixture ' + name);
}

const chai = require('chai');
const { expect } = chai;

describe('Vocabulary Models', () => {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { name: /^(My Test Vocabulary$|Bad Type |RVA Missing SourceId |Entry Norm )/ };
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
  it('creates local vocab with auto-generated slug', async () => {
    const created = await fixtureCreate("Vocabulary", {
      name: 'My Test Vocabulary',
      branding: 'default'
    });

    expect(created.slug).to.equal('my-test-vocabulary');
    expect(created.type).to.equal('flat');
    expect(created.source).to.equal('local');
  });

  it('rejects invalid vocabulary type', async () => {
    try {
      await fixtureCreate("Vocabulary", {
        name: `Bad Type ${Date.now()}`,
        branding: 'default',
        type: 'invalid-type'
      });
      expect.fail('expected invalid type to fail');
    } catch (err) {
      expect(String(err.message || err)).to.match(/Vocabulary.type must be one of/i);
    }
  });

  it('requires sourceId when source=rva', async () => {
    try {
      await fixtureCreate("Vocabulary", {
        name: `RVA Missing SourceId ${Date.now()}`,
        branding: 'default',
        source: 'rva'
      });
      expect.fail('expected missing sourceId to fail');
    } catch (err) {
      expect(String(err.message || err)).to.match(/sourceId is required/i);
    }
  });

  it('normalizes labelLower/valueLower for entries', async () => {
    const vocab = await fixtureCreate("Vocabulary", { name: `Entry Norm ${Date.now()}`, branding: 'default' });
    const entry = await fixtureCreate("VocabularyEntry", {
      vocabulary: vocab.id,
      label: 'Science',
      value: 'HTTP://EXAMPLE.ORG/SCI'
    });

    expect(entry.labelLower).to.equal('science');
    expect(entry.valueLower).to.equal('http://example.org/sci');
    expect(entry.historical === true).to.equal(false);
  });
});
