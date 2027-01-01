import { coercePersistenceQueryScalar } from '../scalars.js';
import { migrationName, migrationValues } from './encoding.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { MongoFieldFilter } from '@prisma/orm-mongo/query-ast';
import { PersistenceError } from '../errors.js';
import type { MigrationExecution, MigrationLedgerRepository } from './MigrationLedgerRepository.js';

/** Private physical codec; no BSON/driver types are exported through the package root. */
export class PrismaMigrationLedgerRepository implements MigrationLedgerRepository {
  constructor(private readonly client: CorePrismaClient) {}

  async executedNames(): Promise<string[]> {
    return this.operation(async () => {
      const rows = await this.client.orm.migration.select('name').orderBy({ ranAt: 1 }).all().toArray();
      return rows.map(row => {
        return migrationName(row.name, true);
      });
    });
  }

  async isExecuted(name: string): Promise<boolean> {
    const value = coercePersistenceQueryScalar(name, 'string');
    if (value !== null && typeof value !== 'string')
      throw new PersistenceError('invalid-migration', 'Migration lookup requires a string name.');
    return this.operation(async () =>
      Boolean(await this.client.orm.migration.where(MongoFieldFilter.eq('name', value)).select('_id').first())
    );
  }

  async recordExecution(entry: MigrationExecution): Promise<void> {
    const values = migrationValues(entry);
    await this.operation(async () => {
      // Match observed loaded-model defaults. No upsert, replacement or retry of bodies.
      await this.client.orm.migration.create(values);
    });
  }

  async removeExecution(name: string): Promise<void> {
    const value = coercePersistenceQueryScalar(name, 'string');
    if (value !== null && typeof value !== 'string')
      throw new PersistenceError('invalid-migration', 'Migration lookup requires a string name.');
    await this.operation(async () => {
      await this.client.orm.migration.where(MongoFieldFilter.eq('name', value)).deleteAndCount();
    });
  }

  private async operation<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)
        throw new PersistenceError('duplicate-migration', 'A ledger entry with that migration name already exists.');
      throw new PersistenceError(
        'migration-operation',
        'Migration ledger operation failed. Inspect datastore availability and permissions.'
      );
    }
  }
}
