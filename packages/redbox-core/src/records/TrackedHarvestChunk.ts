import * as _ from 'lodash';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { harvestRuns as defaults, type HarvestRunsConfig } from '../config/harvestRuns.config';
import {
  HarvestRunServiceError,
  type HarvestTrackedChunkRequest,
  type HarvestTrackedChunkResponse,
  type HarvestTrackedRecordRequest,
} from '../HarvestRunService';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import type { UserModel } from '../model/storage/UserModel';
import {
  HarvestChunkStatus,
  HarvestOutcome,
  HarvestRunStatus,
  type HarvestCounterSummary,
} from '../model/storage/HarvestRunModel';
import type {
  HarvestRepositories,
  HarvestRunRow,
  HarvestChunkRow as HarvestRunChunkRow,
  HarvestEventRow as HarvestRecordEventRow,
} from '../persistence/harvest/HarvestRepositories';
import { toRunModel, toChunkModel } from '../queries/harvestModels';
import type { RecordSaveContext } from '../RecordSaveResponse';
import type { StorageService } from '../StorageService';
import type { ProcessingContext, ProcessTrackedRecordResult } from './TrackedHarvestRecord';

type AnyRecord = Record<string, unknown>;
type HarvestRecordEventCreateInput = Omit<HarvestRecordEventRow, 'id'>;

export const chunkOperations = {
  async findOrCreateRun(
    brandId: string,
    recordTypeName: string,
    request: HarvestTrackedChunkRequest,
    user: UserModel,
    repository: HarvestRepositories
  ): Promise<HarvestRunRow> {
    const where = {
      brandId,
      recordType: recordTypeName,
      sourceName: request.sourceName,
      sourceRunId: request.sourceRunId,
    };

    const existing = await repository.runs.findRun(where);
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    try {
      return await repository.runs.createRun({
        ...where,
        sourceUri: request.sourceUri,
        status: HarvestRunStatus.running,
        startedAt: now,
        lastChunkAt: now,
        startedBy: String(user?.username ?? ''),
        totalProcessed: 0,
        created: 0,
        updated: 0,
        deleted: 0,
        unchanged: 0,
        failed: 0,
        chunksProcessed: 0,
        duplicateChunks: 0,
      });
    } catch (error) {
      const recovered = await repository.runs.findRun(where);
      if (recovered) {
        return recovered;
      }
      throw error;
    }
  },

  async updateRunAfterChunk(
    run: HarvestRunRow,
    counters: HarvestCounterSummary,
    finalChunk: boolean,
    completedAt: string,
    repository: HarvestRepositories
  ): Promise<HarvestRunRow> {
    return repository.runs.completeChunkCounters(run, counters, finalChunk, completedAt);
  },

  async bumpDuplicateChunkCount(run: HarvestRunRow, repository: HarvestRepositories): Promise<HarvestRunRow> {
    return repository.runs.incrementDuplicateChunks(run, new Date().toISOString());
  },

  async findMatchingChunks(
    runId: string | undefined,
    contentHash: string,
    repository: HarvestRepositories
  ): Promise<HarvestRunChunkRow[]> {
    if (_.isEmpty(runId)) {
      return [];
    }
    return repository.chunks.findAttempts(runId!, contentHash);
  },
};

type ChunkInput = {
  repository: () => HarvestRepositories;
  operations?: typeof chunkOperations;
  storage: () => Pick<StorageService, 'findHarvestRecords'>;
  processTrackedRecord(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    run: HarvestRunRow,
    chunk: HarvestRunChunkRow,
    request: HarvestTrackedRecordRequest,
    user: UserModel,
    saveContext: RecordSaveContext | undefined,
    context: ProcessingContext
  ): Promise<ProcessTrackedRecordResult>;
  config?: Partial<HarvestRunsConfig>;
  saveContext: () => RecordSaveContext | undefined;
  brandId: string;
  recordTypeName: string;
  writePolicyError?: string;
};

