import type { MongoFilterExpr } from '@prisma/orm-mongo/query-ast';
import type { CorePrismaClient } from '../prisma/client.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { prismaCommand } from '../prisma/documents.js';
import { vocabularyFields } from './fields.js';
import type { VocabularyPage } from './VocabularyRepositories.js';
import type {
  VocabularyRepositories,
  VocabularyRow,
  EntryRow,
  SourceRow,
  CategoryRow,
  CrosswalkRow,
  MappingRow,
  SyncRunRow,
} from './VocabularyRepositories.js';
import { vocabularySelection, entrySelection, entryLookup, sourceSelection, crosswalkSelection } from './selections.js';
import {
  encodeVocabulary,
  prepareVocabulary,
  encodePreparedVocabulary,
  decodeVocabulary,
  vocabularyCriteria,
  vocabularySort,
  vocabularyOperation,
} from './physical.js';
import { legacyModelPage } from '../pagination.js';
export type VocabularyCollection =
  | 'vocabulary'
  | 'vocabularyentry'
  | 'figsharevocabularysource'
  | 'figsharevocabularycategory'
  | 'figsharevocabularycrosswalk'
  | 'figsharevocabularycrosswalkmapping'
  | 'figsharevocabularysyncrun';
type Values = Record<string, unknown>;
interface VocabularyDocuments {
  list(collection: VocabularyCollection, where: Values, page?: PostgresqlDocumentPage): Promise<Values[]>;
  find(collection: VocabularyCollection, where: Values): Promise<Values | null>;
  create(collection: VocabularyCollection, values: Values): Promise<Values>;
  createEntries(values: Values[]): Promise<Values[]>;
  update(collection: VocabularyCollection, where: Values, values: Values): Promise<Values | null>;
  delete(collection: VocabularyCollection, where: Values, many: boolean): Promise<void>;
  expire(where: Values, values: Values): Promise<void>;
  count(collection: VocabularyCollection, where: Values): Promise<number>;
}

export function prismaVocabularyRepositories(
  client: CorePrismaClient,
  findBrand: (name: string) => Promise<{ id: string } | null>
): VocabularyRepositories {
  const updates = {
    vocabulary: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.vocabulary.where(where).update(values),
    vocabularyentry: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.vocabularyentry.where(where).update(values),
    figsharevocabularysource: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.figsharevocabularysource.where(where).update(values),
    figsharevocabularycategory: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.figsharevocabularycategory.where(where).update(values),
    figsharevocabularycrosswalk: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.figsharevocabularycrosswalk.where(where).update(values),
    figsharevocabularycrosswalkmapping: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.figsharevocabularycrosswalkmapping.where(where).update(values),
    figsharevocabularysyncrun: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.figsharevocabularysyncrun.where(where).update(values),
  };
  const model = (collection: VocabularyCollection) => client.orm[collection];
  return vocabularyRepositories(
    {
      async list(collection, where, page = {}) {
        let query = model(collection).where(prismaModelFilter(where));
        if (page.sort) query = query.orderBy(page.sort);
        if (page.start !== undefined) query = query.offset(page.start);
        if (page.rows !== undefined) query = query.limit(page.rows);
        return query.all().toArray();
      },
      find: (collection, where) => model(collection).where(prismaModelFilter(where)).first(),
      create: (collection, values) => model(collection).create(prismaModelValues(values)),
      createEntries: values => client.orm.vocabularyentry.createAll(values.map(prismaModelValues)).toArray(),
      update: (collection, where, values) => updates[collection](prismaModelFilter(where), prismaModelValues(values)),
      async delete(collection, where, many) {
        const query = model(collection).where(prismaModelFilter(where));
        if (many) await query.deleteAndCount();
        else await query.delete();
      },
      async expire(where, values) {
        const model = client.orm.figsharevocabularysyncrun;
        const predicate = prismaModelFilter(where);
        // Recheck the original predicate so an applying preview cannot be expired.
        for (const row of await model.where(predicate).select('_id').all().toArray())
          await model.where(predicate).where({ _id: row._id }).update(prismaModelValues(values));
      },
      async count(collection, where) {
        const objectIds = [
          '_id',
          ...Object.entries(vocabularyFields[collection])
            .filter(([, field]) => field.type === 'id')
            .map(([name]) => name),
        ];
        const query = client.query.from(collection).match(prismaModelFilter(where, objectIds)).count('total');
        return (await prismaCommand<{ total: number } | undefined>(client, query.build()))?.total ?? 0;
      },
    },
    findBrand
  );
}

