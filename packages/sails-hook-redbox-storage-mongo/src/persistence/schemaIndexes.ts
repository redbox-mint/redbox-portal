import type * as mongodb from 'mongodb';
import type { IndexDescriptionInfo, IndexDirection } from 'mongodb';
import { isDeepStrictEqual } from 'node:util';

export const RECORD_SCHEMA_ARTIFACT_INDEXES: mongodb.IndexDescription[] = [
  {
    key: { digest: 1 },
    // Retain the established physical unique index name on existing databases.
    name: 'digest_1',
    unique: true,
  },
];

export const RECORD_SCHEMA_AUTHORIZATION_CURSOR_INDEX_NAME = 'record_schema_reference_authorization_cursor_lookup';
export const RECORD_SCHEMA_AUTHORIZATION_CURSOR_INDEX_KEY = {
  digest: 1,
  kind: 1,
  brand: 1,
  portal: 1,
  schemaKind: 1,
  recordType: 1,
  operation: 1,
  referenceKey: 1,
} as const;

export const RECORD_SCHEMA_REFERENCE_INDEXES: mongodb.IndexDescription[] = [
  {
    key: { referenceKey: 1 },
    name: 'referenceKey_1',
    unique: true,
  },
  {
    key: { digest: 1, kind: 1 },
    name: 'record_schema_reference_digest_kind',
  },
  {
    key: { digest: 1, kind: 1, brand: 1, portal: 1, referenceKey: 1 },
    name: 'record_schema_reference_grant_lookup',
  },
  {
    key: { digest: 1, kind: 1, brand: 1, portal: 1, schemaKind: 1, recordType: 1, operation: 1, oid: 1 },
    name: 'record_schema_reference_authorization_lookup',
  },
  {
    key: RECORD_SCHEMA_AUTHORIZATION_CURSOR_INDEX_KEY,
    name: RECORD_SCHEMA_AUTHORIZATION_CURSOR_INDEX_NAME,
  },
  {
    key: { oid: 1, kind: 1 },
    name: 'record_schema_reference_oid_kind',
    sparse: true,
  },
  {
    key: { kind: 1, expiresAt: 1 },
    name: 'record_schema_reference_pin_expiry',
    partialFilterExpression: { kind: 'pin' },
  },
];

/**
 * Authorization lookups fail as unavailable instead of consuming an
 * unbounded database work budget. This is a time/availability boundary, not
 * a result cap: a query that cannot complete is never reported as a denial.
 */
export const RECORD_SCHEMA_AUTHORIZATION_LOOKUP_MAX_TIME_MS = 1_000;

type PersistentIndexBooleanOption = 'unique' | 'sparse' | 'hidden';
type PersistentIndexValueOption =
  | 'partialFilterExpression'
  | 'expireAfterSeconds'
  | 'storageEngine'
  | 'weights'
  | 'default_language'
  | 'language_override'
  | 'textIndexVersion'
  | '2dsphereIndexVersion'
  | 'bits'
  | 'min'
  | 'max'
  | 'bucketSize'
  | 'wildcardProjection'
  | 'collation';

const PERSISTENT_INDEX_BOOLEAN_OPTIONS: readonly PersistentIndexBooleanOption[] = ['unique', 'sparse', 'hidden'];
const PERSISTENT_INDEX_VALUE_OPTIONS: readonly PersistentIndexValueOption[] = [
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
  'collation',
];

function indexKeyEntries(
  key: mongodb.IndexDescription['key'] | IndexDescriptionInfo['key']
): readonly (readonly [string, IndexDirection])[] {
  if (key instanceof Map) return [...key.entries()];
  return Object.keys(key).map(name => [name, key[name]] as const);
}

export function indexKeysEqual(existing: IndexDescriptionInfo, required: mongodb.IndexDescription): boolean {
  return isDeepStrictEqual(indexKeyEntries(existing.key), indexKeyEntries(required.key));
}

export function indexOptionsEqual(existing: IndexDescriptionInfo, required: mongodb.IndexDescription): boolean {
  for (const option of PERSISTENT_INDEX_BOOLEAN_OPTIONS) {
    if (Boolean(existing[option]) !== Boolean(required[option])) return false;
  }
  return PERSISTENT_INDEX_VALUE_OPTIONS.every(option => {
    if (option === 'collation') {
      // MongoDB 9 reports the default simple collation explicitly; earlier versions omit it.
      return isDeepStrictEqual(existing.collation ?? { locale: 'simple' }, required.collation ?? { locale: 'simple' });
    }
    return isDeepStrictEqual(existing[option], required[option]);
  });
}
