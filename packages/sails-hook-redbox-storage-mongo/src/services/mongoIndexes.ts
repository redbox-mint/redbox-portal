import { isDeepStrictEqual } from 'node:util';
import type { Collection, CreateIndexesOptions, Db, Document, IndexDescription, IndexDescriptionInfo } from 'mongodb';

// Index builds and conversions can legitimately be silent for minutes.
export const indexBuildOptions = { socketTimeoutMS: 0, maxTimeMS: 0 };

const BOOLEAN_OPTIONS = ['unique', 'sparse', 'hidden'] as const;
const VALUE_OPTIONS = [
  'partialFilterExpression',
  'expireAfterSeconds',
  'storageEngine',
  'weights',
  'default_language',
  'language_override',
  'textIndexVersion',
  '2dsphereIndexVersion',
  'bits',
  'min',
  'max',
  'bucketSize',
  'wildcardProjection',
] as const;

function keyEntries(key: IndexDescription['key']) {
  return key instanceof Map ? [...key] : Object.entries(key);
}

function indexName(index: IndexDescription): string {
  return index.name ?? keyEntries(index.key).flat().join('_');
}

function optionsEqual(existing: IndexDescriptionInfo, required: IndexDescription): boolean {
  // MongoDB 9 reports the default simple collation explicitly.
  const simpleCollation = { locale: 'simple' };
  return (
    BOOLEAN_OPTIONS.every(option => Boolean(existing[option]) === Boolean(required[option])) &&
    VALUE_OPTIONS.every(option => isDeepStrictEqual(existing[option], required[option])) &&
    (required.version === undefined || required.version === existing.v) &&
    isDeepStrictEqual(existing.collation ?? simpleCollation, required.collation ?? simpleCollation)
  );
}

function hasMongoErrorCode(error: unknown, code: number, codeName: string): boolean {
  return (
    error instanceof Error &&
    (('code' in error && error.code === code) || ('codeName' in error && error.codeName === codeName))
  );
}

export class MongoIndexConflictError extends Error {}

type KeyCounts = { duplicatedValues: number; missingRecords: number };

async function countDuplicateAndMissingKeys(collection: Collection, index: IndexDescription): Promise<KeyCounts> {
  const fields = keyEntries(index.key).map(([field]) => `$${field}`);
  const pipeline: Document[] = [
    {
      $group: {
        _id: fields.map(field => ({ $ifNull: [field, null] })),
        count: { $sum: 1 },
      },
    },
    {
      $group: {
        _id: null,
        duplicatedValues: { $sum: { $cond: [{ $gt: ['$count', 1] }, 1, 0] } },
        missingRecords: { $sum: { $cond: [{ $in: [null, '$_id'] }, '$count', 0] } },
      },
    },
    { $project: { _id: 0, duplicatedValues: 1, missingRecords: 1 } },
  ];
  if (index.partialFilterExpression) pipeline.unshift({ $match: index.partialFilterExpression });
  return (
    (await collection
      .aggregate<KeyCounts>(pipeline, {
        ...indexBuildOptions,
        allowDiskUse: true,
        collation: index.collation ?? { locale: 'simple' },
        readPreference: 'primary',
      })
      .next()) ?? { duplicatedValues: 0, missingRecords: 0 }
  );
}

