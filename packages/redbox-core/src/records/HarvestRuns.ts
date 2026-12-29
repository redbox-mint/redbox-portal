import { TrackedHarvestChunk } from './TrackedHarvestChunk';
import { TrackedHarvestRecord } from './TrackedHarvestRecord';
import type { HarvestRepositories } from '../persistence/harvest/HarvestRepositories';
import { HarvestHistory } from '../queries/HarvestHistory';
import _ from 'lodash';
import { createHash } from 'node:crypto';
import { firstValueFrom, Observable } from 'rxjs';

import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { RecordSchemaConfig } from '../config/recordSchema.config';
import type { Services as Workflow } from '../services/WorkflowStepsService';
import type { RecordsService as RecordsServiceContract } from '../RecordsService';
import {
  HarvestRunService as HarvestRunServiceContract,
  HarvestRunServiceError,
  type HarvestHistoryRetentionOptions,
  type HarvestHistoryRetentionResult,
  type HarvestTrackedChunkResponse,
} from '../HarvestRunService';
import { APIHarvestResponse } from '../model/APIHarvestResponse';
import { BrandingModel } from '../model/storage/BrandingModel';
import { RecordModel } from '../model/storage/RecordModel';
import { RecordTypeModel } from '../model/storage/RecordTypeModel';
import { UserModel } from '../model/storage/UserModel';
import type { HarvestHistoryRetentionConfig, HarvestRunsConfig } from '../config/harvestRuns.config';
import { snapshotHarvestRetention } from './HarvestRetention';
import { serializeRedboxCanonicalJsonV1 } from '../record-contract/canonical-json';
import { recordRoleNames } from '../reporting/authorization';
import { isRecordSchemaEnabled } from '../config/recordSchema.config';
import {
  createRecordSaveContext,
  isRecordSaveContext,
  type RecordSaveContext,
  type RecordSaveOperation,
  type RecordSaveResponse,
} from '../RecordSaveResponse';
import type { StorageService } from '../StorageService';

type AnyRecord = Record<string, unknown>;
type LegacyHarvestSource = {
  algorithm: 'redbox-legacy-harvest-source-v2';
  metadataHash: string;
  actorHash: string;
  mode: 'merge' | 'replace';
};
const staleRevisionCode = 'record-revision-stale';
type RecordTypeWithName = RecordTypeModel & { name?: string };

type SubmissionService = Pick<
  HarvestRunServiceContract,
  | 'getStatistics'
  | 'listRuns'
  | 'getRun'
  | 'runExists'
  | 'listRunChunks'
  | 'listRunEvents'
  | 'submitCompatibilityRecords'
  | 'submitLegacyRecords'
  | 'submitChunk'
  | 'pruneHistory'
  | 'pruneHistoryJob'
>;

export namespace Services {
  export class HarvestRunService implements SubmissionService {
    protected readonly logHeader = 'HarvestRunService::';
    public constructor(
      protected readonly input: {
        records: Pick<
          RecordsServiceContract,
          | 'getMeta'
          | 'updateMetaInternal'
          | 'create'
          | 'setWorkflowStepRelatedMetadata'
          | 'hasEditAccess'
          | 'delete'
          | 'restoreRecord'
        >;
        storage: Pick<StorageService, 'findHarvestRecords'>;
        workflows: Pick<Workflow.WorkflowSteps, 'get'>;
        repository: HarvestRepositories;
        config: { harvestRuns?: Partial<HarvestRunsConfig>; recordSchema?: RecordSchemaConfig };
        pruneHistory?: (
          config: HarvestHistoryRetentionConfig,
          options: HarvestHistoryRetentionOptions,
          heartbeat?: () => Promise<unknown>
        ) => Promise<HarvestHistoryRetentionResult>;
        log: ILogger;
      }
    ) {}
    protected get logger(): ILogger {
      return this.input.log;
    }
    public quiesce(): void {
      this.draining = true;
    }

    private draining = false;
    private readonly submissions = new Set<Promise<unknown>>();

    /** Stop admission and finish accepted submissions and maintenance before persistence closes. */
    public async drain(): Promise<void> {
      this.draining = true;
      await Promise.allSettled(this.submissions);
    }

