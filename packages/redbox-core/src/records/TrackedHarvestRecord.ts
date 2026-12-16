import * as _ from 'lodash';
import { isDeepStrictEqual } from 'node:util';
import type { HarvestRunsConfig } from '../config/harvestRuns.config';
import { isRecordSchemaEnabled, type RecordSchemaConfig } from '../config/recordSchema.config';
import type { HarvestTrackedRecordRequest, HarvestTrackedRecordResponse } from '../HarvestRunService';
import type { BrandingModel } from '../model/storage/BrandingModel';
import { HarvestOperation, HarvestOutcome } from '../model/storage/HarvestRunModel';
import type { RecordModel } from '../model/storage/RecordModel';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import type { UserModel } from '../model/storage/UserModel';
import type { HarvestRunRow, HarvestChunkRow, HarvestEventRow } from '../persistence/harvest/HarvestRepositories';
import {
  createRecordSaveContext,
  type RecordSaveContext,
  type RecordSaveOperation,
  type RecordSaveResponse,
} from '../RecordSaveResponse';
import type { RecordsService } from '../RecordsService';
import { trackedCreateRollbackContext } from '../services/tracked-harvest-rollback';

type Records = Pick<
  RecordsService,
  'create' | 'getMeta' | 'updateMetaInternal' | 'delete' | 'restoreRecord' | 'hasEditAccess'
>;
type Run = Pick<HarvestRunRow, 'id' | 'brandId' | 'sourceRunId' | 'recordType'>;
type Chunk = Pick<HarvestChunkRow, 'id'>;
type HarvestRecordEventCreateInput = Omit<HarvestEventRow, 'id'>;
type AnyRecord = Record<string, unknown>;
const staleRevisionCode = 'record-revision-stale';
type TrackedOperation = HarvestOperation | 'invalid';
type TrackedUpdateStrategy = 'replace' | 'merge' | 'ignoreIfExists';
export type ProcessingContext = {
  existingByHarvestId: Map<string, AnyRecord[]>;
  duplicateHarvestIds: Set<string>;
  writePolicyError?: string;
  events: HarvestRecordEventCreateInput[];
};
export type ProcessTrackedRecordResult = {
  response: HarvestTrackedRecordResponse;
  rollback?: () => Promise<void>;
};

export class TrackedHarvestRecord {
  constructor(
    private readonly input: {
      records: Records;
      config: { recordSchema?: Pick<RecordSchemaConfig, 'enabled'>; harvestRuns?: Partial<HarvestRunsConfig> };
      /** Host submissions retain service authorization and the original five-argument delete. */
      mode?: 'host';
    }
  ) {}

  private asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  private resolveBrandId(brand: BrandingModel | string): string {
    if (typeof brand === 'string') {
      return brand.trim();
    }
    return String(brand?.id ?? brand?.name ?? '').trim();
  }

  private recordSaveContext(context: RecordSaveContext | undefined, operation: RecordSaveOperation): RecordSaveContext {
    if (context === undefined) {
      return createRecordSaveContext({ operation });
    }
    return createRecordSaveContext({
      requestId: context.requestId,
      routeFamily: context.routeFamily,
      operation,
      portal: context.portal,
      targetStep: context.targetStep,
      validationOperation: context.validationOperation,
      validationRequestParameters: context.validationRequestParameters,
      validationRuntimeContext: context.validationRuntimeContext,
      validationBypass: context.validationBypass,
      recordSchemaIfMatch: context.ifMatch,
    });
  }

  private normalizeTrackedOperation(value: unknown): TrackedOperation {
    switch (String(value ?? HarvestOperation.upsert).trim()) {
      case HarvestOperation.create:
        return HarvestOperation.create;
      case HarvestOperation.update:
        return HarvestOperation.update;
      case HarvestOperation.upsert:
        return HarvestOperation.upsert;
      case HarvestOperation.delete:
        return HarvestOperation.delete;
      default:
        return 'invalid';
    }
  }

  private normalizeTrackedUpdateStrategy(value: unknown): TrackedUpdateStrategy {
    switch (String(value ?? 'replace').trim()) {
      case 'merge':
        return 'merge';
      case 'ignoreIfExists':
        return 'ignoreIfExists';
      default:
        return 'replace';
    }
  }

  private normalizeMetadata(recordRequest: AnyRecord | undefined): AnyRecord {
    if (!_.isPlainObject(recordRequest)) return {};
    const metadata = recordRequest?.metadata;
    if (_.isPlainObject(metadata)) {
      return metadata as AnyRecord;
    }
    return recordRequest ?? {};
  }

  private revisionConflictCode(response: RecordSaveResponse): typeof staleRevisionCode | undefined {
    if (
      response.problems?.some(
        problem => problem.kind === 'conflict' && problem.issues.some(issue => issue.code === staleRevisionCode)
      )
    )
      return staleRevisionCode;
    return undefined;
  }