/** One instance per admitted submission, including retries and guard release. */
export class TrackedHarvestChunk {
  /** Capture the model graph together so shared roles and their prototypes survive through compensation. */
  static captureModels(brand: BrandingModel, recordTypeModel: RecordTypeModel, user: UserModel) {
    return _.cloneDeep({ brand, recordTypeModel, user });
  }

  private readonly request: HarvestTrackedChunkRequest;
  private readonly originals: HarvestTrackedRecordRequest[];
  private readonly repository: HarvestRepositories;
  private readonly operations: typeof chunkOperations;
  private readonly saveContext: RecordSaveContext | undefined;

  constructor(
    private readonly input: ChunkInput,
    body: AnyRecord | undefined
  ) {
    const request = this.validateTrackedChunkRequest(body);
    this.saveContext = input.saveContext();
    // Keep raw references for validation, but never read mutable input for hashing or batch lookup.
    this.originals = request.records.slice();
    this.request = { ...request, records: _.cloneDeep(request.records) };
    this.repository = input.repository();
    this.operations = input.operations ?? chunkOperations;
  }

  private limit(key: Exclude<keyof HarvestRunsConfig, 'retention'>): number {
    const value = Number.parseInt(String(this.input.config?.[key]), 10);
    return Number.isInteger(value) && value > 0 ? value : defaults[key];
  }

  private asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  private nowIso(): string {
    return new Date().toISOString();
  }

  private isProcessingChunkStale(chunk: HarvestRunChunkRow): boolean {
    const submittedAt = new Date(String(chunk.submittedAt ?? '')).getTime();
    if (Number.isNaN(submittedAt)) {
      return false;
    }
    return Date.now() - submittedAt > this.limit('processingChunkTimeoutMinutes') * 60 * 1000;
  }

  private buildEmptyCounters(): HarvestCounterSummary {
    return {
      totalProcessed: 0,
      created: 0,
      updated: 0,
      deleted: 0,
      unchanged: 0,
      failed: 0,
    };
  }

  private incrementCounters(counters: HarvestCounterSummary, outcome: HarvestOutcome): void {
    counters.totalProcessed += 1;
    switch (outcome) {
      case HarvestOutcome.created:
        counters.created += 1;
        break;
      case HarvestOutcome.updated:
        counters.updated += 1;
        break;
      case HarvestOutcome.deleted:
        counters.deleted += 1;
        break;
      case HarvestOutcome.unchanged:
        counters.unchanged += 1;
        break;
      case HarvestOutcome.failed:
      default:
        counters.failed += 1;
        break;
    }
  }

  private async findExistingTrackedHarvestRecordsBatch(
    brandId: string,
    harvestIds: string[],
    recordType: string
  ): Promise<Map<string, AnyRecord[]>> {
    const uniqueHarvestIds = _.uniq(harvestIds.filter(harvestId => !_.isEmpty(harvestId)));
    if (!uniqueHarvestIds.length) return new Map();
    const rows = await this.input.storage().findHarvestRecords!(uniqueHarvestIds, recordType, brandId);
    const byHarvestId = new Map<string, AnyRecord[]>();
    for (const row of rows) {
      const harvestId = String(row.harvestId ?? '').trim();
      if (!harvestId) continue;
      const matches = byHarvestId.get(harvestId) ?? [];
      matches.push(row);
      byHarvestId.set(harvestId, matches);
    }
    return byHarvestId;
  }

  private async persistTrackedEvents(events: HarvestRecordEventCreateInput[]): Promise<void> {
    if (events.length === 0) {
      return;
    }
    const batchSize = this.limit('eventCreateBatchSize');
    for (let index = 0; index < events.length; index += batchSize) {
      await this.repository.events.appendEvents(events.slice(index, index + batchSize));
    }
  }

  private buildCountersFromTrackedEvents(events: HarvestRecordEventRow[]): HarvestCounterSummary {
    const counters = this.buildEmptyCounters();
    for (const event of events) {
      this.incrementCounters(counters, (event.outcome as HarvestOutcome) ?? HarvestOutcome.failed);
    }
    return counters;
  }

