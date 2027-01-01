import type { PersistenceOwner } from '../owner.js';
import { requirePersistenceIndex } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { persistenceIndexPreflight } from '../indexPreflight.js';
import { vocabularyIndexes } from './indexDescriptors.js';
export { vocabularyIndexes } from './indexDescriptors.js';
import { vocabularyFields } from './fields.js';

const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(vocabularyFields) },
  indexes: vocabularyIndexes,
  alternative: index => ({
    ...index,
    unique: true,
    sparse: index.collection === 'vocabulary' && ['rvaSourceKey_1', 'figshareSourceKey_1'].includes(index.name),
  }),
});
async function inspect(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const url = postgresqlRepositoryUrl(app, 'vocabulary');
  if (!url) return preflight[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const reports = await inspectPostgresqlModelIndexes(
    app,
    url,
    Object.keys(vocabularyFields).map(collection => ({ collection }))
  );
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}
export const inspectVocabularyPersistence = (app: PersistenceOwner) => inspect(app, 'inspect');
export const ensureVocabularyPersistenceIndexes = (app: PersistenceOwner) => inspect(app, 'ensure');