  private buildTrackedFailureResponse(
    harvestId: string,
    operation: HarvestOperation | string,
    message: string,
    details = '',
    oid = ''
  ): HarvestTrackedRecordResponse {
    return {
      harvestId,
      oid,
      operation: String(operation),
      outcome: HarvestOutcome.failed,
      status: false,
      message,
      details,
    };
  }

  private async createTrackedRecord(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    metadata: AnyRecord,
    harvestId: string,
    user: UserModel,
    context: RecordSaveContext | undefined
  ): Promise<ProcessTrackedRecordResult> {
    const request: AnyRecord = {
      harvestId,
      metadata,
    };

    try {
      const records = this.input.records;
      const response = await records.create(
        brand,
        request,
        recordTypeModel,
        user,
        true,
        true,
        undefined,
        this.recordSaveContext(context, 'create')
      );
      if (response.wasPersisted()) {
        const oid = String(response.oid ?? '');
        // Bind authority before the provider can reuse its response. Missing facts
        // prevent compensation, but do not undo a successful persistence outcome.
        let rollbackContext: RecordSaveContext | Error;
        try {
          rollbackContext = trackedCreateRollbackContext(response, this.resolveBrandId(brand), harvestId);
        } catch (error) {
          rollbackContext = this.asError(error);
        }
        return {
          response: {
            harvestId,
            oid,
            operation: HarvestOperation.create,
            outcome: HarvestOutcome.created,
            status: true,
            message: String(response.message || response.outcome),
            details: '',
          },
          rollback: async () => {
            if (rollbackContext instanceof Error) throw rollbackContext;
            const result = await records.delete(oid, false, request, recordTypeModel, user, rollbackContext);
            if (!result.isSuccessful()) {
              throw new Error(String(result.message ?? `Failed to roll back created record ${oid}.`));
            }
          },
        };
      }

      return {
        response: this.buildTrackedFailureResponse(
          harvestId,
          HarvestOperation.create,
          String(response.message ?? 'Record creation failed'),
          typeof response.details === 'string' ? response.details : ''
        ),
      };
    } catch (error) {
      return {
        response: this.buildTrackedFailureResponse(harvestId, HarvestOperation.create, this.asError(error).message),
      };
    }
  }

  private async updateTrackedRecord(
    brand: BrandingModel,
    checkedRecords: Records | undefined,
    metadata: AnyRecord,
    capturedMetadata: AnyRecord,
    oid: string,
    user: UserModel,
    strategy: TrackedUpdateStrategy,
    context: RecordSaveContext | undefined
  ): Promise<{
    success: boolean;
    message: string;
    details: string;
    errorCode?: string;
    rollback?: () => Promise<void>;
  }> {
    try {
      const records = checkedRecords ?? this.input.records;
      const record: RecordModel = _.cloneDeep(await records.getMeta(oid));
      if (_.isEmpty(record)) {
        return {
          success: false,
          message: `Failed to update meta, cannot find existing record with oid: ${oid}`,
          details: '',
        };
      }

      // Keep the exact validation input unless the caller changed it during getMeta.
      if (!isDeepStrictEqual(metadata, capturedMetadata)) metadata = _.cloneDeep(capturedMetadata);
      const previousRecord = _.cloneDeep(record);
      // Tracked metadata no longer corresponds to the prior legacy source.
      // Keep the original signature in previousRecord for compensation.
      record['harvestSource'] = null;

      const sourceMetadata = metadata['sourceMetadata'];
      if (!_.isEmpty(sourceMetadata)) {
        (record['metaMetadata'] as unknown as AnyRecord)['sourceMetadata'] = `${sourceMetadata}`;
      }

      const response = await records.updateMetaInternal({
        actor: { kind: 'service', id: 'HarvestRunService.updateTrackedRecord' },
        authorization: { kind: checkedRecords ? 'record-edit' : 'service' },
        mutationClass: 'full-record',
        enforceWorkflowGuards: true,
        brand,
        oid,
        record,
        user,
        metadata,
        metadataMode: strategy === 'merge' ? 'merge' : 'replace',
        context: this.recordSaveContext(context, 'update'),
      });
      if (!response.wasPersisted()) {
        return {
          success: false,
          message: String(response.message ?? 'Failed to update meta'),
          details: typeof response.details === 'string' ? response.details : '',
          errorCode: this.revisionConflictCode(response),
        };
      }

      // A subsequent reload can already reflect a different writer.
      const revision = response.concurrency?.savedRevision;
      return {
        success: true,
        message: String(response.message || response.outcome),
        details: typeof response.details === 'string' ? response.details : '',
        rollback:
          revision === undefined
            ? undefined
            : () => this.rollbackUpdatedTrackedRecord(records, brand, oid, previousRecord, revision, user, context),
      };
    } catch (error) {
      return {
        success: false,
        message: this.asError(error).message,
        details: '',
      };
    }
  }

