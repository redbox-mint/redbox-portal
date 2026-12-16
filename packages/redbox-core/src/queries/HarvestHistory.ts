import _ from 'lodash';
import { HarvestRunServiceError } from '../HarvestRunService';
import { HarvestRunStatus } from '../model/storage/HarvestRunModel';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type {
  HarvestRunStatistics,
  HarvestRunChunksQuery,
  HarvestRunChunksResult,
  HarvestRunListQuery,
  HarvestRunListResult,
  HarvestRunDetailResult,
  HarvestRunEventsQuery,
  HarvestRunEventsResult,
} from '../model/storage/HarvestRunModel';
import type {
  HarvestRepositories,
  HarvestRunFilter,
  HarvestEventFilter,
} from '../persistence/harvest/HarvestRepositories';
import { toRunModel, toChunkModel, toEventModel } from './harvestModels';

export class HarvestHistory {
  public constructor(
    private readonly repository: {
      runs: Pick<HarvestRepositories['runs'], 'countRuns' | 'listRuns' | 'findRun' | 'latestSuccess'>;
      chunks: Pick<HarvestRepositories['chunks'], 'listForRun' | 'countForRun'>;
      events: Pick<HarvestRepositories['events'], 'countEvents' | 'listEvents'>;
    },
    private readonly detailPages?: Partial<Pick<HarvestHistory, 'listRunChunks' | 'listRunEvents'>>
  ) {}

  private resolveBrandId(brand: BrandingModel | string): string {
    if (typeof brand === 'string') {
      return brand.trim();
    }
    return String(brand?.id ?? brand?.name ?? '').trim();
  }