    private acceptSubmission<T>(work: () => Promise<T>): Promise<T> {
      if (this.draining) return Promise.reject(new HarvestRunServiceError('Harvest submissions are draining.', 503));
      const pending = Promise.resolve().then(work);
      this.submissions.add(pending);
      void pending.then(
        () => this.submissions.delete(pending),
        () => this.submissions.delete(pending)
      );
      return pending;
    }

    public async pruneHistory(options: HarvestHistoryRetentionOptions = {}): Promise<HarvestHistoryRetentionResult> {
      return this.runHistoryRetention(options, result => result);
    }

    public async pruneHistoryJob(job?: { touch: () => Promise<unknown> }): Promise<void> {
      return this.runHistoryRetention(
        {},
        result => {
          this.logger.info(`${this.logHeader} History retention: ${JSON.stringify(result)}`);
        },
        job?.touch.bind(job)
      );
    }

    private async runHistoryRetention<T>(
      options: HarvestHistoryRetentionOptions,
      complete: (result: HarvestHistoryRetentionResult) => T,
      heartbeat?: () => Promise<unknown>
    ): Promise<T> {
      if (this.draining) throw new HarvestRunServiceError('Harvest submissions are draining.', 503);
      const provider = this.input.pruneHistory?.bind(this.input);
      if (!provider) throw new Error('Harvest history retention requires a pruneHistory provider.');
      const snapshot = snapshotHarvestRetention(this.input.config.harvestRuns?.retention, options);
      return this.acceptSubmission(async () => complete(await provider(snapshot.config, snapshot.options, heartbeat)));
    }

    private resolveBrandId(brand: BrandingModel | string): string {
      if (typeof brand === 'string') {
        return brand.trim();
      }
      return String(brand?.id ?? brand?.name ?? '').trim();
    }

    private resolveRecordTypeName(recordTypeModel: RecordTypeWithName | Partial<RecordTypeWithName>): string {
      return String((recordTypeModel as RecordTypeWithName | undefined)?.name ?? '').trim();
    }

    private harvestWritePolicyError(recordTypeModel: RecordTypeModel): string | undefined {
      if (recordTypeModel.definitionSettings?.enforceFormWritePolicy === true) {
        return 'Harvest is not supported for record types that enforce form write policy.';
      }
      return undefined;
    }

    private authoritativeHarvestContext(context: RecordSaveContext | undefined): RecordSaveContext | undefined {
      if (isRecordSaveContext(context)) return context;
      if (!isRecordSchemaEnabled(this.input.config.recordSchema)) {
        return undefined;
      }
      throw new HarvestRunServiceError('Harvest record saves require a context created by createRecordSaveContext().');
    }

