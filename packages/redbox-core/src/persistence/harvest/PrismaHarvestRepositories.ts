import { MongoAggFieldRef as Ref, MongoAggLiteral as Lit, MongoAggOperator as Op } from '@prisma/orm-mongo/query-ast';
import { prismaCommand } from '../prisma/documents.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { pruneHarvestHistory } from './HarvestHistory.js';
import { HarvestRunStatus } from '../../model/storage/HarvestRunModel.js';
import { prismaModelRow } from '../prisma/modelRow.js';
import { coercePersistenceScalar, persistenceQueryFields, persistenceStringBounds } from '../scalars.js';
import { legacyModelPage } from '../pagination.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import { mongoRepositoryDocuments } from '../prisma/mongoRepositoryDocuments.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import type { HarvestCollection } from './physical.js';
import { prismaHarvestCounters } from './PrismaHarvestCounters.js';
import type {
  HarvestRepositories,
  HarvestRunRow,
  HarvestChunkRow,
  HarvestEventRow,
  HarvestRunFilter,
} from './HarvestRepositories.js';
import { encodeHarvest, harvestId as id, harvestOperation } from './physical.js';

type Values = Record<string, unknown>;
type Counters = Pick<HarvestRepositories['runs'], 'completeChunkCounters' | 'incrementDuplicateChunks'>;
export interface HarvestDocuments {
  create(collection: HarvestCollection, values: Values): Promise<Values>;
  find(collection: HarvestCollection, where: Values): Promise<Values | null>;
  list(collection: HarvestCollection, where: Values, page?: PostgresqlDocumentPage): Promise<Values[]>;
  update(collection: HarvestCollection, where: Values, values: Values): Promise<Values | null>;
  count(collection: HarvestCollection, where: Values): Promise<number>;
  delete(collection: HarvestCollection, where: Values, many: boolean): Promise<unknown>;
  appendEvents(values: Values[]): Promise<void>;
}

export function prismaHarvestRepositories(client: CorePrismaClient): HarvestRepositories {
  return harvestRepositories(
    {
      ...mongoRepositoryDocuments(client),
      async appendEvents(values) {
        await client.orm.harvestrecordevent.createAll(values.map(prismaModelValues)).toArray();
      },
    },
    prismaHarvestCounters(client),
    async (run, delta, at) => {
      const where = {
        _id: id(run.id),
        brandId: run.brandId,
        ...(delta === 1 ? { historyRetention: null } : { activeSubmissions: { $gt: 0 } }),
      };
      const activeSubmissions = Op.add(Op.of('$ifNull', [Ref.of('activeSubmissions'), Lit.of(0)]), Lit.of(delta));
      const command = client.query
        .from('harvestrun')
        .match(prismaModelFilter(where, ['_id']))
        .findOneAndUpdate(f => [f.stage.set({ activeSubmissions, lastChunkAt: Lit.of(at) })]);
      return Boolean(await prismaCommand(client, command));
    }
  );
}

