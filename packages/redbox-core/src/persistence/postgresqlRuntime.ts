import { Pool } from 'pg';
import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import type { PersistenceOwner } from './owner.js';
import { PersistenceError } from './errors.js';
import { isPostgresqlUrl } from './postgresqlConfiguration.js';
import { persistenceReady, registerPersistenceResource } from './runtime.js';

const clientsKey: unique symbol = Symbol.for('@researchdatabox/redbox-core/postgresql-clients/v1');
interface Database {
  pool: Pool;
  prisma?: PostgresqlPrismaClient;
}
type Owner = PersistenceOwner & { [clientsKey]?: Map<string, Database> };

/** Use the same client whenever one application resolves the same configured URL. */
function database(app: Owner, url: unknown): Database {
  if (!persistenceReady(app))
    throw new PersistenceError('not-initialized', 'Await persistence initialization before acquiring PostgreSQL.');
  if (!isPostgresqlUrl(url)) throw new PersistenceError('configuration', 'Configure a valid PostgreSQL datastore URL.');
  if (!app[clientsKey]) Object.defineProperty(app, clientsKey, { value: new Map() });
  const clients = app[clientsKey]!;
  const existing = clients.get(url);
  if (existing) return existing;
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 5000 });
  const resource: Database = { pool };
  pool.on('error', () => app.log.warn('An idle PostgreSQL connection failed.'));
  registerPersistenceResource(app, 'postgresql:' + clients.size, {
    async close() {
      await resource.prisma?.close();
      resource.prisma = undefined;
      await pool.end();
      clients.delete(url);
    },
  });
  clients.set(url, resource);
  return resource;
}

export function postgresqlDatabase(app: PersistenceOwner, url: unknown): Pool {
  return database(app, url).pool;
}

export async function postgresqlPrismaDatabase(app: PersistenceOwner, url: string): Promise<PostgresqlPrismaClient> {
  const { createPostgresqlPrismaClient } = await import('@researchdatabox/redbox-prisma-postgres');
  const resource = database(app, url);
  return (resource.prisma ??= createPostgresqlPrismaClient(resource.pool));
}
