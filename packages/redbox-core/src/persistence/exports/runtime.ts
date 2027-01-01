import { definePersistenceGroup } from '../groupRuntime.js';
import type { PersistenceOwner } from '../owner.js';
import { prismaDatabase } from '../runtime.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import type { ExportJobStore, ExportJobs } from './ExportJobs.js';

const group = definePersistenceGroup<ExportJobStore>('exports', async app => {
  const { inspectExportPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectExportPersistence(app)).forEach(requirePersistenceIndex);
  const url = postgresqlRepositoryUrl(app, 'exports');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlExportJobs } = await import('./PostgresqlExportJobs.js');
    return postgresqlExportJobs(await postgresqlPrismaDatabase(app, url));
  }
  const { prismaExportJobs } = await import('./PrismaExportJobs.js');
  return prismaExportJobs(await prismaDatabase(app, 'mongodb'));
});

export const initializeExportPersistence = group.initialize;
export function getExportJobs(app: PersistenceOwner): ExportJobs {
  const { cleanupPage, ...jobs } = group.get(app);
  return {
    ...jobs,
    // Re-enter the owner's admission guard for each page. No cursor or database
    // lease remains open while the worker deletes a remote artifact.
    async *cleanupCandidates(criteria) {
      const limit = 100;
      let last: string | undefined;
      for (;;) {
        const page = await cleanupPage(
          last === undefined ? criteria : { $and: [criteria, { jobId: { $gt: last } }] },
          limit
        );
        yield* page;
        if (page.length < limit) return;
        last = page[page.length - 1].jobId;
      }
    },
  };
}
