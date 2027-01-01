import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import type { VocabularyCollection } from './PrismaVocabularyRepositories.js';
import { vocabularyFields } from './fields.js';

type Values = Record<string, unknown>;

export function postgresqlVocabularyDocuments(prisma: PostgresqlPrismaClient) {
  const { documents, count } = postgresqlDocuments<VocabularyCollection>(
    prisma,
    {
      vocabulary: { ...vocabularyFields.vocabulary, _extensions: { type: 'json' } },
      vocabularyentry: { ...vocabularyFields.vocabularyentry, _extensions: { type: 'json' } },
      figsharevocabularysource: { ...vocabularyFields.figsharevocabularysource, _extensions: { type: 'json' } },
      figsharevocabularycategory: { ...vocabularyFields.figsharevocabularycategory, _extensions: { type: 'json' } },
      figsharevocabularycrosswalk: { ...vocabularyFields.figsharevocabularycrosswalk, _extensions: { type: 'json' } },
      figsharevocabularycrosswalkmapping: {
        ...vocabularyFields.figsharevocabularycrosswalkmapping,
        _extensions: { type: 'json' },
      },
      figsharevocabularysyncrun: { ...vocabularyFields.figsharevocabularysyncrun, _extensions: { type: 'json' } },
    },
    {
      vocabulary: row => prisma.orm.redbox.Vocabulary.create(row),
      vocabularyentry: row => prisma.orm.redbox.VocabularyEntry.create(row),
      figsharevocabularysource: row => prisma.orm.redbox.FigshareVocabularySource.create(row),
      figsharevocabularycategory: row => prisma.orm.redbox.FigshareVocabularyCategory.create(row),
      figsharevocabularycrosswalk: row => prisma.orm.redbox.FigshareVocabularyCrosswalk.create(row),
      figsharevocabularycrosswalkmapping: row => prisma.orm.redbox.FigshareVocabularyCrosswalkMapping.create(row),
      figsharevocabularysyncrun: row => prisma.orm.redbox.FigshareVocabularySyncRun.create(row),
    },
    {},
    'A vocabulary row with this ID already exists.',
    ['_extensions']
  );
  const encode = (table: VocabularyCollection, values: Values): Values => {
    const known = vocabularyFields[table];
    const fields: Values = {};
    const extensions: Values = {};
    for (const [key, value] of Object.entries(values)) {
      const destination =
        Object.hasOwn(known, key) || ['_id', 'createdAt', 'updatedAt'].includes(key) ? fields : extensions;
      destination[key] = value;
    }
    return Object.keys(extensions).length ? { ...fields, _extensions: extensions } : fields;
  };
  const decode = ({ _extensions, ...row }: Values): Values => ({ ...(_extensions as Values | null), ...row });
  const listPage = async (table: VocabularyCollection, where: Values, page?: PostgresqlDocumentPage) =>
    (await documents.list(table, where, page)).map(decode);
  const create = async (table: VocabularyCollection, values: Values) =>
    decode(await documents.create(table, encode(table, values)));
  return {
    count,
    listPage,
    documents: {
      list: listPage,
      async find(table: VocabularyCollection, where: Values) {
        const row = await documents.find(table, where);
        return row ? decode(row) : null;
      },
      create,
      async createEntries(values: Values[]) {
        const result = [];
        for (const row of values) result.push(await create('vocabularyentry', row));
        return result;
      },
      async update(table: VocabularyCollection, where: Values, values: Values) {
        const row = await documents.update(table, where, encode(table, values));
        return row ? decode(row) : null;
      },
      async delete(table: VocabularyCollection, where: Values, many: boolean) {
        await documents.delete(table, where, many);
      },
      async expire(where: Values, values: Values) {
        const table = 'figsharevocabularysyncrun';
        await documents.updateAll(table, where, encode(table, values));
      },
      count,
    },
  };
}
