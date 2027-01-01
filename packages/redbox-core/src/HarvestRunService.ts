import type { APIHarvestResponse, BrandingModel, RecordTypeModel, UserModel } from './model/index.js';
import type {
  HarvestRunChunksQuery,
  HarvestRunChunksResult,
  HarvestRunDetailResult,
  HarvestRunEventsQuery,
  HarvestRunEventsResult,
  HarvestRunListQuery,
  HarvestRunListResult,
  HarvestRunStatistics,
  HarvestRunChunkModel,
  HarvestRunModel,
} from './model/storage/HarvestRunModel.js';
import type {
  HarvestHistoryRetentionOptions,
  HarvestHistoryRetentionResult,
} from './persistence/harvest/HarvestHistory.js';
export type {
  HarvestHistoryRetentionOptions,
  HarvestHistoryRetentionResult,
} from './persistence/harvest/HarvestHistory.js';
import type { RecordSaveContext } from './RecordSaveResponse.js';

export type HarvestTrackedChunkRequest = {
  sourceRunId: string;
  sourceName: string;
  sourceUri?: string;
  finalChunk?: boolean;
  chunk?: {
    index?: number;
    label?: string;
    totalExpected?: number;
  };
  records: HarvestTrackedRecordRequest[];
};

export type HarvestTrackedRecordRequest = {
  harvestId: string;
  operation?: string;
  updateStrategy?: string;
  reason?: string;
  recordRequest?: Record<string, unknown>;
};

export type HarvestTrackedRecordResponse = {
  harvestId: string;
  oid: string;
  operation: string;
  outcome: string;
  status: boolean;
  message: string;
  details: string;
  errorCode?: string;
};

export type HarvestTrackedChunkResponse = {
  run: HarvestRunModel;
  chunk: HarvestRunChunkModel;
  records?: HarvestTrackedRecordResponse[];
};

export class HarvestRunServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'HarvestRunServiceError';
    this.statusCode = statusCode;
  }
}

export interface HarvestRunService {
  pruneHistory(options?: HarvestHistoryRetentionOptions): Promise<HarvestHistoryRetentionResult>;
  pruneHistoryJob(job?: { touch: () => Promise<unknown> }): Promise<void>;
  submitCompatibilityRecords(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    body: Record<string, unknown> | undefined,
    updateMode: string,
    user: UserModel,
    context?: RecordSaveContext
  ): Promise<APIHarvestResponse[]>;
  submitLegacyRecords(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    body: Record<string, unknown> | undefined,
    merge: boolean,
    user: UserModel,
    context?: RecordSaveContext
  ): Promise<APIHarvestResponse[]>;
  submitChunk(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    request: Record<string, unknown> | undefined,
    user: UserModel,
    context?: RecordSaveContext
  ): Promise<HarvestTrackedChunkResponse>;
  getStatistics(brand: BrandingModel): Promise<HarvestRunStatistics>;
  listRuns(brand: BrandingModel, params: Partial<HarvestRunListQuery>): Promise<HarvestRunListResult>;
  getRun(brand: BrandingModel, runId: string): Promise<HarvestRunDetailResult | null>;
  runExists(brand: BrandingModel, runId: string): Promise<boolean>;
  listRunChunks(
    brand: BrandingModel,
    runId: string,
    params: Partial<HarvestRunChunksQuery>
  ): Promise<HarvestRunChunksResult>;
  listRunEvents(
    brand: BrandingModel,
    runId: string,
    params: Partial<HarvestRunEventsQuery>
  ): Promise<HarvestRunEventsResult>;
}
