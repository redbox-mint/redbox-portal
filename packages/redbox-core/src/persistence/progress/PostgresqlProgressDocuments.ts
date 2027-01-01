import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { progressFields } from './physical.js';

export function postgresqlProgressDocuments(prisma: PostgresqlPrismaClient) {
  return postgresqlDocuments(
    prisma,
    progressFields,
    {
      asynchprogress: row => prisma.orm.redbox.AsynchProgress.create(row),
      workspaceasync: row => prisma.orm.redbox.WorkspaceAsync.create(row),
    },
    {},
    'A progress record with this identity already exists.'
  );
}
