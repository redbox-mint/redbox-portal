import { isDeepStrictEqual } from 'node:util';
import type { Collection, CreateIndexesOptions, Db, IndexDescription, IndexDescriptionInfo } from 'mongodb';

// Index builds and conversions can legitimately be silent for minutes.
export const indexBuildOptions = { socketTimeoutMS: 0, maxTimeMS: 0 };

const BOOLEAN_OPTIONS = ['unique', 'sparse', 'hidden'] as const;
const SIMPLE_COLLATION = { locale: 'simple' };
const LEGACY_OID_NAME = 'redboxOid_1';
const LEGACY_OID_KEY = { redboxOid: 1 };
// Bound the wait for replica acknowledgement. Index build time is not limited by this.
const MAJORITY_TIMEOUT_MS = 60_000;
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
  return (
    BOOLEAN_OPTIONS.every(option => Boolean(existing[option]) === Boolean(required[option])) &&
    VALUE_OPTIONS.every(option => isDeepStrictEqual(existing[option], required[option])) &&
    (required.version === undefined || required.version === existing.v) &&
    isDeepStrictEqual(existing.collation ?? SIMPLE_COLLATION, required.collation ?? SIMPLE_COLLATION)
  );
}

function hasMongoErrorCode(error: unknown, code: number, codeName: string): boolean {
  return (
    error instanceof Error &&
    (('code' in error && error.code === code) || ('codeName' in error && error.codeName === codeName))
  );
}

// Name the differing properties only. Index options such as partial filters can contain literal data values.
function indexDifferences(existing: IndexDescriptionInfo, required: IndexDescription, name: string): string[] {
  const differences: string[] = [];
  if (existing.name !== name) differences.push('name');
  if (!isDeepStrictEqual(keyEntries(existing.key), keyEntries(required.key))) differences.push('key');
  for (const option of BOOLEAN_OPTIONS) {
    if (Boolean(existing[option]) !== Boolean(required[option])) differences.push(option);
  }
  for (const option of VALUE_OPTIONS) {
    if (!isDeepStrictEqual(existing[option], required[option])) differences.push(option);
  }
  if (required.version !== undefined && required.version !== existing.v) differences.push('version');
  if (!isDeepStrictEqual(existing.collation ?? SIMPLE_COLLATION, required.collation ?? SIMPLE_COLLATION)) {
    differences.push('collation');
  }
  if (existing.prepareUnique) differences.push('prepareUnique');
  return differences;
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
  convertLegacyRecordOid?: boolean;
};

function hasLegacyOidKey(key: IndexDescription['key']): boolean {
  return isDeepStrictEqual(keyEntries(key), Object.entries(LEGACY_OID_KEY));
}

function isLegacyRecordOid(index: IndexDescriptionInfo): boolean {
  return index.name === LEGACY_OID_NAME && hasLegacyOidKey(index.key) && optionsEqual(index, { key: LEGACY_OID_KEY });
}

function isSimpleCollation(collation: unknown): boolean {
  return collation === undefined || isDeepStrictEqual(collation, SIMPLE_COLLATION);
}

function requiresUniqueRecordOid(required: IndexDescription): boolean {
  // MongoDB 4.2+ ignores background, so it does not change the stored definition.
  const {
    name = LEGACY_OID_NAME,
    key,
    unique,
    collation,
    sparse,
    hidden,
    background: _background,
    ...options
  } = required;
  return (
    name === LEGACY_OID_NAME &&
    hasLegacyOidKey(key) &&
    unique === true &&
    !sparse &&
    !hidden &&
    isSimpleCollation(collation) &&
    Object.values(options).every(value => value === undefined)
  );
}

// An index without a collation inherits the collection default, which the legacy index may not share.
async function usesSimpleCollation(db: Db, collection: Collection, required: IndexDescription): Promise<boolean> {
  if (required.collation !== undefined) return true;
  const [info] = await db
    .listCollections({ name: collection.collectionName }, { nameOnly: false, readPreference: 'primary' })
    .toArray();
  return isSimpleCollation((info as { options?: { collation?: unknown } } | undefined)?.options?.collation);
}

