import type { JsonValue } from '../types';
import type { FieldOperation } from '@prisma/orm-mongo/orm';
import { MongoParamRef } from '@prisma/orm-mongo/value';
import { PersistenceError } from '../errors';
import type { StoragePrismaClient } from './client';
import { prismaModelFilter } from './modelFilter';
/** Public model field-operation callback values. Scalar/Json codecs run in the model API. */
export function prismaRecordFieldOperations(
  update: Record<string, unknown> | Record<string, unknown>[]
): FieldOperation[] {
  if (Array.isArray(update))
    throw new PersistenceError(
      'storage-contract',
      'Use conditional intent transformations instead of native pipelines.'
    );
  return Object.entries(update).flatMap(([operator, fields]) => {
    if (operator !== '$set' && operator !== '$inc' && operator !== '$unset')
      throw new PersistenceError('storage-contract', 'Unsupported record field operation.');
    if (!fields || typeof fields !== 'object')
      throw new PersistenceError('storage-contract', 'Record field operations require a field map.');
    return Object.entries(fields).map(([field, value]) => ({
      operator,
      field,
      value: new MongoParamRef(prismaRecordValues({ [field]: value })[field]),
    }));
  });
}

/** Native record writes used BSON's default undefined-as-null serialization.
 * Keep that behavior for supplied fields only; never round-trip a model read.
 */
export function prismaRecordValues(values: Record<string, unknown>): Record<string, unknown> {
  const normalize = (value: unknown): unknown => {
    if (value === undefined) return null;
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
    return value;
  };
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      const normalized = normalize(value);
      return [
        key,
        ['metadata', 'deletedRecordMetadata'].includes(key.split('.')[0])
          ? readMetadata(normalized, false)
          : normalized,
      ];
    })
  );
}

// Legacy grid dates may be native BSON Dates. Convert only those leaves on
// reads. Keep other non-JSON BSON out of public records and never rewrite storage.
export function decodeRecordMetadata<T extends Record<string, unknown> | null>(row: T): T {
  if (!row) return row;
  if (Object.hasOwn(row, 'metadata')) return { ...row, metadata: readMetadata(row.metadata, true) };
  if (!Object.hasOwn(row, 'deletedRecordMetadata')) return row;
  const snapshot = row.deletedRecordMetadata;
  if (snapshot === null) return row;
  if (!snapshot || typeof snapshot !== 'object' || Object.getPrototypeOf(snapshot) !== Object.prototype)
    throw new PersistenceError('storage-codec', 'Invalid stored tombstone snapshot.');
  // Validate every sibling as strict JSON, including the authorization object.
  // Iterating supplied keys preserves absence as distinct from explicit null.
  const deletedRecordMetadata = Object.fromEntries(
    Object.entries(snapshot).map(([key, value]) => [key, readMetadata(value, key === 'metadata')])
  );
  return { ...row, deletedRecordMetadata };
}

function readMetadata(value: unknown, allowDate: boolean): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (allowDate && value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (Array.isArray(value)) return value.map(item => readMetadata(item, allowDate));
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, readMetadata(child, allowDate)]));
  throw new PersistenceError('storage-codec', 'Unsupported stored record metadata value.');
}

/** Lifecycle snapshots and notification initialization must distinguish absence
 * from explicit null. RC19's model decoder coalesces both. Public typed plan
 * result shapes can retain undefined for absent leaves while still running each
 * declared field codec. Strip only those undefined keys before a caller can
 * persist a snapshot. S-PG-07; no raw command or untyped BSON result.
 */
export async function prismaRecordSnapshot(
  client: StoragePrismaClient,
  where: Record<string, unknown>,
  remove = false
): Promise<Record<string, unknown> | null> {
  const query = client.query.from('record').match(prismaModelFilter(where, ['_id']));
  const read = query.limit(1).build();
  const plan = remove ? query.findOneAndDelete() : read;
  // The typed delete terminal defaults to an unknown result shape. Reuse the
  // same model's read shape so the atomic before-image runs all field codecs.
  const shape = read.resultShape;
  if (shape?.kind !== 'document')
    throw new PersistenceError('storage-codec', 'Record snapshot requires a declared result shape.');
  const fields = Object.fromEntries(
    Object.entries(shape.fields).map(([key, field]) => [
      key,
      field.kind === 'leaf' ? { ...field, nullable: false } : field,
    ])
  );
  const rows = await (
    await client.runtime()
  )
    .query({
      ...plan,
      resultShape: { kind: 'document', fields },
    })
    .toArray();
  const row = rows[0];
  if (!row) return null;
  const snapshot = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
  return decodeRecordMetadata(snapshot);
}
