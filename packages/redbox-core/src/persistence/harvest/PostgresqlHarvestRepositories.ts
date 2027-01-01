import { postgresqlRows, type PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { harvestRepositories } from './PrismaHarvestRepositories.js';
import { harvestFields, harvestId } from './physical.js';
import { postgresqlDocumentRow, postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { prismaModelRow } from '../prisma/modelRow.js';
import { missingRunCounters } from './atomicCounters.js';
import { HarvestRunStatus } from '../../model/storage/HarvestRunModel.js';
import type { HarvestRunRow } from './HarvestRepositories.js';

export function postgresqlHarvestRepositories(prisma: PostgresqlPrismaClient) {
  const { documents, count } = postgresqlDocuments(
    prisma,
    harvestFields,
    {
      harvestrun: row => prisma.orm.redbox.HarvestRun.create(row),
      harvestrunchunk: row => prisma.orm.redbox.HarvestRunChunk.create(row),
      harvestrecordevent: row => prisma.orm.redbox.HarvestRecordEvent.create(row),
    },
    {
      harvestrun: ['harvestrun_brandId_1_recordType_1_sourceName_1_sourceRunId_1'],
      harvestrunchunk: ['harvestrunchunk_runId_1_contentHash_1_attempt_1'],
    },
    'A harvest run or chunk attempt with this identity already exists.'
  );

  return harvestRepositories(
    {
      ...documents,
      count,
      async appendEvents(values) {
        await prisma.transaction(async tx => {
          for (const row of values) await tx.orm.redbox.HarvestRecordEvent.create(postgresqlDocumentRow(row));
        });
      },
    },
    {
      async completeChunkCounters(run, counters, finalChunk, completedAt) {
        const [row] = await postgresqlRows(
          prisma,
          `UPDATE redbox.harvestrun SET
        "lastChunkAt" = $2,
        "totalProcessed" = COALESCE("totalProcessed", 0) + $3,
        created = COALESCE(created, 0) + $4,
        updated = COALESCE(updated, 0) + $5,
        deleted = COALESCE(deleted, 0) + $6,
        unchanged = COALESCE(unchanged, 0) + $7,
        failed = COALESCE(failed, 0) + $8,
        "chunksProcessed" = COALESCE("chunksProcessed", 0) + 1,
        "completedAt" = CASE WHEN $9 THEN $2 ELSE "completedAt" END,
        status = CASE WHEN $9 THEN CASE WHEN COALESCE(failed, 0) + $8 > 0 THEN $11 ELSE $10 END
          WHEN $8 > 0 AND status = $10 THEN $11 ELSE status END
        WHERE _id = $1 RETURNING *`,
          [
            harvestId(run.id).toHexString(),
            completedAt,
            counters.totalProcessed,
            counters.created,
            counters.updated,
            counters.deleted,
            counters.unchanged,
            counters.failed,
            finalChunk,
            HarvestRunStatus.completed,
            HarvestRunStatus.completedWithErrors,
          ],
          true
        );
        return prismaModelRow<HarvestRunRow>(row ?? null) ?? missingRunCounters(run, counters, completedAt, finalChunk);
      },
      async incrementDuplicateChunks(run, completedAt = new Date().toISOString()) {
        const [row] = await postgresqlRows(
          prisma,
          `UPDATE redbox.harvestrun
        SET "duplicateChunks" = COALESCE("duplicateChunks", 0) + 1, "lastChunkAt" = $2
        WHERE _id = $1 RETURNING *`,
          [harvestId(run.id).toHexString(), completedAt],
          true
        );
        return (
          prismaModelRow<HarvestRunRow>(row ?? null) ?? {
            ...run,
            duplicateChunks: Number(run.duplicateChunks ?? 0) + 1,
            lastChunkAt: completedAt,
          }
        );
      },
    },
    async (run, delta, at) => {
      const rows = await postgresqlRows(
        prisma,
        `UPDATE redbox.harvestrun
         SET "activeSubmissions" = COALESCE("activeSubmissions", 0) + $3, "lastChunkAt" = $4
         WHERE _id = $1 AND "brandId" = $2
           AND (($3 = 1 AND "historyRetention" IS NULL) OR ($3 = -1 AND "activeSubmissions" > 0))
         RETURNING _id`,
        [harvestId(run.id).toHexString(), run.brandId, delta, at],
        true
      );
      return rows.length === 1;
    }
  );
}