  private async rollbackUpdatedTrackedRecord(
    records: Records,
    brand: BrandingModel,
    oid: string,
    previousRecord: RecordModel,
    committedRevision: number,
    user: UserModel,
    context: RecordSaveContext | undefined
  ): Promise<void> {
    const rollbackCandidate = _.cloneDeep(previousRecord);
    rollbackCandidate.revision = committedRevision;
    const rollbackContext = isRecordSchemaEnabled(this.input.config.recordSchema)
      ? createRecordSaveContext({
          requestId: context?.requestId,
          routeFamily: 'internal',
          operation: 'update',
          validationBypass: {
            mode: 'bypass',
            reason: 'trusted-data-migration',
            actor: { kind: 'service', id: 'HarvestRunService.trackedEventCompensation' },
          },
        })
      : this.recordSaveContext(context, 'update');
    const response = await records.updateMetaInternal({
      actor: { kind: 'service', id: 'HarvestRunService.trackedEventCompensation' },
      authorization: { kind: 'service' },
      mutationClass: 'full-record',
      brand,
      oid,
      record: rollbackCandidate,
      user,
      triggerPreSaveTriggers: false,
      triggerPostSaveTriggers: false,
      context: rollbackContext,
    });
    if (!response.wasPersisted()) {
      throw new Error(String(response.message ?? `Failed to rollback updated record ${oid}.`));
    }
  }

  private async rollbackDeletedTrackedRecord(records: Records, oid: string, user: UserModel): Promise<void> {
    const response = await records.restoreRecord(oid, user);
    if (!response.isSuccessful()) {
      throw new Error(String(response.message ?? `Failed to rollback deleted record ${oid}.`));
    }
  }

  private captureRecordSnapshot(record: HarvestTrackedRecordRequest): Record<string, unknown> {
    const snapshot = {
      harvestId: String(record.harvestId ?? ''),
      operation: String(record.operation ?? HarvestOperation.upsert),
      updateStrategy: String(record.updateStrategy ?? 'replace'),
      reason: record.reason,
      recordRequest: _.isPlainObject(record.recordRequest) ? record.recordRequest : undefined,
    };
    const serialized = JSON.stringify(snapshot);
    const limit = Number.parseInt(String(this.input.config.harvestRuns?.failedSnapshotMaxBytes), 10);
    const maxBytes = Number.isInteger(limit) && limit > 0 ? limit : 32 * 1024;
    const sizeBytes = Buffer.byteLength(serialized, 'utf8');
    if (sizeBytes <= maxBytes) {
      // Match the JSON stored by Waterline, including nested optional-field omission.
      return JSON.parse(serialized);
    }
    // Buffer.write stops before a partial UTF-8 character.
    const preview = Buffer.alloc(maxBytes);
    const written = preview.write(serialized, 'utf8');
    return { truncated: true, sizeBytes, preview: preview.toString('utf8', 0, written) };
  }

  private buildTrackedEvent(
    run: Run,
    chunk: Chunk,
    recordTypeName: string,
    request: HarvestTrackedRecordRequest,
    response: HarvestTrackedRecordResponse,
    errorCode?: string
  ): HarvestRecordEventCreateInput {
    return {
      runId: String(run.id ?? ''),
      chunkId: String(chunk.id ?? ''),
      brandId: String(run.brandId ?? ''),
      recordType: recordTypeName,
      sourceRunId: String(run.sourceRunId ?? ''),
      harvestId: response.harvestId,
      oid: response.oid || undefined,
      operation: response.operation,
      outcome: response.outcome,
      status: response.status,
      message: response.message || undefined,
      details: response.details || undefined,
      errorCode: response.errorCode ?? errorCode,
      recordSnapshot: response.status ? undefined : this.captureRecordSnapshot(request),
      createdAt: new Date().toISOString(),
    };
  }