  private parsePositiveInt(value: unknown, fallback: number): number {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private pagination(params: Partial<HarvestRunChunksQuery>) {
    const page = this.parsePositiveInt(params.page, 1);
    const pageSize = Math.min(100, this.parsePositiveInt(params.pageSize, 20));
    return { skip: (page - 1) * pageSize, pageSize };
  }

  public async getStatistics(brand: BrandingModel): Promise<HarvestRunStatistics> {
    const brandId = this.resolveBrandId(brand);
    if (!brandId) {
      throw new HarvestRunServiceError('Brand is required for harvest run statistics.');
    }
    const now = new Date();
    const startedAt = {
      '>=': new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      '<=': now.toISOString(),
    };
    // Count in the database; fetch only the newest successful completion.
    // Statuses match the list badges exactly, including the separate warning states.
    const runs = this.repository.runs;
    const runsLast7Days = await runs.countRuns({ brandId, startedAt });
    const failedLast7Days = await runs.countRuns({ brandId, startedAt, status: HarvestRunStatus.failed });
    const runningNow = await runs.countRuns({ brandId, status: HarvestRunStatus.running });
    const last = await runs.latestSuccess(brandId, now.toISOString());
    return {
      runsLast7Days,
      failedLast7Days,
      runningNow,
      lastSuccessfulRun: last ? { completedAt: last.completedAt!, sourceName: last.sourceName } : null,
    };
  }

  public async listRuns(brand: BrandingModel, params: Partial<HarvestRunListQuery>): Promise<HarvestRunListResult> {
    const brandId = this.resolveBrandId(brand);
    const { skip, pageSize } = this.pagination(params);
    const where: HarvestRunFilter = { brandId };
    if (!_.isEmpty(params.status)) {
      where.status = String(params.status);
    }
    if (!_.isEmpty(params.recordType)) {
      where.recordType = String(params.recordType);
    }
    if (!_.isEmpty(params.sourceName)) {
      where.sourceName = String(params.sourceName);
    }
    const startedAtFilters: NonNullable<HarvestRunFilter['startedAt']> = {};
    if (params.dateFrom instanceof Date && !Number.isNaN(params.dateFrom.getTime())) {
      startedAtFilters['>='] = params.dateFrom.toISOString();
    }
    if (params.dateTo instanceof Date && !Number.isNaN(params.dateTo.getTime())) {
      startedAtFilters['<='] = params.dateTo.toISOString();
    }
    if (!_.isEmpty(startedAtFilters)) {
      where.startedAt = startedAtFilters;
    }

    const runs = this.repository.runs;
    const total = await runs.countRuns(where);
    const rows = await runs.listRuns(where, skip, pageSize);
    return {
      rows: rows.map(toRunModel),
      total: Number(total ?? 0),
    };
  }

  public async getRun(brand: BrandingModel, runId: string): Promise<HarvestRunDetailResult | null> {
    const brandId = this.resolveBrandId(brand);
    const run = await this.repository.runs.findRun({ id: runId, brandId });
    if (!run) {
      return null;
    }

    // Resolve each override after the lookup. Default pages stay on the original brand and repository.
    const [chunks, events] = await Promise.all([
      this.detailPages?.listRunChunks?.(brand, runId, { page: 1, pageSize: 20 }) ??
        this.listRunChunks(brandId, runId, { page: 1, pageSize: 20 }),
      this.detailPages?.listRunEvents?.(brand, runId, { page: 1, pageSize: 20 }) ??
        this.listRunEvents(brandId, runId, { page: 1, pageSize: 20 }),
    ]);
    return {
      run: toRunModel(run),
      chunks: chunks.rows,
      chunksTotal: chunks.total,
      events: events.rows,
      eventsTotal: events.total,
      aggregateCounts: {
        totalProcessed: Number(run.totalProcessed ?? 0),
        created: Number(run.created ?? 0),
        updated: Number(run.updated ?? 0),
        deleted: Number(run.deleted ?? 0),
        unchanged: Number(run.unchanged ?? 0),
        failed: Number(run.failed ?? 0),
        chunksProcessed: Number(run.chunksProcessed ?? 0),
        duplicateChunks: Number(run.duplicateChunks ?? 0),
      },
    };
  }

  public async runExists(brand: BrandingModel, runId: string): Promise<boolean> {
    const brandId = this.resolveBrandId(brand);
    const run = await this.repository.runs.findRun({ id: runId, brandId });
    return !_.isNil(run);
  }

  public async listRunChunks(
    brand: BrandingModel | string,
    runId: string,
    params: Partial<HarvestRunChunksQuery>
  ): Promise<HarvestRunChunksResult> {
    const { skip, pageSize } = this.pagination(params);
    const brandId = this.resolveBrandId(brand);
    const chunks = this.repository.chunks;
    const total = await chunks.countForRun(runId, brandId);
    const rows = await chunks.listForRun(runId, brandId, pageSize, skip);
    return { rows: rows.map(row => toChunkModel(row)), total: Number(total ?? 0) };
  }

  public async listRunEvents(
    brand: BrandingModel | string,
    runId: string,
    params: Partial<HarvestRunEventsQuery>
  ): Promise<HarvestRunEventsResult> {
    const brandId = this.resolveBrandId(brand);
    const { skip, pageSize } = this.pagination(params);
    const where: HarvestEventFilter = {
      runId,
      brandId,
    };
    if (!_.isEmpty(params.chunkId)) {
      where.chunkId = String(params.chunkId);
    }
    if (!_.isEmpty(params.outcome)) {
      where.outcome = String(params.outcome);
    }
    if (!_.isEmpty(params.operation)) {
      where.operation = String(params.operation);
    }
    if (!_.isEmpty(params.harvestId)) {
      where.harvestId = String(params.harvestId);
    }
    if (!_.isEmpty(params.oid)) {
      where.oid = String(params.oid);
    }

    const events = this.repository.events;
    const total = await events.countEvents(where);
    const rows = await events.listEvents(where, skip, pageSize);
    return {
      rows: rows.map(toEventModel),
      total: Number(total ?? 0),
    };
  }
}