export function harvestRepositories(
  documents: HarvestDocuments,
  counters: Counters,
  adjustSubmissions: HarvestRepositories['history']['adjustSubmissions']
): HarvestRepositories {
  const runs = 'harvestrun';
  const chunks = 'harvestrunchunk';
  const events = 'harvestrecordevent';
  const runFilter = (filter: HarvestRunFilter): Values => {
    const { startedAt, ...dimensions } = filter;
    return {
      ...persistenceQueryFields(dimensions),
      ...(startedAt === undefined ? {} : { startedAt: persistenceStringBounds(startedAt) }),
    };
  };
  return {
    history: {
      adjustSubmissions,
      prune: (...args) => pruneHarvestHistory(documents, ...args),
    },
    runs: {
      findRun: lookup =>
        harvestOperation(async () => {
          const { id: identity, ...dimensions } = lookup;
          return prismaModelRow<HarvestRunRow>(
            await documents.find(runs, {
              ...persistenceQueryFields(dimensions),
              ...(identity === undefined ? {} : { _id: id(identity) }),
            })
          );
        }),
      createRun: values =>
        harvestOperation(async () =>
          prismaModelRow<HarvestRunRow>(await documents.create(runs, encodeHarvest(runs, values)))!
        ),
      listRuns: (filter, skip, limit) =>
        harvestOperation(async () => {
          const page = legacyModelPage(skip, limit);
          if (page.limit === 0) return [];
          const rows = await documents.list(runs, runFilter(filter), {
            sort: { startedAt: -1, _id: -1 },
            start: page.skip,
            rows: page.limit,
          });
          return rows.map(row => prismaModelRow<HarvestRunRow>(row)!);
        }),
      latestCompletedRun: (brandId, through) =>
        harvestOperation(async () => {
          const [last] = await documents.list(
            runs,
            {
              ...persistenceQueryFields({ brandId, status: HarvestRunStatus.completed }),
              completedAt: { $gt: '', $lte: coercePersistenceScalar(through, 'string') },
            },
            { sort: { completedAt: -1, _id: -1 }, rows: 1 }
          );
          return prismaModelRow<HarvestRunRow>(last ?? null);
        }),
      countRuns: filter => harvestOperation(() => documents.count(runs, runFilter(filter))),
      completeChunkCounters: (...args) => harvestOperation(() => counters.completeChunkCounters(...args)),
      incrementDuplicateChunks: (...args) => harvestOperation(() => counters.incrementDuplicateChunks(...args)),
      removeRun: identity =>
        harvestOperation(async () => {
          await documents.delete(runs, { _id: id(identity) }, false);
        }),
    },
    chunks: {
      findAttempts: (runId, contentHash) =>
        harvestOperation(async () => {
          const rows = await documents.list(chunks, persistenceQueryFields({ runId, contentHash }), {
            sort: { attempt: -1 },
          });
          return rows.map(row => prismaModelRow<HarvestChunkRow>(row)!);
        }),
      countForRun: (runId, brandId) =>
        harvestOperation(() => documents.count(chunks, persistenceQueryFields({ runId, brandId }))),
      listForRun: (runId, brandId, limit, skip = 0) =>
        harvestOperation(async () => {
          const page = legacyModelPage(skip, limit);
          if (page.limit === 0) return [];
          const rows = await documents.list(chunks, persistenceQueryFields({ runId, brandId }), {
            sort: { submittedAt: 1, _id: 1 },
            start: page.skip,
            rows: page.limit,
          });
          return rows.map(row => prismaModelRow<HarvestChunkRow>(row)!);
        }),
      createAttempt: values =>
        harvestOperation(async () =>
          prismaModelRow<HarvestChunkRow>(await documents.create(chunks, encodeHarvest(chunks, values)))!
        ),
      reviseAttempt: (identity, values) =>
        harvestOperation(async () =>
          prismaModelRow<HarvestChunkRow>(
            await documents.update(chunks, { _id: id(identity) }, encodeHarvest(chunks, values, true))
          )
        ),
      removeForRun: runId =>
        harvestOperation(async () => {
          await documents.delete(chunks, persistenceQueryFields({ runId }), true);
        }),
    },
    events: {
      appendEvents: values =>
        harvestOperation(async () => {
          if (values.length) {
            const now = new Date().toISOString();
            await documents.appendEvents(values.map(value => encodeHarvest(events, value, false, now)));
          }
        }),
      listCheckpointed: (runId, brandId, chunkIds) =>
        harvestOperation(async () => {
          const rows = await documents.list(
            events,
            {
              ...persistenceQueryFields({ runId, brandId }),
              chunkId: {
                $in: chunkIds
                  .filter(value => value !== undefined)
                  .map(value => coercePersistenceScalar(value, 'string')),
              },
            },
            { sort: { createdAt: 1 } }
          );
          return rows.map(row => prismaModelRow<HarvestEventRow>(row)!);
        }),
      listEvents: (filter, skip, limit, ascending = false) =>
        harvestOperation(async () => {
          const page = legacyModelPage(skip, limit);
          if (page.limit === 0) return [];
          const rows = await documents.list(events, persistenceQueryFields(filter), {
            sort: { createdAt: ascending ? 1 : -1, _id: ascending ? 1 : -1 },
            start: page.skip,
            rows: page.limit,
          });
          return rows.map(row => prismaModelRow<HarvestEventRow>(row)!);
        }),
      countEvents: filter => harvestOperation(() => documents.count(events, persistenceQueryFields(filter))),
      removeForRun: runId =>
        harvestOperation(async () => {
          await documents.delete(events, persistenceQueryFields({ runId }), true);
        }),
    },
  };
}
