import { persistenceIndexPreflight } from '../indexPreflight.js';
import { requirePersistenceIndex } from '../indexes.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { generationFields } from './fields.js';
import { generationIndexes } from './indexes.js';

const collections = Object.keys(generationFields);
const mongo = persistenceIndexPreflight({ collections: { mongodb: collections }, indexes: generationIndexes });

async function inspect(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const url = postgresqlRepositoryUrl(app, 'generation');
  if (!url) return mongo[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const reports = await inspectPostgresqlModelIndexes(
    app,
    url,
    collections.map(collection => ({ collection })),
    generationIndexes.filter(index => index.unique)
  );
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}

export const inspectGenerationPersistence = (app: PersistenceOwner) => inspect(app, 'inspect');
export const ensureGenerationPersistenceIndexes = (app: PersistenceOwner) => inspect(app, 'ensure');
