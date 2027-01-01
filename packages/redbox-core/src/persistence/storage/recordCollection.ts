import { createMongoRuntime, type MongoRuntimeOptions } from '@prisma/orm-mongo/family-runtime';
import type { AggregationCursor, Db } from 'mongodb';
import { gridError } from '../../record-graphql/catalogue.js';
import { GRID_LIMITS, type GridStorageRequest, type GridStoragePage } from '../../record-graphql/grid-types.js';
import { MongoRecordCollectionProvider, type CollectionMongoSource } from '../../record-graphql/mongo.js';
import type { PersistenceOwner } from '../owner.js';
import type { StoragePrismaClient } from '../prisma/client.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { mongoDatabase, persistenceOperation, prismaDatabase } from '../runtime.js';

/** RC19's default transport drops aggregate options. Keep the Prisma plan and
 * decoder, supplying only a bounded read transport over the owner's pool. */
function gridSource(client: StoragePrismaClient, db: Db): CollectionMongoSource {
  return {
    aggregate(pipeline, options) {
      let cursor: AggregationCursor | undefined;
      const runtime = createMongoRuntime({
        context: client.context,
        driver: {
          async *execute<Row>(command: Parameters<MongoRuntimeOptions['driver']['execute']>[0]) {
            if (
              command.kind !== 'aggregate' ||
              command.collection !== 'record' ||
              !command.pipeline.some(stage => stage.$limit === GRID_LIMITS.batchSize) ||
              command.pipeline.some(stage =>
                Object.keys(stage).some(key => !['$match', '$sort', '$project', '$addFields', '$limit'].includes(key))
              )
            )
              gridError('STORAGE_UNAVAILABLE', 'Expected a bounded record query.');
            cursor = db.collection(command.collection).aggregate([...command.pipeline], options);
            for await (const row of cursor) yield row as Row;
          },
          async run() {
            return gridError('STORAGE_UNAVAILABLE', 'Expected a read operation.');
          },
          async close() {
            // Borrowed pool.
          },
        },
      });
      const plan = client.raw.collection('record').aggregate(pipeline).build();
      return {
        toArray: () => runtime.query(plan).toArray(),
        close: async () => cursor?.close(),
      };
    },
  };
}

/** Race pool acquisition too. Retain ownership of any transaction still rolling
 * back when the caller leaves, and recheck the deadline before dispatch. */
export async function executeRecordCollection(
  app: PersistenceOwner,
  request: GridStorageRequest
): Promise<GridStoragePage> {
  const now = Date.now();
  const timeout = Math.min(request.deadline - now, GRID_LIMITS.storageTimeoutMs);
  if (!Number.isFinite(request.deadline) || timeout <= 0) gridError('QUERY_TIMEOUT', 'Collection query timed out.');
  const input = { ...request, deadline: now + timeout };
  const work = persistenceOperation(app, async () => {
    const url = postgresqlRepositoryUrl(app, 'record');
    if (url) {
      const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
      const { executePostgresqlCollection } = await import('../../record-graphql/postgresql.js');
      return executePostgresqlCollection(await postgresqlPrismaDatabase(app, url), input);
    }
    const client = await prismaDatabase(app, 'redboxStorage');
    const source = gridSource(client, await mongoDatabase(app, 'redboxStorage'));
    return new MongoRecordCollectionProvider(source).executeRecordCollection(input);
  });
  let timer: ReturnType<typeof setTimeout>;
  const timeoutError = new Error('Collection query timed out.');
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError), timeout);
  });
  try {
    return await Promise.race([work, expired]);
  } catch (error) {
    if (error === timeoutError || Date.now() >= input.deadline)
      gridError('QUERY_TIMEOUT', 'Collection query timed out.');
    throw error;
  } finally {
    clearTimeout(timer!);
  }
}