async function convertLegacyRecordOidIndex(db: Db, collection: Collection): Promise<boolean> {
  const collMod = collection.collectionName;
  const target = `index "${LEGACY_OID_NAME}" on "${db.databaseName}.${collMod}"`;
  const primary = { readPreference: 'primary' as const };
  const counts = await collection
    .aggregate<{ duplicatedValues: number; invalidRecords: number }>(
      [
        {
          $group: {
            _id: { $cond: [{ $eq: [{ $type: '$redboxOid' }, 'string'] }, '$redboxOid', null] },
            count: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: null,
            duplicatedValues: { $sum: { $cond: [{ $and: [{ $ne: ['$_id', null] }, { $gt: ['$count', 1] }] }, 1, 0] } },
            invalidRecords: { $sum: { $cond: [{ $eq: ['$_id', null] }, '$count', 0] } },
          },
        },
      ],
      { ...indexBuildOptions, ...primary, allowDiskUse: true, collation: SIMPLE_COLLATION }
    )
    .next()
    .catch(error => {
      throw new Error(`Cannot check ${target} for duplicate or invalid redboxOid values${mongoErrorCode(error)}.`);
    });

  if (counts && (counts.duplicatedValues || counts.invalidRecords)) {
    throw new Error(
      `Cannot make ${target} unique. Found ${counts.duplicatedValues} duplicated value(s) and ${counts.invalidRecords} record(s) with missing, null or non-string redboxOid. See the storage-mongo README for diagnostic queries.`
    );
  }

  const name = LEGACY_OID_NAME;
  const reset = { prepareUnique: false };
  const modify = async (index: { prepareUnique: boolean } | { unique: true }) => {
    const result = await db.command(
      { collMod, index: { name, ...index }, writeConcern: { w: 'majority', wtimeout: MAJORITY_TIMEOUT_MS } },
      { ...indexBuildOptions, ...primary }
    );
    if (result.ok !== 1 || result.writeConcernError) {
      // Keep only the numeric code. The server message is not needed for diagnosis.
      const code = result.writeConcernError?.code;
      throw Object.assign(new Error('MongoDB did not acknowledge collMod.'), typeof code === 'number' ? { code } : {});
    }
    return result;
  };
  const readState = async () => {
    const indexes = await collection.indexes(primary).catch(() => []);
    const current = indexes.find(index => index.name === name);
    if (current?.unique) return 'unique';
    if (!current || !isLegacyRecordOid(current)) return 'unverifiable';
    return current.prepareUnique ? 'prepared' : 'not prepared';
  };

  try {
    // Leave prepareUnique set on failure. Another initializer may be converting the same index.
    await modify({ prepareUnique: true });
    return (await modify({ unique: true })).unique_new === true;
  } catch (error) {
    const state = await readState();
    const cannotConvert = error instanceof Error && 'code' in error && error.code === 359;
    // Another initializer may have converted it. The caller confirms it with majority acknowledgement.
    if (state === 'unique') return false;

    // The server's violations include record identifiers. Report only their count.
    const conflicts = cannotConvert
      ? 'violations' in error && Array.isArray(error.violations)
        ? ` MongoDB reported ${error.violations.length} duplicated value(s).`
        : ' MongoDB reported duplicate keys.'
      : '';
    const inspectCommand = JSON.stringify({ listIndexes: collMod });
    const resetCommand = JSON.stringify({ collMod, index: { name, ...reset } });
    throw new Error(
      `Cannot make ${target} unique with collMod${mongoErrorCode(error)}.${conflicts} The observed index state on the primary is ${state}. After other initializers have stopped, inspect the index with db.runCommand(${inspectCommand}) in "${db.databaseName}". To abandon conversion, clear prepareUnique only if the index is still prepared and non-unique using db.runCommand(${resetCommand}).`
    );
  }
}

