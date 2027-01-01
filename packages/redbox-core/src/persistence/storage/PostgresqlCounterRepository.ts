import { ObjectId } from 'mongodb';
import { postgresqlRows, type PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { PersistenceError } from '../errors.js';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import type { CounterRepository } from './StorageRepositories.js';
import { persistenceObjectId } from '../mongodb/identity.js';

const counterFields = { name: { type: 'string' }, branding: { type: 'id' }, value: { type: 'number' } } as const;

export function postgresqlCounterDocuments(prisma: PostgresqlPrismaClient) {
  return postgresqlDocuments(
    prisma,
    { counter: counterFields },
    { counter: row => prisma.orm.redbox.Counter.create(row) },
    { counter: 'name' },
    'A counter with this name already exists.'
  );
}

export function postgresqlCounterRepository(prisma: PostgresqlPrismaClient): CounterRepository {
  return {
    async incrementGlobal(name, branding) {
      if (!name) throw new PersistenceError('storage-validation', 'Counter name is required.');
      const timestamp = new Date().toISOString();
      const rows = await postgresqlRows<{ value: number }>(
        prisma,
        `INSERT INTO redbox.counter AS counter (_id, name, branding, value, "createdAt", "updatedAt")
          VALUES ($1, $2, $3, 1, $4, $4)
          ON CONFLICT (name) DO UPDATE SET value = COALESCE(counter.value, 0) + 1, "updatedAt" = EXCLUDED."updatedAt"
          WHERE counter.branding = EXCLUDED.branding RETURNING value`,
        [new ObjectId().toHexString(), name, persistenceObjectId(branding, true).toHexString(), timestamp],
        true
      );
      if (!rows[0]) throw new PersistenceError('storage-validation', 'A different brand owns the counter.');
      if (!Number.isFinite(rows[0].value))
        throw new PersistenceError(
          'storage-unknown',
          'Counter allocation returned an invalid value. Reconcile before retrying.'
        );
      return rows[0].value;
    },
  };
}