  private async listCheckpointedChunkEvents(
    runId: string | undefined,
    brandId: string,
    chunkIds: string[]
  ): Promise<HarvestRecordEventRow[]> {
    const resolvedChunkIds = _.uniq(chunkIds.filter(chunkId => !_.isEmpty(chunkId)));
    if (_.isEmpty(runId) || resolvedChunkIds.length === 0) {
      return [];
    }
    return this.repository.events.listCheckpointed(runId!, brandId, resolvedChunkIds);
  }

  private async checkpointChunkProgress(
    chunkId: string | undefined,
    recordCount: number,
    counters: HarvestCounterSummary
  ): Promise<void> {
    if (_.isEmpty(chunkId)) {
      return;
    }
    await this.repository.chunks.reviseAttempt(chunkId!, {
      recordCount,
      ...counters,
      responseSummary: { ...counters },
    });
  }

  private canonicalizeValue(value: unknown, seen = new WeakSet<object>()): unknown {
    if (value === undefined) {
      return undefined;
    }
    if (value === null || typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      return value.normalize('NFC');
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new HarvestRunServiceError('Tracked harvest payload contains an invalid number value.', 400);
      }
      return Object.is(value, -0) ? 0 : value;
    }
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
      throw new HarvestRunServiceError('Tracked harvest payload contains a non-serializable value.', 400);
    }
    if (Array.isArray(value)) {
      return value.map(entry => this.canonicalizeValue(entry, seen));
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (typeof value === 'object') {
      if (seen.has(value as object)) {
        throw new HarvestRunServiceError('Tracked harvest payload contains circular data.', 400);
      }
      seen.add(value as object);
      const result = Object.keys(value as AnyRecord)
        .sort((left, right) => left.localeCompare(right))
        .reduce((acc, key) => {
          const normalized = this.canonicalizeValue((value as AnyRecord)[key], seen);
          if (normalized !== undefined) {
            acc[key] = normalized;
          }
          return acc;
        }, {} as AnyRecord);
      seen.delete(value as object);
      return result;
    }
    return value;
  }

  private buildChunkContentHash(
    brandId: string,
    recordTypeName: string,
    request: HarvestTrackedChunkRequest,
    writePolicyBlocked: boolean
  ): string {
    const payload = {
      algorithm: 'redbox-harvest-chunk-v1',
      ...(writePolicyBlocked ? { writePolicyBlocked } : {}),
      brandId,
      recordType: recordTypeName,
      sourceName: request.sourceName,
      sourceRunId: request.sourceRunId,
      chunkIndex: request.chunk?.index,
      records: this.canonicalizeValue(request.records),
    };
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  private validateTrackedChunkRequest(body: Record<string, unknown> | undefined): HarvestTrackedChunkRequest {
    const request = (_.isPlainObject(body) ? body : {}) as AnyRecord;
    let serializedRequest: string;
    try {
      serializedRequest = JSON.stringify(request);
    } catch {
      throw new HarvestRunServiceError('Tracked harvest payload contains non-serializable data.', 400);
    }
    if (Buffer.byteLength(serializedRequest, 'utf8') > this.limit('maxChunkBytes')) {
      throw new HarvestRunServiceError('Tracked harvest request exceeds the configured maximum payload size.', 413);
    }
    const sourceRunId = String(request.sourceRunId ?? '').trim();
    const sourceName = String(request.sourceName ?? '').trim();
    const records = Array.isArray(request.records) ? (request.records as HarvestTrackedRecordRequest[]) : [];
    const chunk = (_.isPlainObject(request.chunk) ? request.chunk : {}) as AnyRecord;
    const chunkIndex = chunk.index;
    if (
      !sourceRunId ||
      !sourceName ||
      records.length === 0 ||
      !Number.isInteger(chunkIndex) ||
      Number(chunkIndex) < 0
    ) {
      throw new HarvestRunServiceError('Invalid tracked harvest request body.', 400);
    }
    if (records.length > this.limit('maxRecordsPerChunk')) {
      throw new HarvestRunServiceError(
        'Tracked harvest request exceeds the configured maximum records per chunk.',
        413
      );
    }
    return {
      sourceRunId,
      sourceName,
      sourceUri: request.sourceUri ? String(request.sourceUri) : undefined,
      finalChunk: Boolean(request.finalChunk),
      chunk: {
        index: Number(chunkIndex),
        label: chunk.label ? String(chunk.label) : undefined,
        totalExpected: chunk.totalExpected == null ? undefined : Number(chunk.totalExpected),
      },
      records,
    };
  }

  private getDuplicateHarvestIds(records: HarvestTrackedRecordRequest[]): Set<string> {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const record of records) {
      const harvestId = String(record.harvestId ?? '').trim();
      if (_.isEmpty(harvestId)) {
        continue;
      }
      if (seen.has(harvestId)) {
        duplicates.add(harvestId);
      }
      seen.add(harvestId);
    }
    return duplicates;
  }

  /**
   * Atomically reserve a Mongo run against retention before reading chunk history.
   * Reject expired runs with HTTP 409. The caller must invoke the returned release
   * function in finally; a process crash leaves the guard in place to preserve history.
   */
  private async acquireSubmissionGuard(run: HarvestRunRow): Promise<() => Promise<void>> {
    const runs = this.repository.runs;
    if (!(await runs.guardSubmission(run, 1, this.nowIso()))) {
      throw new HarvestRunServiceError('Harvest history has expired for this run. Submit a new sourceRunId.', 409);
    }
    return async () => {
      if (!(await runs.guardSubmission(run, -1, this.nowIso())))
        throw new Error('Cannot release harvest submission guard.');
    };
  }

  public async submit(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    user: UserModel
  ): Promise<HarvestTrackedChunkResponse> {
    const { request } = this;
    const { brandId, recordTypeName } = this.input;
    const run = await this.operations.findOrCreateRun(brandId, recordTypeName, request, user, this.repository);
    if (run.historyRetention) {
      throw new HarvestRunServiceError('Harvest history has expired for this run. Submit a new sourceRunId.', 409);
    }
    const release = await this.acquireSubmissionGuard(run);
    try {
      return await this.submitRunChunk(brand, recordTypeModel, user, run);
    } finally {
      await release();
    }
  }

  /**
   * Process or deduplicate a chunk while the caller holds the submission guard.
   * Retries resume from persisted events; record changes and chunk checkpoints
   * finish before the caller releases the guard.
   */
  private async submitRunChunk(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    user: UserModel,
    run: HarvestRunRow
  ): Promise<HarvestTrackedChunkResponse> {
    const { request, saveContext } = this;
    const { brandId, recordTypeName, writePolicyError } = this.input;
    // A chunk processed before the type opted in cannot satisfy this submission.
    const contentHash = this.buildChunkContentHash(brandId, recordTypeName, request, Boolean(writePolicyError));

    const existingChunks = await this.operations.findMatchingChunks(run.id, contentHash, this.repository);
    const processedChunk = existingChunks.find(chunk => chunk.status === HarvestChunkStatus.processed);
    if (processedChunk) {
      const updatedRun = await this.operations.bumpDuplicateChunkCount(run, this.repository);
      return {
        run: toRunModel(updatedRun),
        chunk: toChunkModel(processedChunk, true),
      };
    }

    const processingChunk = existingChunks.find(chunk => chunk.status === HarvestChunkStatus.processing);
    const resumeChunkIds = existingChunks
      .filter(chunk => chunk.status === HarvestChunkStatus.failed || chunk.status === HarvestChunkStatus.failedStale)
      .map(chunk => String(chunk.id ?? ''));
    if (processingChunk) {
      if (!this.isProcessingChunkStale(processingChunk)) {
        throw new HarvestRunServiceError('Chunk is already processing', 409);
      }
      await this.repository.chunks.reviseAttempt(processingChunk.id!, {
        status: HarvestChunkStatus.failedStale,
        completedAt: this.nowIso(),
        errorMessage: 'Processing chunk was marked stale before retry.',
      });
      resumeChunkIds.push(String(processingChunk.id ?? ''));
    }

    const checkpointedEvents = await this.listCheckpointedChunkEvents(run.id, brandId, resumeChunkIds);
    if (checkpointedEvents.length > request.records.length) {
      throw new HarvestRunServiceError('Tracked harvest retry state is inconsistent with the submitted payload.', 409);
    }

    const submittedAt = this.nowIso();
    const nextAttempt =
      existingChunks.reduce((maxAttempt, chunk) => Math.max(maxAttempt, Number(chunk.attempt ?? 1)), 0) + 1;
    const createdChunk = await this.repository.chunks.createAttempt({
      runId: String(run.id ?? ''),
      brandId,
      recordType: recordTypeName,
      sourceRunId: request.sourceRunId,
      contentHash,
      attempt: nextAttempt,
      chunkIndex: request.chunk?.index,
      chunkLabel: request.chunk?.label,
      totalExpected: request.chunk?.totalExpected,
      status: HarvestChunkStatus.processing,
      recordCount: request.records.length,
      totalProcessed: 0,
      created: 0,
      updated: 0,
      deleted: 0,
      unchanged: 0,
      failed: 0,
      duplicate: false,
      submittedAt,
      responseSummary: this.buildEmptyCounters(),
    });

    const counters = this.buildCountersFromTrackedEvents(checkpointedEvents);
    try {
      const duplicateHarvestIds = this.getDuplicateHarvestIds(request.records);
      const existingByHarvestId = writePolicyError
        ? new Map<string, AnyRecord[]>()
        : await this.findExistingTrackedHarvestRecordsBatch(
            brandId,
            request.records.map(record => String(record.harvestId ?? '').trim()),
            recordTypeName
          );
      const context: ProcessingContext = {
        duplicateHarvestIds,
        existingByHarvestId,
        writePolicyError,
        events: [],
      };
      for (let index = checkpointedEvents.length; index < request.records.length; index++) {
        const snapshot = request.records[index];
        const original = this.originals[index];
        const record = isDeepStrictEqual(original, snapshot) ? original : snapshot;
        const processed = await this.input.processTrackedRecord(
          brand,
          recordTypeModel,
          run,
          createdChunk,
          record,
          user,
          saveContext,
          context
        );
        try {
          await this.persistTrackedEvents(context.events);
        } catch (error) {
          context.events = [];
          if (processed.rollback) {
            try {
              await processed.rollback();
            } catch (rollbackError) {
              throw new Error(
                `Failed to persist tracked harvest events: ${this.asError(error).message}. ` +
                  `Record rollback also failed: ${this.asError(rollbackError).message}`
              );
            }
          }
          throw error;
        }
        context.events = [];
        this.incrementCounters(counters, processed.response.outcome as HarvestOutcome);
        await this.checkpointChunkProgress(createdChunk.id, request.records.length, counters);
      }

      const completedAt = this.nowIso();
      const chunkUpdates: Partial<HarvestRunChunkRow> = {
        status: HarvestChunkStatus.processed,
        recordCount: request.records.length,
        ...counters,
        completedAt,
        responseSummary: { ...counters },
      };

      const updatedChunk = await this.repository.chunks.reviseAttempt(createdChunk.id!, chunkUpdates);
      const updatedRun = await this.operations.updateRunAfterChunk(
        run,
        counters,
        Boolean(request.finalChunk),
        completedAt,
        this.repository
      );
      return {
        run: toRunModel(updatedRun),
        chunk: toChunkModel(updatedChunk ?? { ...createdChunk, ...chunkUpdates }),
      };
    } catch (error) {
      await this.repository.chunks.reviseAttempt(createdChunk.id!, {
        status: HarvestChunkStatus.failed,
        recordCount: request.records.length,
        ...counters,
        completedAt: this.nowIso(),
        errorMessage: this.asError(error).message,
        responseSummary: { ...counters },
      });
      throw error;
    }
  }
}
