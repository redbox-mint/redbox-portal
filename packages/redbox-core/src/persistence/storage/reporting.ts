import { createMongoRuntime, type MongoRuntimeOptions } from '@prisma/orm-mongo/family-runtime';
import { MongoReportingProvider, type ReportingMongoCollection } from '../../reporting/mongo.js';
import { ReportingError, type ReportingProvider } from '../../reporting/types.js';
import type { ReportingServiceDependencies } from '../../services/ReportingService.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { mongoDatabase, persistenceOperation, prismaDatabase } from '../runtime.js';

/** Keep Prisma's aggregate plan and decoder, forwarding the timeout and disk policy
 * through the owner's Mongo pool because the default transport drops these options. */
async function reportingCollection(owner: PersistenceOwner): Promise<ReportingMongoCollection> {
  const client = await prismaDatabase(owner, 'redboxStorage');
  const db = await mongoDatabase(owner, 'redboxStorage');
  return {
    aggregate(pipeline, options) {
      const runtime = createMongoRuntime({
        context: client.context,
        driver: {
          async *execute<Row>(command: Parameters<MongoRuntimeOptions['driver']['execute']>[0]) {
            if (
              command.kind !== 'aggregate' ||
              command.collection !== 'record' ||
              command.pipeline.some(stage => '$out' in stage || '$merge' in stage)
            )
              throw new ReportingError('UNAVAILABLE');
            const cursor = db.collection(command.collection).aggregate([...command.pipeline], options);
            try {
              for await (const row of cursor) yield row as Row;
            } finally {
              await cursor.close();
            }
          },
          async run() {
            throw new ReportingError('UNAVAILABLE');
          },
          async close() {
            /* The owner closes the shared pool. */
          },
        },
      });
      const plan = client.raw.collection('record').aggregate(pipeline).build();
      return { toArray: () => runtime.query(plan).toArray() };
    },
  };
}

/** Use the same owner, repository selection and lifecycle fence as active records. */
export function reportingProvider(
  owner: PersistenceOwner,
  registry: ReportingServiceDependencies['registry']
): ReportingProvider {
  return {
    executeReporting(principal, input) {
      return persistenceOperation(owner, async () => {
        const url = postgresqlRepositoryUrl(owner, 'record');
        if (url) {
          const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
          const { executePostgresqlReporting } = await import('../../reporting/postgresql.js');
          return executePostgresqlReporting(
            await postgresqlPrismaDatabase(owner, url),
            principal,
            input,
            await registry(principal, input.recordType)
          );
        }
        const provider = new MongoReportingProvider(await reportingCollection(owner), registry);
        return provider.executeReporting(principal, input);
      });
    },
  };
}
