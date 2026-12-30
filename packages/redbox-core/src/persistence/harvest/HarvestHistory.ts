import type { HarvestHistoryRetentionConfig } from '../../config/harvestRuns.config.js';
import type { HarvestDocuments } from './PrismaHarvestRepositories.js';
import type { HarvestRunRow } from './HarvestRepositories.js';
import { harvestId } from './physical.js';

export interface HarvestHistoryRetentionOptions {
  dryRun?: boolean;
}

export interface HarvestHistoryRetentionResult {
  enabled: boolean;
  dryRun: boolean;
  runs: number;
  events: number;
  chunks: number;
  successfulCutoff: string;
  failedCutoff: string;
}

type Values = Record<string, unknown>;

/**
 * Keep summaries and prune details in bounded batches. Keyset paging does not
 * hold an idle cursor while working through a large run. Both adapters claim the
 * same run row that submitters reserve before consulting the deduplication ledger.
 */
export async function pruneHarvestHistory(
  documents: HarvestDocuments,
  config: HarvestHistoryRetentionConfig,
  options: HarvestHistoryRetentionOptions = {},
  heartbeat?: () => Promise<unknown>,
  now = new Date()
): Promise<HarvestHistoryRetentionResult> {
  if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean') {
    throw new Error('Harvest retention dryRun must be a boolean.');
  }
  for (const key of ['successfulDays', 'failedDays', 'batchSize'] as const) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) {
      throw new Error(`harvestRuns.retention.${key} must be a positive integer.`);
    }
  }
  if (config.failedDays < config.successfulDays || config.batchSize > 10_000) {
    throw new Error('Harvest retention requires failedDays >= successfulDays and batchSize <= 10000.');
  }
  if (typeof config.enabled !== 'boolean' || !Number.isFinite(now.getTime())) {
    throw new Error('Invalid harvest retention enabled flag or clock.');
  }
  const successfulCutoff = new Date(now.getTime() - config.successfulDays * 86_400_000).toISOString();
  const failedCutoff = new Date(now.getTime() - config.failedDays * 86_400_000).toISOString();
  const result = {
    enabled: config.enabled,
    dryRun: options.dryRun === true,
    runs: 0,
    events: 0,
    chunks: 0,
    successfulCutoff,
    failedCutoff,
  };
  if (!config.enabled) return result;

  const before = (cutoff: string) => ({ $gt: '', $lt: cutoff });
  const eligible = {
    status: { $in: ['completed', 'completed_with_errors', 'failed'] },
    completedAt: before(successfulCutoff),
    $or: [{ lastChunkAt: null }, { lastChunkAt: '' }, { lastChunkAt: { $lt: successfulCutoff } }],
    activeSubmissions: { $in: [0, null] },
    'historyRetention.complete': { $ne: true },
  };
  let after: Values = {};
  for (;;) {
    const page = await documents.list(
      'harvestrun',
      { ...eligible, ...after },
      { sort: { completedAt: 1, _id: 1 }, rows: 100 }
    );
    if (!page.length) break;
    for (const run of page) {
      await heartbeat?.();
      const _id = harvestId(String(run._id));
      const { brandId, completedAt, lastChunkAt }: Partial<HarvestRunRow> = run;
      if (!brandId || typeof brandId !== 'string' || typeof completedAt !== 'string') continue;
      const scope = { runId: String(_id), brandId };
      if (await documents.find('harvestrunchunk', { ...scope, status: 'processing' })) continue;
      const complete = completedAt < failedCutoff && (!lastChunkAt || String(lastChunkAt) < failedCutoff);
      const filters = {
        harvestrecordevent: {
          ...scope,
          $or: [
            { createdAt: before(failedCutoff) },
            { createdAt: before(successfulCutoff), outcome: { $in: ['created', 'updated', 'deleted', 'unchanged'] } },
          ],
        },
        harvestrunchunk: {
          ...scope,
          $or: [
            { submittedAt: before(failedCutoff) },
            { submittedAt: before(successfulCutoff), status: 'processed', failed: 0 },
          ],
        },
      };
      const marker = {
        prunedAt: now.toISOString(),
        successfulDays: config.successfulDays,
        failedDays: config.failedDays,
        complete: false,
      };
      const expiring =
        (await documents.find('harvestrecordevent', filters.harvestrecordevent)) ||
        (await documents.find('harvestrunchunk', filters.harvestrunchunk));
      if (expiring) {
        // Mark before deletion so a failed batch leaves a visible, retryable
        // history gap and can never turn a duplicate into a fresh submission.
        if (
          !result.dryRun &&
          !(await documents.update('harvestrun', { _id, brandId, ...eligible }, { historyRetention: marker }))
        )
          continue;
        result.runs++;
        for (const collection of ['harvestrecordevent', 'harvestrunchunk'] as const) {
          const counter = collection === 'harvestrecordevent' ? 'events' : 'chunks';
          if (result.dryRun) {
            result[counter] += await documents.count(collection, filters[collection]);
            continue;
          }
          for (;;) {
            const batch = await documents.list(collection, filters[collection], {
              rows: config.batchSize,
              select: ['_id'],
            });
            if (!batch.length) break;
            await documents.delete(
              collection,
              { ...scope, _id: { $in: batch.map(row => harvestId(String(row._id))) } },
              true
            );
            result[counter] += batch.length;
            await heartbeat?.();
          }
        }
      }
      if (
        !result.dryRun &&
        complete &&
        (expiring || run.historyRetention) &&
        !(await documents.find('harvestrecordevent', scope)) &&
        !(await documents.find('harvestrunchunk', scope))
      ) {
        const historyRetention = expiring ? marker : (run.historyRetention as Values);
        await documents.update(
          'harvestrun',
          { _id, brandId },
          { historyRetention: { ...historyRetention, complete: true } }
        );
      }
    }
    if (page.length < 100) break;
    const last = page[page.length - 1];
    after = {
      $and: [
        {
          $or: [
            { completedAt: { $gt: last.completedAt } },
            { completedAt: last.completedAt, _id: { $gt: harvestId(String(last._id)) } },
          ],
        },
      ],
    };
  }
  return result;
}