  public async processTrackedRecord(
    brand: BrandingModel,
    recordTypeModel: RecordTypeModel,
    run: Run,
    chunk: Chunk,
    request: HarvestTrackedRecordRequest,
    user: UserModel,
    saveContext: RecordSaveContext | undefined,
    context: ProcessingContext
  ): Promise<ProcessTrackedRecordResult> {
    // A failed asynchronous write must describe the request that was attempted.
    const eventRequest = _.cloneDeep(request);
    const operation = this.normalizeTrackedOperation(request.operation);
    const harvestId = String(request.harvestId ?? '').trim();
    const finish = (result: ProcessTrackedRecordResult, failureCode?: string) => {
      const { response } = result;
      context.events.push(
        this.buildTrackedEvent(
          run,
          chunk,
          String(run.recordType ?? ''),
          eventRequest,
          response,
          response.status ? undefined : failureCode
        )
      );
      return result;
    };
    const fail = (code: string, message: string, oid = '') => {
      const action = !harvestId
        ? HarvestOperation.upsert
        : operation === 'invalid'
          ? String(request.operation ?? '')
          : operation;
      return finish({ response: this.buildTrackedFailureResponse(harvestId, action, message, '', oid) }, code);
    };

    if (!harvestId) return fail('missing-harvest-id', 'HarvestId was not specified');
    if (operation === 'invalid') return fail('invalid-operation', 'Invalid record operation supplied.');
    if (context.writePolicyError) return fail('form-write-policy-unsupported', context.writePolicyError);
    if (context.duplicateHarvestIds.has(harvestId)) {
      return fail('duplicate-harvest-id-in-chunk', `HarvestId ${harvestId} appears more than once in this chunk.`);
    }
    const matches = context.existingByHarvestId.get(harvestId) ?? [];
    if (matches.length > 1) {
      return fail('duplicate-harvest-id', `Multiple records were found for harvestId ${harvestId}.`);
    }

    const existing = matches[0];
    const external =
      this.input.mode !== 'host' && (saveContext?.routeFamily === 'api' || saveContext?.routeFamily === 'browser');
    let checkedRecords: Records | undefined;
    if (existing && external) {
      if (_.get(existing, 'metaMetadata.brandId') !== this.resolveBrandId(brand)) {
        return fail('access-denied', 'Access Denied');
      }
      checkedRecords = this.input.records;
      const roles = (user.roles ?? []).map(role => ({ ...role }));
      if (!checkedRecords.hasEditAccess(brand, user, roles, existing)) {
        return fail('access-denied', 'Access Denied');
      }
    }

    const metadata = this.normalizeMetadata(request.recordRequest);
    if (!existing) {
      if (operation === HarvestOperation.update || operation === HarvestOperation.delete) {
        return fail('missing-record', `No record was found for harvestId ${harvestId}.`);
      }
      const result = await this.createTrackedRecord(brand, recordTypeModel, metadata, harvestId, user, saveContext);
      result.response.operation = operation;
      return finish(result, 'create-failed');
    }

    const oid = String(existing.redboxOid ?? '');
    if (operation === HarvestOperation.create) {
      return fail('record-exists', `Record already exists for harvestId ${harvestId}.`, oid);
    }
    if (operation === HarvestOperation.delete) {
      try {
        const records = checkedRecords ?? this.input.records;
        const deleted =
          this.input.mode === 'host'
            ? await records.delete(oid, false, existing, recordTypeModel, user)
            : await records.delete(
                oid,
                false,
                existing,
                recordTypeModel,
                user,
                this.recordSaveContext(saveContext, 'delete')
              );
        const status = deleted.isSuccessful();
        return finish(
          {
            response: {
              harvestId,
              oid,
              operation,
              outcome: status ? HarvestOutcome.deleted : HarvestOutcome.failed,
              status,
              message: status ? 'Record deleted successfully' : String(deleted.message ?? 'Record deletion failed'),
              details: typeof deleted.details === 'string' ? deleted.details : '',
            },
            rollback: status && oid ? () => this.rollbackDeletedTrackedRecord(records, oid, user) : undefined,
          },
          'delete-failed'
        );
      } catch (error) {
        return fail('delete-failed', this.asError(error).message, oid);
      }
    }

    const strategy = this.normalizeTrackedUpdateStrategy(request.updateStrategy);
    const ignored = operation === HarvestOperation.upsert && strategy === 'ignoreIfExists';
    if (ignored || _.isEqual(metadata, existing.metadata ?? {})) {
      return finish({
        response: {
          harvestId,
          oid,
          operation,
          outcome: HarvestOutcome.unchanged,
          status: true,
          message: ignored
            ? `Record ignored as the record already exists. oid: ${oid}`
            : `Record metadata is unchanged, skipping update. oid: ${oid}`,
          details: '',
        },
      });
    }
    const updated = await this.updateTrackedRecord(
      brand,
      checkedRecords,
      metadata,
      this.normalizeMetadata(eventRequest.recordRequest),
      oid,
      user,
      strategy,
      saveContext
    );
    return finish(
      {
        response: {
          harvestId,
          oid,
          operation,
          outcome: updated.success ? HarvestOutcome.updated : HarvestOutcome.failed,
          status: updated.success,
          message: updated.message,
          details: updated.details,
          errorCode: updated.errorCode,
        },
        rollback: updated.rollback,
      },
      'update-failed'
    );
  }
}