async function createIndexes(
  collection: Collection,
  namespace: string,
  indexes: readonly IndexDescription[],
  options: CreateIndexesOptions | undefined
): Promise<void> {
  try {
    await collection.createIndexes([...indexes], options);
  } catch (error) {
    if (hasMongoErrorCode(error, 85, 'IndexOptionsConflict') || hasMongoErrorCode(error, 86, 'IndexKeySpecsConflict')) {
      const names = indexes.map(indexName).join(', ');
      throw new MongoIndexConflictError(
        `Conflicting index on "${namespace}"${mongoErrorCode(error)}. Requested indexes: ${names}. Inspect the existing indexes with db.runCommand({ listIndexes: "${collection.collectionName}" }).`
      );
    }
    if (hasMongoErrorCode(error, 11000, 'DuplicateKey')) {
      const names = indexes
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

export async function ensureIndexes(
  db: Db,
  collection: Collection,
  requiredIndexes: readonly IndexDescription[],
  onUpgrade: (message: string) => void,
  { buildOptions, strict = false, convertLegacyRecordOid = false }: EnsureIndexesOptions = {}
): Promise<void> {
  if (requiredIndexes.length === 0) return;

  const namespace = `${db.databaseName}.${collection.collectionName}`;
  const legacyOidTarget = strict || !convertLegacyRecordOid ? undefined : requiredIndexes.find(requiresUniqueRecordOid);
  const checkLegacyOid = legacyOidTarget !== undefined;
  if (
    legacyOidTarget &&
    requiredIndexes.some(index => index !== legacyOidTarget && indexName(index) === LEGACY_OID_NAME)
  ) {
    throw new MongoIndexConflictError(`Index "${LEGACY_OID_NAME}" on "${namespace}" is configured more than once.`);
  }
  let existingIndexes: IndexDescriptionInfo[] = [];
  if (strict || checkLegacyOid) {
    try {
      existingIndexes = await collection.indexes({ readPreference: 'primary' });
    } catch (error) {
      if (!hasMongoErrorCode(error, 26, 'NamespaceNotFound')) throw error;
    }
  }

  const convertOid =
    legacyOidTarget !== undefined &&
    existingIndexes.some(isLegacyRecordOid) &&
    (await usesSimpleCollation(db, collection, legacyOidTarget));

  const indexesToCreate = strict
    ? requiredIndexes.filter(required => {
        const matchingKeys = existingIndexes.filter(index =>
          isDeepStrictEqual(keyEntries(index.key), keyEntries(required.key))
        );
        // Older schema indexes can have a different name but must match the required definition.
        if (matchingKeys.some(index => optionsEqual(index, required) && !index.prepareUnique)) return false;
        const name = indexName(required);
        const conflict = matchingKeys[0] ?? existingIndexes.find(index => index.name === name);
        if (conflict) {
          const differences = indexDifferences(conflict, required, name).join(', ') || 'definition';
          throw new MongoIndexConflictError(
            `Conflicting index "${name}" on "${namespace}". Existing index "${conflict.name}" differs in: ${differences}. Inspect it with db.runCommand({ listIndexes: "${collection.collectionName}" }).`
          );
        }
        return true;
      })
    : requiredIndexes;

  if (!convertOid || !legacyOidTarget) {
    if (indexesToCreate.length > 0) await createIndexes(collection, namespace, indexesToCreate, buildOptions);
    return;
  }

  // Build the other indexes first so an unrelated conflict stops startup before the v4 index changes.
  const otherIndexes = indexesToCreate.filter(index => index !== legacyOidTarget);
  if (otherIndexes.length > 0) await createIndexes(collection, namespace, otherIndexes, buildOptions);
  const upgraded = await convertLegacyRecordOidIndex(db, collection);
  // A majority-acknowledged no-op waits until the conversion is majority committed, whoever finished it.
  const majorityCollection = db.collection(collection.collectionName, {
    writeConcern: { w: 'majority', wtimeoutMS: MAJORITY_TIMEOUT_MS },
  });
  await createIndexes(majorityCollection, namespace, [legacyOidTarget], buildOptions);
  if (upgraded) onUpgrade(`Upgraded index "${LEGACY_OID_NAME}" on "${namespace}" to unique.`);
}
