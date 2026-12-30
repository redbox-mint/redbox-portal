import { ObjectId } from 'mongodb';
import { postgresqlAffectedRows, type PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import type { CacheEntryRecord, CacheEntryRepository, CacheEntryWrite } from './CacheEntryRepository.js';
import { CachePersistenceError, DuplicateCacheEntryError } from './errors.js';
import { assertCacheEntryRecord, assertCacheEntryWrite, InvalidCacheEntryError } from './validation.js';
import { coercePersistenceQueryScalar } from '../scalars.js';
import { persistenceStringTimestamps } from '../timestamps.js';
import { isPostgresqlUniqueViolation } from '../prisma/postgresqlErrors.js';
import { PersistenceError } from '../errors.js';

function lookup(name: string): { name: string } | undefined {
  const value = coercePersistenceQueryScalar(name, 'string');
  if (value === null) return undefined;
  if (typeof value !== 'string')
    throw new PersistenceError('scalar-validation', 'Cache lookup requires a string name.');
  return { name: value };
}

export class PostgresqlCacheEntryRepository implements CacheEntryRepository {
  constructor(private readonly client: PostgresqlPrismaClient) {}

  async findByName(name: string): Promise<CacheEntryRecord | null> {
    const where = lookup(name);
    if (!where) return null;
    const row = await this.client.orm.redbox.CacheEntry.where(where).first().catch(operationFailure);
    if (!row) return null;
    assertCacheEntryRecord(row);
    const { createdAt, updatedAt, ...values } = row;
    return { ...values, ...(createdAt === null ? {} : { createdAt }), ...(updatedAt === null ? {} : { updatedAt }) };
  }

  async create(entry: CacheEntryWrite): Promise<void> {
    assertCacheEntryWrite(entry);
    await this.client.orm.redbox.CacheEntry.create({
      id: new ObjectId().toHexString(),
      name: entry.name,
      data: entry.data ?? null,
      ts_added: entry.ts_added,
      ...persistenceStringTimestamps({}, false),
    }).catch(operationFailure);
  }

  async updateByName(name: string, entry: CacheEntryWrite): Promise<void> {
    assertCacheEntryWrite(entry);
    const where = lookup(name);
    if (!where) return;
    await this.client.orm.redbox.CacheEntry.where(where)
      .updateAndCount({
        name: entry.name,
        ts_added: entry.ts_added,
        ...persistenceStringTimestamps({}, true),
        ...(Object.hasOwn(entry, 'data') ? { data: entry.data } : {}),
      })
      .catch(operationFailure);
  }

  async consumePartyImport(token: string, hash: string): Promise<boolean> {
    const removed = await postgresqlAffectedRows(
      this.client,
      "DELETE FROM redbox.cacheentry WHERE name = $1 AND data ->> 'hash' = $2",
      [`party-import:${token}`, hash]
    ).catch(operationFailure);
    return removed === 1;
  }

  async expirePartyImports(before: number): Promise<void> {
    await postgresqlAffectedRows(
      this.client,
      "DELETE FROM redbox.cacheentry WHERE name LIKE 'party-import:%' AND ts_added < $1",
      [before]
    ).catch(operationFailure);
  }

  async expireBrandingPreviewImages(before: number): Promise<void> {
    await postgresqlAffectedRows(
      this.client,
      "DELETE FROM redbox.cacheentry WHERE name LIKE 'branding-preview-images:%' AND ts_added < $1",
      [before]
    ).catch(operationFailure);
  }

  async deleteById(id: string): Promise<void> {
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/i.test(id))
      throw new InvalidCacheEntryError('Cache ID must use the standard ObjectId mapping');
    await this.client.orm.redbox.CacheEntry.where({ id: id.toLowerCase() }).deleteAndCount().catch(operationFailure);
  }
}

function operationFailure(error: unknown): never {
  if (isPostgresqlUniqueViolation(error, 'cacheentry_name_key')) throw new DuplicateCacheEntryError(error);
  throw new CachePersistenceError('cache-operation', 'Cache persistence operation failed.');
}