async function upgradeIndex(
  db: Db,
  collection: Collection,
  required: IndexDescription,
  onUpgrade: (message: string) => void
): Promise<void> {
  const name = indexName(required);
  const target = `index "${name}" on "${db.databaseName}.${collection.collectionName}"`;
  const fields = keyEntries(required.key)
    .map(([field]) => field)
    .join(', ');
  const remediation = `In that collection, group records by the indexed fields (${fields}) and look for counts greater than 1 or null/missing fields.`;
  const { duplicatedValues, missingRecords } = await countDuplicateAndMissingKeys(collection, required);
  if (duplicatedValues || missingRecords) {
    throw new Error(
      `Cannot make ${target} unique. Found ${duplicatedValues} duplicated value(s) and ${missingRecords} record(s) with null or missing indexed fields. ${remediation}`
    );
  }

  const commandOptions = { ...indexBuildOptions, readPreference: 'primary' as const };
  let converted: Document;
  try {
    await db.command({ collMod: collection.collectionName, index: { name, prepareUnique: true } }, commandOptions);
    // The primary rejects new duplicate keys after prepareUnique. MongoDB also
    // checks for conflicts that appeared after the aggregation or in multikey entries.
    converted = await db.command({ collMod: collection.collectionName, index: { name, unique: true } }, commandOptions);
  } catch (error) {
    // MongoDB can include record identifiers in its error response.
    if (error instanceof Error && hasMongoErrorCode(error, 359, 'CannotConvertIndexToUnique')) {
      const count = 'violations' in error && Array.isArray(error.violations) ? error.violations.length : undefined;
      const conflicts =
        count === undefined ? 'MongoDB found duplicate index keys.' : `MongoDB found ${count} duplicated value(s).`;
      throw new Error(
        `Cannot make ${target} unique. ${conflicts} Run collMod with index.unique and dryRun set to true to locate the conflicting records. ${remediation}`
      );
    }
    const code =
      error instanceof Error && 'code' in error && typeof error.code === 'number'
        ? ` (MongoDB code ${error.code})`
        : '';
    throw new Error(
      `Cannot make ${target} unique with collMod${code}. In-place conversion requires MongoDB 6.0 or later, featureCompatibilityVersion 6.0 or later, and collMod privileges. Upgrade the server or feature compatibility version if needed, and verify the storage user's privileges.`
    );
  }
  if (converted.unique_new === true) onUpgrade(`Upgraded ${target} to unique.`);
}

export async function ensureIndexes(
  db: Db,
  collection: Collection,
  requiredIndexes: readonly IndexDescription[],
  onUpgrade: (message: string) => void,
  buildOptions?: CreateIndexesOptions
): Promise<void> {
  if (requiredIndexes.length === 0) return;

  let existingIndexes: IndexDescriptionInfo[];
  try {
    existingIndexes = await collection.indexes({ readPreference: 'primary' });
  } catch (error) {
    if (!hasMongoErrorCode(error, 26, 'NamespaceNotFound')) throw error;
    existingIndexes = [];
  }

  const missingIndexes: IndexDescription[] = [];
  for (const required of requiredIndexes) {
    const name = indexName(required);
    const sameName = existingIndexes.find(index => index.name === name);
    const sameKeys = (index: IndexDescriptionInfo) =>
      isDeepStrictEqual(keyEntries(index.key), keyEntries(required.key));
    const equivalent = (index: IndexDescriptionInfo) =>
      sameKeys(index) && optionsEqual(index, required) && !index.prepareUnique;
    if (sameName ? equivalent(sameName) : existingIndexes.some(equivalent)) continue;

    if (sameName && required.unique && sameKeys(sameName) && optionsEqual(sameName, { ...required, unique: false })) {
      await upgradeIndex(db, collection, required, onUpgrade);
      continue;
    }

    // Older schema indexes can have a different name but must still match their required definition.
    const conflict = sameName ?? existingIndexes.find(sameKeys);
    if (conflict) {
      const definition = { ...required, name, key: Object.fromEntries(keyEntries(required.key)) };
      throw new MongoIndexConflictError(
        `Conflicting index "${name}" on "${db.databaseName}.${collection.collectionName}". Existing definition ${JSON.stringify(conflict)}. Required definition ${JSON.stringify(definition)}.`
      );
    }
    missingIndexes.push(required);
  }

  if (missingIndexes.length === 0) return;

  const namespace = `${db.databaseName}.${collection.collectionName}`;
  try {
    await collection.createIndexes(missingIndexes, buildOptions);
  } catch (error) {
    if (
      error instanceof Error &&
      (hasMongoErrorCode(error, 85, 'IndexOptionsConflict') || hasMongoErrorCode(error, 86, 'IndexKeySpecsConflict'))
    ) {
      throw new MongoIndexConflictError(`Conflicting index on "${namespace}". ${error.message}`);
    }
    if (hasMongoErrorCode(error, 11000, 'DuplicateKey')) {
      const names = missingIndexes
        .filter(index => index.unique)
        .map(indexName)
        .join(', ');
      throw new Error(
        `Cannot create unique indexes (${names}) on "${namespace}". MongoDB found duplicate keys. Group records by the indexed fields to locate the duplicates.`
      );
    }
    throw error;
  }
}
