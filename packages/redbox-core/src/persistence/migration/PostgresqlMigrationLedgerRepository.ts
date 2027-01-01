import { ObjectId } from 'mongodb';
import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { PersistenceError } from '../errors.js';
import { coercePersistenceQueryScalar } from '../scalars.js';
import { isPostgresqlUniqueViolation } from '../prisma/postgresqlErrors.js';
import type { MigrationExecution, MigrationLedgerRepository } from './MigrationLedgerRepository.js';
import { migrationName, migrationValues } from './encoding.js';

function lookup(name: string): { name: string } | undefined {
  const value = coercePersistenceQueryScalar(name, 'string');
  if (value === null) return undefined;
  if (typeof value !== 'string')
    throw new PersistenceError('invalid-migration', 'Migration lookup requires a string name.');
  return { name: value };
}

export class PostgresqlMigrationLedgerRepository implements MigrationLedgerRepository {
  constructor(private readonly client: PostgresqlPrismaClient) {}

  async executedNames(): Promise<string[]> {
    const rows = await this.client.orm.redbox.Migration.select('name')
      .orderBy(row => row.ranAt.asc())
      .all()
      .toArray()
      .catch(operationFailure);
    return rows.map(row => migrationName(row.name, true));
  }

  async isExecuted(name: string): Promise<boolean> {
    const where = lookup(name);
    return Boolean(
      where && (await this.client.orm.redbox.Migration.where(where).select('id').first().catch(operationFailure))
    );
  }

  async recordExecution(entry: MigrationExecution): Promise<void> {
    const values = migrationValues(entry);
    await this.client.orm.redbox.Migration.create({
      id: new ObjectId().toHexString(),
      ...values,
    }).catch(operationFailure);
  }

  async removeExecution(name: string): Promise<void> {
    const where = lookup(name);
    if (where) await this.client.orm.redbox.Migration.where(where).deleteAndCount().catch(operationFailure);
  }
}

function operationFailure(error: unknown): never {
  if (error instanceof PersistenceError) throw error;
  if (isPostgresqlUniqueViolation(error, 'migration_name_key'))
    throw new PersistenceError('duplicate-migration', 'A ledger entry with that migration name already exists.');
  throw new PersistenceError(
    'migration-operation',
    'Migration ledger operation failed. Inspect datastore availability and permissions.'
  );
}