    private recordSaveContext(
      context: RecordSaveContext | undefined,
      operation: RecordSaveOperation
    ): RecordSaveContext {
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

    private normalizeMetadata(recordRequest: AnyRecord | undefined): AnyRecord {
      const metadata = _.get(recordRequest, 'metadata');
      if (_.isPlainObject(metadata)) {
        return metadata as AnyRecord;
      }
      return (_.isPlainObject(recordRequest) ? recordRequest : {}) as AnyRecord;
    }

    private legacyHarvestSource(
      metadata: AnyRecord,
      merge: boolean,
      brand: BrandingModel,
      user: UserModel
    ): LegacyHarvestSource | undefined {
      try {
        // Field policy can retain a stored value based on the actor's effective roles in this brand.
        const userRoles = Array.isArray(user?.roles) ? user.roles.filter(role => typeof role?.id === 'string') : [];
        const roles = recordRoleNames(brand, userRoles).sort();
        const actor = { id: user?.id ?? '', username: user?.username ?? '', roles };
        return {
          algorithm: 'redbox-legacy-harvest-source-v2',
          metadataHash: createHash('sha256').update(serializeRedboxCanonicalJsonV1(metadata), 'utf8').digest('hex'),
          actorHash: createHash('sha256').update(serializeRedboxCanonicalJsonV1(actor), 'utf8').digest('hex'),
          mode: merge ? 'merge' : 'replace',
        };
      } catch {
        // Non-JSON internal callers retain the strict metadata comparison.
        // Never let a lossy serialization suppress a real source change.
        return undefined;
      }
    }
    private harvestStorage(): Pick<StorageService, 'findHarvestRecords'> {
      const storage = this.input.storage;
      if (!storage || typeof storage.findHarvestRecords !== 'function')
        throw new HarvestRunServiceError(
          'The configured storage service must implement findHarvestRecords for harvest enrichment. Port the storage hook before enabling harvest.'
        );
      return storage;
    }

    private canUseExistingRecord(
      brand: BrandingModel,
      user: UserModel,
      record: AnyRecord,
      context: RecordSaveContext | undefined
    ): boolean {
      if (context?.routeFamily !== 'api' && context?.routeFamily !== 'browser') return true;
      return (
        _.get(record, 'metaMetadata.brandId') === this.resolveBrandId(brand) &&
        this.input.records.hasEditAccess(
          brand,
          user,
          (user.roles ?? []).map(role => ({ ...role })),
          record as unknown as RecordModel
        )
      );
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

    private async legacyUpdateHarvestRecord(
      brand: BrandingModel,
      updateMode: string,
      body: AnyRecord,
      oid: string,
      harvestId: string,
      user: UserModel,
      context: RecordSaveContext | undefined,
      legacy = false
    ): Promise<APIHarvestResponse> {
      const shouldMerge = updateMode === 'merge';
      try {
        const record: RecordModel = _.cloneDeep(await this.input.records.getMeta(oid));
        if (_.isEmpty(record)) {
          return new APIHarvestResponse(
            harvestId,
            oid,
            false,
            `Failed to update meta, cannot find existing record with oid: ${oid}`
          );
        }

        const sourceMetadata = body?.['sourceMetadata'];
        if (!_.isEmpty(sourceMetadata)) {
          (record['metaMetadata'] as unknown as AnyRecord)['sourceMetadata'] = `${sourceMetadata}`;
        }

        // The source signature must commit with the metadata, never as a
        // separate write. A failed save must not alter a cached snapshot.
        // Omitted fields are restored by the save merge. Explicit null
        // invalidates a prior legacy source after a compatibility write.
        // The raw delta can change while getMeta is pending. Sign the value passed to the writer.
        record['harvestSource'] = legacy ? (this.legacyHarvestSource(body, shouldMerge, brand, user) ?? null) : null;

        const response = await this.input.records.updateMetaInternal({
          actor: { kind: 'service', id: 'HarvestRunService.legacyUpdateHarvestRecord' },
          authorization: {
            kind: context?.routeFamily === 'api' || context?.routeFamily === 'browser' ? 'record-edit' : 'service',
          },
          mutationClass: 'full-record',
          enforceWorkflowGuards: true,
          brand,
          oid,
          record,
          user,
          metadata: body,
          metadataMode: shouldMerge ? 'merge' : 'replace',
          context: this.recordSaveContext(context, 'update'),
        });
        if (!response.wasPersisted()) {
          const result = new APIHarvestResponse(
            harvestId,
            oid,
            false,
            `Record update was not fully completed: ${response.outcome}`
          );
          const errorCode = this.revisionConflictCode(response);
          if (errorCode) result.errorCode = errorCode;
          return result;
        }
        return new APIHarvestResponse(harvestId, oid, true, String(response.message || response.outcome));
      } catch (error) {
        const result = new APIHarvestResponse(
          harvestId,
          oid,
          false,
          error instanceof Error ? error.message : 'Failed to update meta'
        );
        this.logger.error(`${this.logHeader} Failed to update harvest record ${oid}`, error);
        return result;
      }
    }

    private async legacyCreateHarvestRecord(
      brand: BrandingModel,
      recordTypeModel: RecordTypeModel,
      body: AnyRecord,
      harvestId: string,
      updateMode: string,
      user: UserModel,
      context: RecordSaveContext | undefined,
      harvestSource?: LegacyHarvestSource
    ): Promise<APIHarvestResponse> {
      const metadata = body?.['metadata'];
      const workflowStage = body?.['workflowStage'];
      const request: AnyRecord = {};
      if (updateMode !== 'create') {
        request['harvestId'] = harvestId;
      }

      request['metadata'] = metadata == null ? body : metadata;
      if (harvestSource) request['harvestSource'] = harvestSource;

      try {
        const response = await this.input.records.create(
          brand,
          request,
          recordTypeModel,
          user,
          true,
          true,
          undefined,
          this.recordSaveContext(context, 'create')
        );
        if (workflowStage) {
          try {
            const wfStep = await firstValueFrom(
              this.input.workflows.get(recordTypeModel, String(workflowStage)) as Observable<unknown>
            );
            this.input.records.setWorkflowStepRelatedMetadata(request, wfStep as AnyRecord);
          } catch (error) {
            this.logger.warn(`${this.logHeader} Failed to resolve workflow step ${String(workflowStage)}`, error);
          }
        }

        if (response.wasPersisted()) {
          return new APIHarvestResponse(harvestId, response.oid, true, String(response.message || response.outcome));
        }

        this.logger.error(`${this.logHeader} Record creation failed for harvestId ${harvestId}`);
        return new APIHarvestResponse(harvestId, '', false, 'Record creation failed');
      } catch (error) {
        this.logger.error(`${this.logHeader} Exception creating harvest record ${harvestId}`, error);
        return new APIHarvestResponse(harvestId, '', false, String(error));
      }
    }

    public async submitCompatibilityRecords(
      brand: BrandingModel,
      recordTypeModel: RecordTypeModel,
      body: Record<string, unknown> | undefined,
      updateMode: string,
      user: UserModel,
      context?: RecordSaveContext
    ): Promise<APIHarvestResponse[]> {
      return this.acceptSubmission(() =>
        this.submitRecords(brand, recordTypeModel, body, false, updateMode, user, context)
      );
    }

    public async submitLegacyRecords(
      brand: BrandingModel,
      recordTypeModel: RecordTypeModel,
      body: Record<string, unknown> | undefined,
      merge: boolean,
      user: UserModel,
      context?: RecordSaveContext
    ): Promise<APIHarvestResponse[]> {
      return this.acceptSubmission(() =>
        this.submitRecords(brand, recordTypeModel, body, true, merge ? 'merge' : 'update', user, context)
      );
    }

    private async submitRecords(
      brand: BrandingModel,
      recordTypeModel: RecordTypeModel,
      body: AnyRecord | undefined,
      legacy: boolean,
      updateMode: string,
      user: UserModel,
      context?: RecordSaveContext
    ): Promise<APIHarvestResponse[]> {
      if (body == null || _.isEmpty(body.records)) {
        throw new HarvestRunServiceError('Invalid request body', 400);
      }
      const saveContext = this.authoritativeHarvestContext(context);
      const recordType = this.resolveRecordTypeName(recordTypeModel);
      const policyError = this.harvestWritePolicyError(recordTypeModel);
      const responses: APIHarvestResponse[] = [];

      for (const record of body.records as AnyRecord[]) {
        const harvestId = String(record[legacy ? 'harvest_id' : 'harvestId'] ?? '');
        if (!harvestId || policyError) {
          responses.push(
            new APIHarvestResponse(harvestId, '', false, harvestId ? policyError : 'HarvestId was not specified')
          );
          continue;
        }
        const raw = legacy ? record.metadata : record.recordRequest;
        const request = (_.isPlainObject(raw) ? raw : {}) as AnyRecord;
        const metadata = legacy ? ((request.data ?? {}) as AnyRecord) : this.normalizeMetadata(request);
        const [existing] = await this.harvestStorage().findHarvestRecords!(
          [harvestId],
          recordType,
          this.resolveBrandId(brand)
        );
        if (existing && !this.canUseExistingRecord(brand, user, existing, saveContext)) {
          responses.push(new APIHarvestResponse(harvestId, '', false, 'Access Denied'));
          continue;
        }
        const source = legacy ? this.legacyHarvestSource(metadata, updateMode === 'merge', brand, user) : undefined;
        if (!existing || updateMode === 'create') {
          responses.push(
            await this.legacyCreateHarvestRecord(
              brand,
              recordTypeModel,
              legacy ? { metadata, workflowStage: metadata.workflowStage } : request,
              harvestId,
              updateMode,
              user,
              saveContext,
              source
            )
          );
          continue;
        }

        const oid = String(existing.redboxOid ?? '');
        if (updateMode === 'ignore') {
          responses.push(
            new APIHarvestResponse(harvestId, oid, true, `Record ignored as the record already exists. oid: ${oid}`)
          );
          continue;
        }
        // Templates can enrich the stored metadata. Either snapshot can identify a replay.
        if (_.isEqual(metadata, existing.metadata ?? {}) || (source && _.isEqual(source, existing.harvestSource))) {
          const message = legacy
            ? `skip update of harvestId ${harvestId} oid ${oid} metadata sent is equal to metadata in existing record`
            : `Record metadata is unchanged, skipping update. oid: ${oid}`;
          responses.push(new APIHarvestResponse(harvestId, oid, true, message));
          continue;
        }
        responses.push(
          await this.legacyUpdateHarvestRecord(
            brand,
            updateMode,
            legacy ? metadata : ((request.metadata ?? {}) as AnyRecord),
            oid,
            harvestId,
            user,
            saveContext,
            legacy
          )
        );
      }
      return responses;
    }

    public async submitChunk(
      submittedBrand: BrandingModel,
      submittedType: RecordTypeModel,
      requestBody: Record<string, unknown> | undefined,
      submittedUser: UserModel,
      context?: RecordSaveContext
    ): Promise<HarvestTrackedChunkResponse> {
      if (this.draining) throw new HarvestRunServiceError('Harvest submissions are draining.', 503);
      const { brand, recordTypeModel, user } = TrackedHarvestChunk.captureModels(
        submittedBrand,
        submittedType,
        submittedUser
      );
      const input = this.input;
      const processor = new TrackedHarvestRecord({
        get records() {
          return input.records;
        },
        config: input.config,
      });
      const submission = new TrackedHarvestChunk(
        {
          brandId: this.resolveBrandId(brand),
          recordTypeName: this.resolveRecordTypeName(recordTypeModel),
          writePolicyError: this.harvestWritePolicyError(recordTypeModel),
          saveContext: () => this.authoritativeHarvestContext(context),
          storage: () => this.harvestStorage(),
          repository: () => this.input.repository,
          config: this.input.config.harvestRuns,
          processTrackedRecord: (...args) => processor.processTrackedRecord(...args),
        },
        requestBody
      );
      return this.acceptSubmission(() => submission.submit(brand, recordTypeModel, user));
    }

    private history(): HarvestHistory {
      // Resolve storage after validation and share it only within this invocation.
      const repositories = _.once(() => this.input.repository);
      const service = this;
      return new HarvestHistory(
        {
          get runs() { return repositories().runs; },
          get chunks() { return repositories().chunks; },
          get events() { return repositories().events; },
        },
        {
          get listRunChunks() {
            const read = service.listRunChunks;
            return read === HarvestRunService.prototype.listRunChunks ? undefined : read.bind(service);
          },
          get listRunEvents() {
            const read = service.listRunEvents;
            return read === HarvestRunService.prototype.listRunEvents ? undefined : read.bind(service);
          },
        }
      );
    }

    public getStatistics(...args: Parameters<HarvestHistory['getStatistics']>) {
      return this.history().getStatistics(...args);
    }

    public listRuns(...args: Parameters<HarvestHistory['listRuns']>) {
      return this.history().listRuns(...args);
    }

    public getRun(...args: Parameters<HarvestHistory['getRun']>) {
      return this.history().getRun(...args);
    }

    public runExists(...args: Parameters<HarvestHistory['runExists']>) {
      return this.history().runExists(...args);
    }

    public listRunChunks(...args: Parameters<HarvestHistory['listRunChunks']>) {
      return this.history().listRunChunks(...args);
    }

    public listRunEvents(...args: Parameters<HarvestHistory['listRunEvents']>) {
      return this.history().listRunEvents(...args);
    }
  }
}
