import { isDeepStrictEqual } from 'node:util';
import type {
  CollationOptions,
  Collection,
  CreateIndexesOptions,
  Db,
  Document,
  IndexDescription,
  IndexDescriptionInfo,
} from 'mongodb';

// Index builds and conversions can legitimately be silent for minutes.
export const indexBuildOptions = { socketTimeoutMS: 0, maxTimeMS: 0 };

const BOOLEAN_OPTIONS = ['unique', 'sparse', 'hidden'] as const;
const SIMPLE_COLLATION = { locale: 'simple' };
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

function optionsEqual(
  existing: IndexDescriptionInfo,
  required: IndexDescription,
  collationsEqual: (existing: CollationOptions, required: CollationOptions) => boolean = isDeepStrictEqual
): boolean {
  // MongoDB 9 reports the default simple collation explicitly.
  return (
    BOOLEAN_OPTIONS.every(option => Boolean(existing[option]) === Boolean(required[option])) &&
    VALUE_OPTIONS.every(option => isDeepStrictEqual(existing[option], required[option])) &&
    (required.version === undefined || required.version === existing.v) &&
    collationsEqual(existing.collation ?? SIMPLE_COLLATION, required.collation ?? SIMPLE_COLLATION)
  );
}

function collationsMatchForConversion(existing: CollationOptions, required: CollationOptions): boolean {
  // MongoDB returns resolved defaults and an ICU version for non-simple collations.
  if (required.locale === 'simple') return existing.locale === 'simple';
  return Object.entries(required).every(
    ([option, value]) => option === 'version' || isDeepStrictEqual(existing[option as keyof CollationOptions], value)
  );
}

function hasMongoErrorCode(error: unknown, code: number, codeName: string): boolean {
  return (
    error instanceof Error &&
    (('code' in error && error.code === code) || ('codeName' in error && error.codeName === codeName))
  );
}

export function mongoErrorCode(error: unknown): string {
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

async function countDuplicateKeys(collection: Collection, index: IndexDescription, field: string): Promise<number> {
  const pipeline: Document[] = [
    { $group: { _id: { $ifNull: [`$${field}`, null] }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $count: 'duplicatedValues' },
  ];
  if (index.partialFilterExpression) pipeline.unshift({ $match: index.partialFilterExpression });
  const counts = await collection
    .aggregate<{ duplicatedValues: number }>(pipeline, {
      ...indexBuildOptions,
      allowDiskUse: true,
      collation: index.collation ?? SIMPLE_COLLATION,
      readPreference: 'primary',
    })
    .next();
  return counts?.duplicatedValues ?? 0;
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
    let duplicatedValues = 0;
    let missingRecords = 0;
    try {
      // Grouping compound keys can lose the correspondence between array elements.
      if (fields.length === 1) duplicatedValues = await countDuplicateKeys(collection, required, fields[0]);
      if (mustBePresent.length) {
        const missing = { $or: mustBePresent.map(field => ({ [field]: null })) };
        const filter = required.partialFilterExpression
          ? { $and: [required.partialFilterExpression, missing] }
          : missing;
        missingRecords = await collection.countDocuments(filter, {
          ...indexBuildOptions,
          collation: required.collation ?? SIMPLE_COLLATION,
          readPreference: 'primary',
        });
      }
    } catch (error) {
      throw new Error(`Cannot check ${target} for duplicate or missing keys${mongoErrorCode(error)}.`);
    }
    if (duplicatedValues || missingRecords) {
      if (fields.length !== 1) {
        throw new Error(
          `Cannot make ${target} unique. Found ${missingRecords} record(s) with null or missing required fields. Check for null or missing values in ${mustBePresent.join(', ')}.`
        );
      }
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
  const upgradeMessage = `Upgraded ${target} to unique.`;
  let converted: Document;
  try {
    await db.command({ collMod, index: { name, prepareUnique: true } }, commandOptions);
    // The primary rejects new duplicate keys after prepareUnique. MongoDB also
    // checks sparse keys, multikey entries and conflicts that appeared during the pre-check.
    converted = await db.command({ collMod, index: { name, unique: true } }, commandOptions);
  } catch (error) {
    const reset = { collMod, index: { name, prepareUnique: false } };
    const inspect = { listIndexes: collMod };
    const recoveryCommands = `In "${db.databaseName}", inspect the index with db.runCommand(${JSON.stringify(inspect)}) and, if it is still prepared and non-unique, clear prepareUnique with db.runCommand(${JSON.stringify(reset)}).`;
    let current: IndexDescriptionInfo | undefined;
    try {
      current = (await collection.indexes({ readPreference: 'primary' })).find(index => index.name === name);
    } catch (readError) {
      throw new Error(
        `Cannot make ${target} unique with collMod${mongoErrorCode(error)}. The index state could not be verified on the primary${mongoErrorCode(readError)} and prepareUnique may be active. ${recoveryCommands}`
      );
    }
    if (current?.unique) {
      onUpgrade(upgradeMessage);
      return;
    }
    let rollbackFailure = '';
    if (current?.prepareUnique) {
      try {
        await db.command(reset, commandOptions);
      } catch {
        rollbackFailure = ` The reset could not be confirmed and prepareUnique may be active. ${recoveryCommands}`;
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
  if (converted.unique_new === true) onUpgrade(upgradeMessage);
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
      optionsEqual(sameName, { ...required, unique: false }, collationsMatchForConversion)
    ) {
      await upgradeIndex(db, collection, required, onUpgrade, requiredFields);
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
