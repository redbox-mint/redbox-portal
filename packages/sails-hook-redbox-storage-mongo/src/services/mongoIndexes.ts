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

function mongoErrorCode(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'number'
    ? ` (MongoDB code ${error.code})`
    : '';
}

export class MongoIndexConflictError extends Error {}

type EnsureIndexesOptions = {
  buildOptions?: CreateIndexesOptions;
  strict?: boolean;
  requiredFields?: readonly string[];
};

type KeyCounts = { duplicatedValues: number; missingRecords: number };

async function countDuplicateAndMissingKeys(
  collection: Collection,
  index: IndexDescription,
  requiredFields: readonly string[]
): Promise<KeyCounts> {
  const fields = keyEntries(index.key).map(([field]) => field);
  const normalizedValue = (field: string) => ({ $ifNull: [`$${field}`, null] });
  const pipeline: Document[] = [
    {
      $group: {
        _id: fields.map(normalizedValue),
        count: { $sum: 1 },
        missingRecords: { $sum: { $cond: [{ $in: [null, requiredFields.map(normalizedValue)] }, 1, 0] } },
      },
    },
    {
      $group: {
        _id: null,
        duplicatedValues: { $sum: { $cond: [{ $gt: ['$count', 1] }, 1, 0] } },
        missingRecords: { $sum: '$missingRecords' },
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
  onUpgrade: (message: string) => void,
  requiredFields: readonly string[]
): Promise<void> {
  const name = indexName(required);
  const target = `index "${name}" on "${db.databaseName}.${collection.collectionName}"`;
  const fields = keyEntries(required.key).map(([field]) => field);
  const mustBePresent = fields.filter(field => requiredFields.includes(field));

  // For sparse indexes, let MongoDB check the keys that are actually indexed.
  if (!required.sparse) {
    let counts: KeyCounts;
    try {
      counts = await countDuplicateAndMissingKeys(collection, required, mustBePresent);
    } catch (error) {
      throw new Error(`Cannot check ${target} for duplicate or missing keys${mongoErrorCode(error)}.`);
    }
    const { duplicatedValues, missingRecords } = counts;
    if (duplicatedValues || missingRecords) {
      const remediation = `In that collection, group records by the indexed fields (${fields.join(', ')}) and look for counts greater than 1.`;
      const missingSummary = mustBePresent.length
        ? ` and ${missingRecords} record(s) with null or missing required fields`
        : '';
      const missingRemediation = mustBePresent.length
        ? ` Check for null or missing values in ${mustBePresent.join(', ')}.`
        : '';
      throw new Error(
        `Cannot make ${target} unique. Found ${duplicatedValues} duplicated value(s)${missingSummary}. ${remediation}${missingRemediation}`
      );
    }
  }

  const collMod = collection.collectionName;
  const commandOptions = { ...indexBuildOptions, readPreference: 'primary' as const };
  let prepared = false;
  let converted: Document;
  try {
    await db.command({ collMod, index: { name, prepareUnique: true } }, commandOptions);
    prepared = true;
    // The primary rejects new duplicate keys after prepareUnique. MongoDB also
    // checks sparse keys, multikey entries and conflicts that appeared during the pre-check.
    converted = await db.command({ collMod, index: { name, unique: true } }, commandOptions);
  } catch (error) {
    let rollbackFailure = '';
    if (prepared) {
      const reset = { collMod, index: { name, prepareUnique: false } };
      try {
        await db.command(reset, commandOptions);
      } catch {
        rollbackFailure = ` The index is left with prepareUnique enabled. To clear it, run db.runCommand(${JSON.stringify(reset)}) in "${db.databaseName}".`;
      }
    }
    // MongoDB can include record identifiers in its error response.
    if (error instanceof Error && hasMongoErrorCode(error, 359, 'CannotConvertIndexToUnique')) {
      const count = 'violations' in error && Array.isArray(error.violations) ? error.violations.length : undefined;
      const conflicts =
        count === undefined ? 'MongoDB found duplicate index keys.' : `MongoDB found ${count} duplicated value(s).`;
      throw new Error(
        `Cannot make ${target} unique. ${conflicts} To locate the conflicting records privately, set prepareUnique to true, then run collMod with index.unique and dryRun set to true.${rollbackFailure}`
      );
    }
    throw new Error(
      `Cannot make ${target} unique with collMod${mongoErrorCode(error)}. In-place conversion requires MongoDB 6.0 or later, featureCompatibilityVersion 6.0 or later, and collMod privileges. Upgrade the server or feature compatibility version if needed, and verify the storage user's privileges.${rollbackFailure}`
    );
  }
  if (converted.unique_new === true) onUpgrade(`Upgraded ${target} to unique.`);
}

export async function ensureIndexes(
  db: Db,
  collection: Collection,
  requiredIndexes: readonly IndexDescription[],
  onUpgrade: (message: string) => void,
  { buildOptions, strict = false, requiredFields = [] }: EnsureIndexesOptions = {}
): Promise<void> {
  if (requiredIndexes.length === 0) return;

  const namespace = `${db.databaseName}.${collection.collectionName}`;
  let existingIndexes: IndexDescriptionInfo[];
  try {
    existingIndexes = await collection.indexes({ readPreference: 'primary' });
  } catch (error) {
    if (!hasMongoErrorCode(error, 26, 'NamespaceNotFound')) throw error;
    existingIndexes = [];
  }

  const indexesToCreate: IndexDescription[] = [];
  for (const required of requiredIndexes) {
    const name = indexName(required);
    const sameName = existingIndexes.find(index => index.name === name);
    const sameKeys = (index: IndexDescriptionInfo) =>
      isDeepStrictEqual(keyEntries(index.key), keyEntries(required.key));
    if (strict) {
      // Older schema indexes can have a different name but must match the required definition.
      const matchingKeys = existingIndexes.filter(sameKeys);
      if (matchingKeys.some(index => optionsEqual(index, required) && !index.prepareUnique)) continue;
      const conflict = matchingKeys[0] ?? sameName;
      if (conflict) {
        const definition = { ...required, name, key: Object.fromEntries(keyEntries(required.key)) };
        throw new MongoIndexConflictError(
          `Conflicting index "${name}" on "${namespace}". Existing definition ${JSON.stringify(conflict)}. Required definition ${JSON.stringify(definition)}.`
        );
      }
    } else if (
      sameName &&
      required.unique &&
      sameKeys(sameName) &&
      optionsEqual(sameName, { ...required, unique: false })
    ) {
      await upgradeIndex(db, collection, required, onUpgrade, requiredFields);
      continue;
    }

    indexesToCreate.push(required);
  }

  if (indexesToCreate.length === 0) return;
  try {
    await collection.createIndexes(indexesToCreate, buildOptions);
  } catch (error) {
    if (hasMongoErrorCode(error, 85, 'IndexOptionsConflict') || hasMongoErrorCode(error, 86, 'IndexKeySpecsConflict')) {
      const names = indexesToCreate.map(indexName).join(', ');
      throw new MongoIndexConflictError(
        `Conflicting index on "${namespace}"${mongoErrorCode(error)}. Requested indexes: ${names}.`
      );
    }
    if (hasMongoErrorCode(error, 11000, 'DuplicateKey')) {
      const names = indexesToCreate
        .filter(index => index.unique)
        .map(indexName)
        .join(', ');
      throw new Error(
        `Cannot create unique indexes (${names}) on "${namespace}". MongoDB found duplicate keys. Group records by the indexed fields to locate the duplicates.`
      );
    }
    // Server errors from index builds can include document values. The
    // datastore may use a different copy of the MongoDB driver.
    if (error instanceof Error && ('errorResponse' in error || 'code' in error)) {
      throw new Error(`Cannot create indexes on "${namespace}"${mongoErrorCode(error)}.`);
    }
    throw error;
  }
}