export function vocabularyRepositories(
  documents: VocabularyDocuments,
  findBrand: (name: string) => Promise<{ id: string } | null>
): VocabularyRepositories {
  type Collection = VocabularyCollection;
  const list = async <T>(collection: Collection, lookup: object, options?: VocabularyPage): Promise<T[]> => {
    const page = legacyModelPage(options?.offset, options?.limit);
    if (page.limit === 0) return [];
    const rows = await documents.list(collection, vocabularyCriteria(collection, lookup), {
      sort: options?.sort === undefined ? undefined : vocabularySort(collection, options.sort),
      start: page.skip,
      rows: page.limit,
    });
    return rows.map(row => decodeVocabulary<T>(collection, row, true)!);
  };
  const one = async <T extends { id: string }>(collection: Collection, lookup: object): Promise<T | null> =>
    decodeVocabulary<T>(collection, await documents.find(collection, vocabularyCriteria(collection, lookup)), true);
  const count = (collection: Collection, lookup: object) =>
    documents.count(collection, vocabularyCriteria(collection, lookup));
  const findEntry: VocabularyRepositories['getEntry'] = lookup =>
    vocabularyOperation(() => one<EntryRow>('vocabularyentry', entryLookup(lookup)));
  const create = async <T>(collection: Collection, values: Values): Promise<T> =>
    decodeVocabulary<T>(
      collection,
      await documents.create(collection, await encodeVocabulary(collection, values, false, findEntry, findBrand)),
      true
    )!;
  const revise = async <T>(collection: Collection, lookup: object, values: Values): Promise<T | null> => {
    const patch = await encodeVocabulary(collection, values, true, findEntry, findBrand);
    return decodeVocabulary<T>(
      collection,
      await documents.update(collection, vocabularyCriteria(collection, lookup), patch),
      true
    );
  };
  const remove = (collection: Collection, lookup: object, single = false) =>
    documents.delete(collection, vocabularyCriteria(collection, lookup), !single);
  return {
    getVocabulary: lookup => vocabularyOperation(() => one<VocabularyRow>('vocabulary', lookup)),
    listVocabularies: (filter, options) =>
      vocabularyOperation(() => list<VocabularyRow>('vocabulary', vocabularySelection(filter), options)),
    countVocabularies: filter => vocabularyOperation(() => count('vocabulary', vocabularySelection(filter))),
    createVocabulary: values => vocabularyOperation(() => create<VocabularyRow>('vocabulary', values)),
    reviseVocabulary: (id, values) => vocabularyOperation(() => revise<VocabularyRow>('vocabulary', { id }, values)),
    removeVocabulary: id => vocabularyOperation(() => remove('vocabulary', { id }, true)),
    getEntry: findEntry,
    listEntries: (filter, options) =>
      vocabularyOperation(() => list<EntryRow>('vocabularyentry', entrySelection(filter), options)),
    countEntries: filter => vocabularyOperation(() => count('vocabularyentry', entrySelection(filter))),
    createEntry: values => vocabularyOperation(() => create<EntryRow>('vocabularyentry', values)),
    reviseEntry: (id, values) => vocabularyOperation(() => revise<EntryRow>('vocabularyentry', { id }, values)),
    getSource: lookup => vocabularyOperation(() => one<SourceRow>('figsharevocabularysource', lookup)),
    listSources: (filter, options) =>
      vocabularyOperation(() => list<SourceRow>('figsharevocabularysource', sourceSelection(filter), options)),
    countSources: filter => vocabularyOperation(() => count('figsharevocabularysource', sourceSelection(filter))),
    createSource: values => vocabularyOperation(() => create<SourceRow>('figsharevocabularysource', values)),
    reviseSource: (id, values) =>
      vocabularyOperation(() => revise<SourceRow>('figsharevocabularysource', { id }, values)),
    removeSource: id => vocabularyOperation(() => remove('figsharevocabularysource', { id }, true)),
    getCategory: lookup => vocabularyOperation(() => one<CategoryRow>('figsharevocabularycategory', lookup)),
    listCategories: filter => vocabularyOperation(() => list<CategoryRow>('figsharevocabularycategory', filter)),
    countCategories: filter => vocabularyOperation(() => count('figsharevocabularycategory', filter)),
    createCategory: values => vocabularyOperation(() => create<CategoryRow>('figsharevocabularycategory', values)),
    reviseCategory: (id, values) =>
      vocabularyOperation(() => revise<CategoryRow>('figsharevocabularycategory', { id }, values)),
    getCrosswalk: lookup => vocabularyOperation(() => one<CrosswalkRow>('figsharevocabularycrosswalk', lookup)),
    listCrosswalks: (filter, options) =>
      vocabularyOperation(() => list<CrosswalkRow>('figsharevocabularycrosswalk', crosswalkSelection(filter), options)),
    countCrosswalks: filter =>
      vocabularyOperation(() => count('figsharevocabularycrosswalk', crosswalkSelection(filter))),
    createCrosswalk: values => vocabularyOperation(() => create<CrosswalkRow>('figsharevocabularycrosswalk', values)),
    reviseCrosswalk: (id, values) =>
      vocabularyOperation(() => revise<CrosswalkRow>('figsharevocabularycrosswalk', { id }, values)),
    removeCrosswalk: id => vocabularyOperation(() => remove('figsharevocabularycrosswalk', { id }, true)),
    getMapping: lookup => vocabularyOperation(() => one<MappingRow>('figsharevocabularycrosswalkmapping', lookup)),
    listMappings: filter => vocabularyOperation(() => list<MappingRow>('figsharevocabularycrosswalkmapping', filter)),
    countMappings: filter => vocabularyOperation(() => count('figsharevocabularycrosswalkmapping', filter)),
    createMapping: values =>
      vocabularyOperation(() => create<MappingRow>('figsharevocabularycrosswalkmapping', values)),
    reviseMapping: (id, values) =>
      vocabularyOperation(() => revise<MappingRow>('figsharevocabularycrosswalkmapping', { id }, values)),
    getRun: lookup => vocabularyOperation(() => one<SyncRunRow>('figsharevocabularysyncrun', lookup)),
    listRuns: (filter, options) =>
      vocabularyOperation(() => list<SyncRunRow>('figsharevocabularysyncrun', filter, options)),
    countRuns: filter => vocabularyOperation(() => count('figsharevocabularysyncrun', filter)),
    createRun: values => vocabularyOperation(() => create<SyncRunRow>('figsharevocabularysyncrun', values)),
    createEntries: values =>
      vocabularyOperation(async () => {
        // Waterline validates every batch row before a single ordered insertMany. Callback reads run together.
        const now = new Date().toISOString();
        const prepared = values.map(v => prepareVocabulary('vocabularyentry', v, false, now));
        const docs = await Promise.all(
          prepared.map(v => encodePreparedVocabulary('vocabularyentry', v, false, findEntry, findBrand))
        );
        if (!docs.length) return [];
        return (await documents.createEntries(docs)).map(doc =>
          decodeVocabulary<EntryRow>('vocabularyentry', doc, true)!
        );
      }),
    removeVocabularyEntries: vocabulary => vocabularyOperation(() => remove('vocabularyentry', { vocabulary })),
    removeSourceCategories: source => vocabularyOperation(() => remove('figsharevocabularycategory', { source })),
    removeMappings: filter => vocabularyOperation(() => remove('figsharevocabularycrosswalkmapping', filter)),
    changeRunState: (id, from, values) =>
      vocabularyOperation(() => revise<SyncRunRow>('figsharevocabularysyncrun', { id, state: from }, values)),
    expirePreviews: (branding, before) =>
      vocabularyOperation(async () => {
        const collection = 'figsharevocabularysyncrun';
        const patch = await encodeVocabulary(collection, { state: 'expired' }, true, findEntry, findBrand);
        await documents.expire(
          vocabularyCriteria(collection, {
            branding,
            state: ['fetching', 'previewed'],
            expiresAt: { '<': before },
          }),
          patch
        );
      }),
  };
}
