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

describe('VocabularyService integration', function () {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { name: /^(Batch tree |Invalid (duplicate identifiers|cyclic parents|missing parent) |Service Tree |Service Expand Path |Missing parent fixture )/ };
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

  it('imports identified entries with normalized values and a complete parent tree', async function () {
    let vocabularyId: string | null = null;
    try {
      const vocabulary = await service('VocabularyService').create({
        name: `Batch tree ${Date.now()}`,
        branding: 'default',
        type: 'tree',
        entries: [
          {
            id: 'source-root',
            identifier: 'root',
            label: ' Root ',
            value: ' ROOT ',
            children: [
              {
                id: 'source-child',
                identifier: 'child',
                label: ' Child ',
                value: '',
                historical: true,
                children: [{ id: 'source-leaf', identifier: 'leaf', label: 'Leaf', value: ' LEAF ' }],
              },
              {
                id: 'source-sibling',
                identifier: 'sibling',
                label: 'Sibling',
                value: 'sibling',
              },
            ],
          },
        ],
      });
      vocabularyId = vocabulary.id;
      const entries = await fixtureRows("VocabularyEntry", { vocabulary: vocabulary.id });
      expect(entries).to.have.length(4);
      const byIdentifier = new Map(entries.map(entry => [entry.identifier, entry]));
      const root = byIdentifier.get('root');
      const child = byIdentifier.get('child');
      const leaf = byIdentifier.get('leaf');
      const sibling = byIdentifier.get('sibling');
      expect(root?.label).to.equal('Root');
      expect(root?.labelLower).to.equal('root');
      expect(root?.value).to.equal('ROOT');
      expect(root?.valueLower).to.equal('root');
      expect(child?.value).to.equal('');
      expect(child?.historical).to.equal(true);
      expect(child?.parent).to.equal(root?.id);
      expect(sibling?.parent).to.equal(root?.id);
      expect(leaf?.parent).to.equal(child?.id);
      const tree = await service('VocabularyService').getTree(vocabulary.id);
      expect(tree).to.have.length(1);
      expect(tree[0].children).to.have.length(2);
    } finally {
      if (vocabularyId) {
        await fixtureRemove("VocabularyEntry", { vocabulary: vocabularyId });
        await fixtureRemove("Vocabulary", { id: vocabularyId });
      }
    }
  });

  for (const [name, entries, message] of [
    [
      'duplicate identifiers',
      [
        { id: 'a', identifier: 'same', label: 'A', value: 'a' },
        { id: 'b', identifier: ' same ', label: 'B', value: 'b' },
      ],
      'VocabularyEntry.identifier must be unique within a vocabulary',
    ],
    [
      'cyclic parents',
      [
        { id: 'a', identifier: 'a', label: 'A', value: 'a', parent: 'b' },
        { id: 'b', identifier: 'b', label: 'B', value: 'b', parent: 'a' },
      ],
      'VocabularyEntry cycle detected',
    ],
    [
      'missing parent',
      [{ id: 'child', identifier: 'child', label: 'Child', value: 'child', parent: '000000000000000000000001' }],
      'VocabularyEntry.parent must belong to the replacement entries',
    ],
  ] as const) {
    it(`rejects ${name} and cleans up a failed import`, async function () {
      const beforeCount = await fixtureCount("VocabularyEntry", {});
      const vocabularyName = `Invalid ${name} ${Date.now()}`;
      let rejected: unknown;
      try {
        await service('VocabularyService').create({
          name: vocabularyName,
          branding: 'default',
          type: 'tree',
          entries: [...entries],
        });
      } catch (error) {
        rejected = error;
      }
      expect((rejected as Error)?.message).to.contain(message);
      expect(await fixtureRow("Vocabulary", { name: vocabularyName })).to.equal(null);
      expect(await fixtureCount("VocabularyEntry", {})).to.equal(beforeCount);
    });
  }

  it('rejects a missing parent at the persistence boundary and leaves no entries', async () => {
    const beforeCount = await fixtureCount('VocabularyEntry', {});
    const name = 'Missing parent fixture ' + Date.now();
    const row = await fixtureCreate('Vocabulary', { name, branding: 'default', type: 'tree' });
    let rejected: unknown;
    try {
      let validationError: unknown;
      try {
        await service('VocabularyService').validateParent(row.id, null, '000000000000000000000001');
      } catch (error) {
        validationError = error;
      }
      expect((validationError as Error)?.message).to.contain('VocabularyEntry.parent not found');
      await fixtureCreate('VocabularyEntry', { vocabulary: row.id, label: 'Child', value: 'child',
        parent: '000000000000000000000001' });
    } catch (error) {
      rejected = error;
    } finally {
      await release([
        () => fixtureRemove('VocabularyEntry', { vocabulary: row.id }),
        () => fixtureRemove('Vocabulary', { id: row.id }),
      ]);
    }
    expect((rejected as Error)?.message).to.contain('VocabularyEntry.parent not found');
    expect(await fixtureRow('Vocabulary', { name })).to.equal(null);
    expect(await fixtureCount('VocabularyEntry', {})).to.equal(beforeCount);
  });

  it('builds tree structure from entries', async function () {
    let vocabularyId: string | null = null;

    try {
      const vocabulary = await fixtureCreate("Vocabulary", {
        name: `Service Tree ${Date.now()}`,
        branding: 'default',
        type: 'tree',
        source: 'local'
      });
      vocabularyId = vocabulary.id;

      const parent = await fixtureCreate("VocabularyEntry", {
        vocabulary: vocabulary.id,
        label: 'Parent',
        value: 'parent',
        order: 0
      });

      // value can be empty string
      await fixtureCreate("VocabularyEntry", {
        vocabulary: vocabulary.id,
        label: 'Child',
        value: '',
        parent: parent.id,
        order: 1
      });

      let invalidEntryLabelErr = null;
      try {
        await fixtureCreate("VocabularyEntry", {
          vocabulary: vocabulary.id,
          label: '',
          value: 'child2',
          parent: parent.id,
          order: 2
        });
      } catch (err) {
        invalidEntryLabelErr = err;
      }
      expect(invalidEntryLabelErr?.code).to.equal('E_INVALID_NEW_RECORD');
      expect(invalidEntryLabelErr?.message).to.equal('Invalid persistence field: label.');

      const tree = await service('VocabularyService').getTree(vocabulary.id);
      expect(tree).to.have.length(1);
      expect(tree[0].children).to.have.length(1);
    } finally {
      if (vocabularyId) {
        await fixtureRemove("VocabularyEntry", { vocabulary: vocabularyId });
        await fixtureRemove("Vocabulary", { id: vocabularyId });
      }
    }
  });

  it('expands notation paths with shared ancestors and missing entries', async function () {
    let vocabularyId: string | null = null;

    try {
      const vocabulary = await fixtureCreate("Vocabulary", {
        name: `Service Expand Path ${Date.now()}`,
        branding: 'default',
        type: 'tree',
        source: 'local'
      });
      vocabularyId = vocabulary.id;

      const root = await fixtureCreate("VocabularyEntry", {
        vocabulary: vocabulary.id,
        label: 'Root',
        value: '08',
        identifier: '08',
        order: 0
      });

      const ai = await fixtureCreate("VocabularyEntry", {
        vocabulary: vocabulary.id,
        label: 'Artificial Intelligence',
        value: '0801',
        identifier: '0801',
        parent: root.id,
        order: 1
      });

      const data = await service('VocabularyService').expandPaths('default', vocabulary.id, ['0801', '0802', '0801', '9999']);
      expect(data).to.not.equal(null);
      expect(data?.meta.vocabularyId).to.equal(vocabulary.id);
      expect(data?.meta.notations).to.deep.equal(['0801', '0802', '9999']);
      expect(data?.paths['0801']).to.have.length(2);
      expect(data?.paths['0801'][0].id).to.equal(root.id);
      expect(data?.paths['0801'][0].hasChildren).to.equal(true);
      expect(data?.paths['0801'][1].id).to.equal(ai.id);
      expect(data?.paths['0801'][1].notation).to.equal('0801');
      expect(data?.paths['0801'][1].hasChildren).to.equal(false);
      expect(data?.paths['0802']).to.deep.equal([]);
      expect(data?.paths['9999']).to.deep.equal([]);
    } finally {
      if (vocabularyId) {
        await fixtureRemove("VocabularyEntry", { vocabulary: vocabularyId });
        await fixtureRemove("Vocabulary", { id: vocabularyId });
      }
    }
  });
});
