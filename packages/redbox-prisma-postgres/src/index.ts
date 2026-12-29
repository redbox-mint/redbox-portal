import { readFileSync } from 'node:fs';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Pool } from 'pg';
import type { Contract } from './generated/contract.js';

/** The caller retains ownership of the PostgreSQL connection pool. */
export function createPostgresqlPrismaClient(pool: Pool) {
  const data: unknown = JSON.parse(readFileSync(new URL('./generated/contract.json', import.meta.url), 'utf8'));
  return postgres({ contract: contractFromJson<Contract>(data), pg: pool });
}

export type PostgresqlPrismaClient = ReturnType<typeof createPostgresqlPrismaClient>;
export { postgresqlRows, postgresqlAffectedRows } from './statement.js';
