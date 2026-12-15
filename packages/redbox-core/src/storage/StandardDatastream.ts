import type { ILogger } from '@researchdatabox/sails-ng-common';
import { DatastreamRequestContext, DatastreamService } from '../DatastreamService';
import { DatastreamServiceResponse } from '../DatastreamServiceResponse';
import { Datastream } from '../Datastream';
import { Observable, of } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import * as _ from 'lodash';
import { Readable } from 'node:stream';
import type { Services as StorageManagerServices } from './StorageManager';
import type { AttachmentMetadataAttributes } from '../persistence/rows';
import type {
  AttachmentMetadataInput,
  AttachmentMetadataServiceContract as AttachmentMetadataService,
} from '../persistence/storage/StorageRepositories';
import { normalizeAttachmentStagingFileId } from '../AttachmentStagingIdentity';
import { TusStorageManagerDataStore } from './TusStorageManagerDataStore';

type IDisk = StorageManagerServices.IDisk;
type AttachmentAccessAction = 'access' | 'download' | 'list' | 'upload' | 'remove';
type PrimaryObjectCheck = {
  available: boolean;
  via: 'exists' | 'metadata' | 'missing';
};
type TusPartPrefixSelection = {
  partKeys: string[];
  contentLength: number;
  signature: string[];
};

type RecordWithMetadata = {
  metaMetadata: { form: string; brandId?: string; attachmentFields?: string[] };
  metadata: Record<string, unknown>;
};

/**
 * StandardDatastreamService
 *
 * Implements the DatastreamService interface using Flydrive v2 disks
 * managed by this.input.disks. Files are read from the staging disk
 * and written to the primary disk under the configured key prefix.
 */
export namespace Services {
  export class StandardDatastream implements DatastreamService {
    private readonly promotionGuards: Map<string, Promise<boolean>> = new Map();

    protected logHeader: string = 'StandardDatastreamService::';
    public constructor(
      protected readonly input: {
        disks: Pick<StorageManagerServices.StorageManager, 'getMergedStorageConfig' | 'primaryDisk' | 'stagingDisk'>;
        forms: { getFormByName(name: string, editMode: boolean, brandingId?: string): Observable<unknown> };
        attachments?: AttachmentMetadataService;
        log: ILogger;
      }
    ) {}

    // The legacy host supplies its public service for nested hook dispatch.
    protected get host(): DatastreamService | undefined {
      return undefined;
    }

    protected get logger(): ILogger {
      return this.input.log;
    }

    /**
     * Build the storage key for a file under the configured prefix.
     */
    private normalizedKeyPrefix(): string {
      const storageConfig = this.input.disks.getMergedStorageConfig();
      const keyPrefix = storageConfig.keyPrefix ?? '';
      if (_.isEmpty(keyPrefix)) {
        return '';
      }
      return `${keyPrefix.replace(/\/+$/, '')}/`;
    }

    /**
     * Build the storage key for a file under the configured prefix.
     */
    private storageKey(oid: string, fileId: string): string {
      return `${this.normalizedKeyPrefix()}${oid}/${fileId}`;
    }

    private fileIdFromStorageKey(key: string): string {
      return key.split('/').filter(Boolean).pop() ?? key;
    }

    private attachmentMetadataService(): AttachmentMetadataService | undefined {
      return this.input.attachments;
    }

    private requestUsername(requestContext?: DatastreamRequestContext): string | undefined {
      const username = String(requestContext?.username ?? '').trim();
      return username || undefined;
    }

    private safeToISOString(value: unknown): string | undefined {
      if (value === null || value === undefined) {
        return undefined;
      }

      if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
      }

      const valueWithToISOString = value as { toISOString?: () => string };
      if (typeof valueWithToISOString.toISOString === 'function') {
        try {
          return valueWithToISOString.toISOString();
        } catch {
          return undefined;
        }
      }

      const normalizedDate = new Date(value as string | number | Date);
      return Number.isNaN(normalizedDate.getTime()) ? undefined : normalizedDate.toISOString();
    }

    private metadataToListEntry(row: AttachmentMetadataAttributes): Record<string, unknown> {
      const normalizedLastModified = row.lastModified
        ? new Date(row.lastModified as string | number | Date)
        : undefined;
      return this.datastreamListEntry(row.storageKey, {
        contentType: row.contentType,
        contentLength: row.contentLength,
        lastModified:
          normalizedLastModified && !Number.isNaN(normalizedLastModified.getTime())
            ? normalizedLastModified
            : row.lastModified,
        etag: row.etag,
        metadata: {
          fileId: row.fileId,
          name: row.filename ?? row.fileId,
          mimeType: row.mimeType ?? row.contentType,
          filename: row.filename,
          uploadedBy: row.uploadedBy,
          attachmentField: row.attachmentField,
          lastAccessedAt: row.lastAccessedAt,
          lastAccessedBy: row.lastAccessedBy,
          accessCount: row.accessCount,
        },
      });
    }

    private async buildMetadataRow(
      oid: string,
      fileId: string,
      storageKey: string,
      metadata?: Record<string, unknown>
    ): Promise<AttachmentMetadataInput> {
      const primaryDisk = this.input.disks.primaryDisk();
      const diskMetadata = await primaryDisk.getMetaData(storageKey);
      return {
        oid,
        fileId,
        storageKey,
        attachmentId: typeof metadata?.attachmentId === 'string' ? metadata.attachmentId : undefined,
        operation: metadata?.operation === 'finalize' ? 'finalize' : 'add',
        mutationState: metadata?.mutationState === 'pending' ? 'pending' : 'applied',
        generation: typeof metadata?.generation === 'string' ? metadata.generation : undefined,
        contentType: diskMetadata.contentType,
        contentLength: diskMetadata.contentLength,
        etag: diskMetadata.etag,
        lastModified: this.safeToISOString(diskMetadata.lastModified),
        filename: typeof metadata?.name === 'string' ? metadata.name : undefined,
        mimeType: typeof metadata?.mimeType === 'string' ? metadata.mimeType : diskMetadata.contentType,
        uploadedBy: typeof metadata?.uploadedBy === 'string' ? metadata.uploadedBy : undefined,
        attachmentField: typeof metadata?.attachmentField === 'string' ? metadata.attachmentField : undefined,
      };
    }

    private async safelyUpsertMetadata(row: AttachmentMetadataInput): Promise<void> {
      const metadataService = this.attachmentMetadataService();
      if (!metadataService) {
        return;
      }
      try {
        await metadataService.upsert(row);
      } catch (_err) {
        this.logger.error(`${this.logHeader} metadata upsert failed for ${row.storageKey}`);
      }
    }

    private async safelyDeleteMetadata(storageKey: string): Promise<void> {
      const metadataService = this.attachmentMetadataService();
      if (!metadataService) {
        return;
      }
      try {
        await metadataService.deleteByStorageKey(storageKey);
      } catch (_err) {
        this.logger.error(`${this.logHeader} metadata delete failed for ${storageKey}`);
      }
    }

    private async safelyRecordAccess(event: {
      oid: string;
      brandId?: string;
      fileId?: string;
      storageKey?: string;
      action: AttachmentAccessAction;
      accessedBy?: string;
      itemCount?: number;
    }): Promise<void> {
      const metadataService = this.attachmentMetadataService();
      if (!metadataService) {
        return;
      }
      try {
        await metadataService.recordAccess(event);
      } catch (_err) {
        this.logger.error(`${this.logHeader} access audit failed for ${event.action} ${event.storageKey ?? event.oid}`);
      }
    }

    private async backfillMetadataFromDisk(
      oid: string,
      fileEntries: Array<{ key: string; fileObj: Record<string, unknown> }>
    ): Promise<Record<string, { row: AttachmentMetadataInput; details: Record<string, unknown> }>> {
      const primaryDisk = this.input.disks.primaryDisk();
      const results: PromiseSettledResult<AttachmentMetadataInput>[] = [];
      const detailsByKey: Record<string, Record<string, unknown>> = {};
      const metadataBatchSize = 10;
      for (let index = 0; index < fileEntries.length; index += metadataBatchSize) {
        const batch = fileEntries.slice(index, index + metadataBatchSize);
        const batchResults = await Promise.allSettled(
          batch.map(async ({ key }) => {
            const meta = await primaryDisk.getMetaData(key);
            const fileId = this.fileIdFromStorageKey(key);
            const row: AttachmentMetadataInput = {
              oid,
              fileId,
              storageKey: key,
              contentType: meta.contentType,
              contentLength: meta.contentLength,
              etag: meta.etag,
              lastModified: this.safeToISOString(meta.lastModified),
            };
            detailsByKey[key] = {
              contentType: meta.contentType,
              contentLength: meta.contentLength,
              etag: meta.etag,
              lastModified: meta.lastModified,
            };
            await this.safelyUpsertMetadata(row);
            return row;
          })
        );
        results.push(...batchResults);
      }

      const byKey: Record<string, { row: AttachmentMetadataInput; details: Record<string, unknown> }> = {};
      results.forEach(result => {
        if (result.status === 'fulfilled') {
          byKey[result.value.storageKey] = {
            row: result.value,
            details: detailsByKey[result.value.storageKey] ?? {},
          };
        }
      });
      return byKey;
    }

    private datastreamListEntry(key: string, details: Record<string, unknown> = {}): Record<string, unknown> {
      const fileId = this.fileIdFromStorageKey(key);
      return {
        filename: key,
        ...details,
        metadata: {
          fileId,
          name: fileId,
          ...((details['metadata'] as Record<string, unknown> | undefined) ?? {}),
        },
      };
    }

    private isStorageNotFoundError(err: unknown, depth = 0): boolean {
      if (!err || typeof err !== 'object') {
        return false;
      }

      const storageError = err as {
        code?: string;
        name?: string;
        status?: number;
        statusCode?: number;
        $metadata?: { httpStatusCode?: number };
        message?: string;
        cause?: unknown;
      };
      // Flydrive assigns 500 even when the underlying driver reports ENOENT.
      // Its message embeds the requested key and cannot establish absence.
      if (
        storageError.code === 'E_CANNOT_GET_METADATA' ||
        storageError.code === 'E_CANNOT_DELETE_FILE' ||
        storageError.code === 'E_CANNOT_DELETE_DIRECTORY'
      ) {
        return depth < 5 && this.isStorageNotFoundError(storageError.cause, depth + 1);
      }
      const status = storageError.$metadata?.httpStatusCode ?? storageError.statusCode ?? storageError.status;
      if (status !== undefined) return status === 404;
      if (
        [storageError.code, storageError.name].some(
          value =>
            typeof value === 'string' && /^(enoent|nosuchkey|notfound|notfounderror|notfoundexception)$/i.test(value)
        )
      ) {
        return true;
      }
      // Retain standalone errors from legacy disk adapters.
      if (storageError.cause) return depth < 5 && this.isStorageNotFoundError(storageError.cause, depth + 1);
      return (
        !!this.host && !storageError.code && /^(file not found|not found|enoent)$/i.test(storageError.message ?? '')
      );
    }

    private isStorageAlreadyExistsError(err: unknown): boolean {
      if (!err || typeof err !== 'object') {
        return false;
      }

      const storageError = err as {
        code?: string;
        status?: number;
        statusCode?: number;
        message?: string;
      };
      const message = storageError.message?.toLowerCase() ?? '';

      return (
        storageError.code === 'EEXIST' ||
        storageError.status === 409 ||
        storageError.statusCode === 409 ||
        message === 'already exists' ||
        message === 'eexist'
      );
    }

    private async checkPrimaryObject(primaryDisk: IDisk, destKey: string): Promise<PrimaryObjectCheck> {
      if (await primaryDisk.exists(destKey)) {
        return { available: true, via: 'exists' };
      }

      try {
        await primaryDisk.getMetaData(destKey);
        return { available: true, via: 'metadata' };
      } catch (err) {
        // This is only a primary-availability probe. A missing object is expected
        // before staging/TUS promotion; callers decide whether absence is fatal
        // after checking staging and TUS parts.
        if (!this.isStorageNotFoundError(err)) {
          this.logger.warn(`${this.logHeader} primary object metadata check failed for ${destKey}`);
          throw err;
        }
        return {
          available: false,
          via: 'missing',
        };
      }
    }

    private async promoteFromStagingOnce(
      oid: string,
      fileId: string,
      destKey: string,
      primaryDisk: IDisk,
      requestContext?: DatastreamRequestContext
    ): Promise<boolean> {
      // Validate each caller before joining another actor's in-flight promotion.
      // Reads cannot bind pending-record uploads; only an authorized save may do so.
      const legacy = this.host && requestContext?.actorId === undefined && requestContext?.brandId === undefined;
      if (!legacy && (!requestContext?.actorId || !requestContext.brandId)) return false;
      const stagingDisk = this.input.disks.stagingDisk();
      let expectedSize: number | undefined;
      try {
        if (!legacy && requestContext) {
          expectedSize = await this.assertStagingOwnership(oid, fileId, stagingDisk, requestContext, false);
        }
      } catch (error) {
        // Another authorized reader can finish promotion and consume the tus
        // sidecars after our initial absence probe. Durable primary reads need
        // no staging adoption; never join an in-flight promotion on this path.
        if ((await this.checkPrimaryObject(primaryDisk, destKey)).available) return true;
        throw error;
      }
      const inFlightPromotion = this.promotionGuards.get(destKey);
      if (inFlightPromotion) {
        return inFlightPromotion;
      }

      const promotionPromise = this.promoteFromStaging(oid, fileId, destKey, stagingDisk, primaryDisk, expectedSize);
      this.promotionGuards.set(destKey, promotionPromise);

      try {
        return await promotionPromise;
      } finally {
        if (this.promotionGuards.get(destKey) === promotionPromise) {
          this.promotionGuards.delete(destKey);
        }
      }
    }

    private async promoteFromStaging(
      oid: string,
      fileId: string,
      destKey: string,
      stagingDisk: IDisk,
      primaryDisk: IDisk,
      expectedSize?: number
    ): Promise<boolean> {
      const primaryCheck = await this.checkPrimaryObject(primaryDisk, destKey);
      if (primaryCheck.available) {
        this.logger.verbose(
          `${this.logHeader} promoteFromStaging() -> Already present: ${destKey} via ${primaryCheck.via}`
        );
        return true;
      }

      const existsInStaging = await stagingDisk.exists(fileId);
      if (!existsInStaging) {
        return (
          (await this.promoteTusPartsFromStaging(stagingDisk, primaryDisk, fileId, destKey, expectedSize)) ||
          (await this.checkPrimaryObject(primaryDisk, destKey)).available
        );
      }

      const metadata = await stagingDisk.getMetaData(fileId);
      this.checkStagedLength(metadata.contentLength, expectedSize);
      const readable = await stagingDisk.getStream(fileId);

      try {
        await this.putStagedObject(primaryDisk, destKey, stagingDisk, fileId, readable, metadata.contentLength);
      } catch (err) {
        readable.destroy();
        if (
          !this.isStorageAlreadyExistsError(err) ||
          !(await this.checkPrimaryObject(primaryDisk, destKey)).available
        ) {
          throw err;
        }
      }

      try {
        await stagingDisk.delete(fileId);
      } catch (err) {
        if (!this.isStorageNotFoundError(err)) {
          throw err;
        }
      }

      this.logger.verbose(`${this.logHeader} promoteFromStaging() -> Promoted: ${destKey}`);
      if (oid) {
        try {
          const metadataRow = await this.buildMetadataRow(oid, fileId, destKey);
          await this.safelyUpsertMetadata(metadataRow);
        } catch (_err) {
          this.logger.error(`${this.logHeader} promoteFromStaging() metadata sync failed for ${destKey}`);
        }
        await this.safelyRecordAccess({ oid, fileId, storageKey: destKey, action: 'upload' });
      }
      return true;
    }

    private async promoteTusPartsFromStaging(
      stagingDisk: IDisk,
      primaryDisk: IDisk,
      fileId: string,
      destKey: string,
      expectedSize?: number
    ): Promise<boolean> {
      const selection = await this.selectTusPartPrefix(stagingDisk, fileId, expectedSize);
      if (!selection) return false;

      const { partKeys, contentLength } = selection;
      const readable = Readable.from(this.streamDiskObjects(stagingDisk, partKeys));
      try {
        await primaryDisk.putStream(destKey, readable, { contentLength });
        for (const prefix of this.tusBasePrefixes(fileId)) {
          await stagingDisk.deleteAll(this.tusPartsPrefix(prefix)).catch(err => {
            if (!this.isStorageNotFoundError(err)) {
              throw err;
            }
          });
          await stagingDisk.delete(this.tusInfoKey(prefix)).catch(err => {
            if (!this.isStorageNotFoundError(err)) {
              throw err;
            }
          });
        }
      } catch (err) {
        readable.destroy();
        throw err;
      }

      this.logger.verbose(`${this.logHeader} promoteTusPartsFromStaging() -> Promoted TUS upload parts: ${destKey}`);
      return true;
    }

    private checkStagedLength(actual: number, expected?: number): void {
      if (expected !== undefined && actual !== expected) {
        throw new Error('Staged attachment length does not match the completed upload');
      }
    }

    private async listTusPartKeys(disk: IDisk, prefix: string) {
      const keys = new Set<string>();
      const tokens = new Set<string>();
      let paginationToken: string | undefined;
      // Flydrive can normalize ".tus/" to "tus/". Keep the actual listed keys
      // for metadata and body reads, without accepting another upload's path.
      const normalized = prefix.replace(/^\./, '');
      let actualPrefix: string | undefined;
      do {
        const page = await disk.listAll(prefix, { recursive: true, paginationToken });
        for (const object of page.objects) {
          const key = this.listedObjectKey(object);
          actualPrefix ??= key?.startsWith(prefix) ? prefix : normalized;
          if (!key || !key.startsWith(actualPrefix) || keys.has(key)) {
            throw new Error('Invalid or duplicate TUS part key');
          }
          keys.add(key);
        }
        paginationToken = page.paginationToken;
        if (paginationToken) {
          if (tokens.has(paginationToken)) throw new Error('Repeated TUS pagination token');
          tokens.add(paginationToken);
        }
      } while (paginationToken);
      return { partKeys: [...keys], actualPrefix: actualPrefix ?? prefix };
    }

    private async selectTusPartPrefix(
      disk: IDisk,
      fileId: string,
      expectedSize?: number
    ): Promise<TusPartPrefixSelection | undefined> {
      let selection: TusPartPrefixSelection | undefined;
      for (const prefix of this.tusPartPrefixes(fileId)) {
        const { partKeys, actualPrefix } = await this.listTusPartKeys(disk, prefix);
        if (!partKeys.length) continue;

        const suffix = (key: string) => key.slice(actualPrefix.length);
        // Legacy trusted callers use lexical order. Owned recovery checks byte
        // offsets before opening any part, even when the total happens to match.
        partKeys.sort((a, b) =>
          expectedSize === undefined ? a.localeCompare(b) : Number(suffix(a)) - Number(suffix(b))
        );
        let contentLength = 0;
        const signature: string[] = [];
        for (const key of partKeys) {
          const offset = suffix(key);
          if (expectedSize !== undefined && (!/^\d+$/.test(offset) || Number(offset) !== contentLength)) {
            throw new Error('Invalid TUS part offset');
          }
          const { contentLength: length } = await disk.getMetaData(key);
          if (
            expectedSize !== undefined &&
            (!Number.isSafeInteger(length) || length <= 0 || length > expectedSize - contentLength)
          ) {
            throw new Error('Invalid TUS part length');
          }
          contentLength += length;
          signature.push(`${offset}:${length}`);
        }
        this.checkStagedLength(contentLength, expectedSize);
        if (selection && !_.isEqual(selection.signature, signature)) {
          throw new Error(`Ambiguous TUS upload parts for fileId '${fileId}'`);
        }
        selection ??= { partKeys, contentLength, signature };
      }
      return selection;
    }

    private listedObjectKey(object: unknown): string | undefined {
      if (!object || typeof object !== 'object') {
        return undefined;
      }
      const candidate = object as { key?: unknown; name?: unknown };
      if (typeof candidate.key === 'string') {
        return candidate.key;
      }
      if (typeof candidate.name === 'string') {
        return candidate.name;
      }
      return undefined;
    }

    private tusBasePrefixes(fileId: string): string[] {
      return [`.tus/${fileId}`, `tus/${fileId}`];
    }

    private tusPartPrefixes(fileId: string): string[] {
      return this.tusBasePrefixes(fileId).map(prefix => this.tusPartsPrefix(prefix));
    }

    private tusPartsPrefix(tusBasePrefix: string): string {
      return `${tusBasePrefix}/parts/`;
    }

    private tusInfoKey(tusBasePrefix: string): string {
      return `${tusBasePrefix}/info.json`;
    }

    private async *streamDiskObjects(stagingDisk: IDisk, keys: string[]): AsyncGenerator<Buffer> {
      for (const key of keys) {
        const stream = await stagingDisk.getStream(key);
        for await (const chunk of stream) {
          yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        }
      }
    }

    // ----------------------------------------------------------------
    // DatastreamService interface implementation
    // ----------------------------------------------------------------

    /**
     * Add multiple datastreams for a record.
     * Each datastream is moved from the staging disk to the primary disk.
     */
    public async addDatastreams(oid: string, datastreams: Datastream[]): Promise<DatastreamServiceResponse> {
      const response = new DatastreamServiceResponse();
      response.message = '';
      let hasFailure = false;

      for (const ds of datastreams) {
        try {
          await (this.host ?? this).addDatastream(oid, ds, this.input.disks.stagingDisk());
          const successMessage = `Successfully uploaded: ${JSON.stringify(ds)}`;
          response.message = _.isEmpty(response.message) ? successMessage : `${response.message}\n${successMessage}`;
        } catch (err) {
          hasFailure = true;
          const failureMessage = `Failed to upload: ${JSON.stringify(ds)}, error is:\n${JSON.stringify(err)}`;
          response.message = _.isEmpty(response.message) ? failureMessage : `${response.message}\n${failureMessage}`;
        }
      }

      response.success = !hasFailure;
      return response;
    }

    /**
     * Diff the old/new attachment fields and add/remove datastreams accordingly.
     * Follows the same pattern as MongoStorageService.updateDatastream.
     */
    public updateDatastream(
      oid: string,
      record: unknown,
      newMetadata: unknown,
      stagingDisk: IDisk,
      fileIdsAdded: Datastream[]
    ): Observable<Promise<unknown>[]> {
      const typedRecord = this.coerceRecord(record);
      const typedNewMetadata = this.coerceMetadata(newMetadata);

      return this.input.forms.getFormByName(typedRecord.metaMetadata.form, true, typedRecord.metaMetadata.brandId).pipe(
        mergeMap(form => {
          const reqs: Promise<unknown>[] = [];
          const attachmentFields = _.get(
            form,
            'configuration.attachmentFields',
            _.get(form, 'attachmentFields', [])
          ) as string[];
          if (attachmentFields.length > 0) {
            typedRecord.metaMetadata.attachmentFields = attachmentFields;

            for (const attField of attachmentFields) {
              const perFieldFileIdsAdded: Datastream[] = [];
              const oldAttachments = this.getAttachments(typedRecord.metadata, attField);
              const newAttachments = this.getAttachments(typedNewMetadata, attField);
              const removeIds: Datastream[] = [];

              const toRemove = this.diffAttachments(oldAttachments, newAttachments);
              for (const removeAtt of toRemove) {
                if (this.isAttachment(removeAtt)) {
                  removeIds.push(new Datastream(removeAtt));
                }
              }

              const toAdd = this.diffAttachments(newAttachments, oldAttachments);
              for (const addAtt of toAdd) {
                if (this.isAttachment(addAtt)) {
                  perFieldFileIdsAdded.push(
                    new Datastream({
                      ...addAtt,
                      name: addAtt['name'],
                      mimeType: addAtt['mimeType'],
                      attachmentField: attField,
                      uploadedBy: addAtt['uploadedBy'],
                    })
                  );
                }
              }

              fileIdsAdded.push(...perFieldFileIdsAdded);

              reqs.push((this.host ?? this).addAndRemoveDatastreams(oid, perFieldFileIdsAdded, removeIds, stagingDisk));
            }
          }
          return of(reqs);
        })
      );
    }

    private coerceRecord(record: unknown): RecordWithMetadata {
      if (!record || typeof record !== 'object') {
        throw new Error(`${this.logHeader} updateDatastream requires a record object`);
      }
      const rec = record as Record<string, unknown>;
      const metaMetadata = rec.metaMetadata as Record<string, unknown> | undefined;
      const metadata = rec.metadata as Record<string, unknown> | undefined;
      const form = typeof metaMetadata?.form === 'string' ? metaMetadata.form : '';
      const brandId = typeof metaMetadata?.brandId === 'string' ? metaMetadata.brandId : undefined;
      const attachmentFields = Array.isArray(metaMetadata?.attachmentFields)
        ? (metaMetadata?.attachmentFields as string[])
        : undefined;
      return {
        metaMetadata: { form, brandId, attachmentFields },
        metadata: metadata ?? {},
      };
    }

    private coerceMetadata(value: unknown): Record<string, unknown> {
      if (!value || typeof value !== 'object') {
        return {};
      }
      return value as Record<string, unknown>;
    }

    private getAttachments(metadata: Record<string, unknown>, field: string): Array<Record<string, unknown>> {
      const value = metadata[field];
      if (!Array.isArray(value)) {
        return [];
      }
      return value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
    }

    private diffAttachments(
      source: Array<Record<string, unknown>>,
      comparison: Array<Record<string, unknown>>
    ): Array<Record<string, unknown>> {
      return _.differenceBy(source, comparison ?? [], 'fileId');
    }

    private isAttachment(value: Record<string, unknown>): boolean {
      return value['type'] === 'attachment' && typeof value['fileId'] === 'string';
    }

    /**
     * Add a single datastream: read from staging disk, write to primary disk.
     */
    public async addDatastream(
      oid: string,
      datastream: Datastream,
      stagingDisk?: IDisk,
      requestContext?: DatastreamRequestContext
    ): Promise<unknown> {
      const fileId = datastream.fileId;
      this.logger.verbose(`${this.logHeader} addDatastream() -> fileId: ${fileId}`);

      const effectiveStagingDisk = stagingDisk ?? this.input.disks.stagingDisk();
      const primaryDisk = this.input.disks.primaryDisk();
      const destKey = this.storageKey(oid, fileId);

      let expectedSize: number | undefined;
      if (requestContext !== undefined) {
        if (!requestContext) throw new Error('Invalid staging ownership context');
        if (!fileId || normalizeAttachmentStagingFileId(fileId) !== fileId) throw new Error('Invalid staging identity');
        // A durable object at this record key is an idempotent repair. Never
        // replace it with a staging object selected by submitted metadata.
        const primary = await this.checkPrimaryObject(primaryDisk, destKey);
        if (primary.available) {
          await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);
          return { success: true, key: destKey };
        }
        try {
          expectedSize = await this.assertStagingOwnership(oid, fileId, effectiveStagingDisk, requestContext, true);
        } catch (error) {
          // A concurrent authorized reader/save can consume the tus sidecars.
          // Repair only independently confirmed durable bytes at this record key.
          if (!(await this.checkPrimaryObject(primaryDisk, destKey)).available) throw error;
          await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);
          return { success: true, key: destKey };
        }
      }
      const existsInStaging = await effectiveStagingDisk.exists(fileId);
      if (!existsInStaging) {
        let primaryCheck: PrimaryObjectCheck;
        try {
          primaryCheck = await this.checkPrimaryObject(primaryDisk, destKey);
        } catch (cause) {
          if (!this.host || requestContext) throw cause;
          // Retain the legacy missing-stage diagnostic without attempting a write.
          throw new Error(`Attachment not found in staging: primary availability unknown for ${destKey}`, { cause });
        }
        if (primaryCheck.available) {
          this.logger.verbose(
            `${this.logHeader} addDatastream() -> Already present: ${destKey} via ${primaryCheck.via}`
          );
          // This idempotent repair path confirms that a previous promotion already
          // made the file durable. Recording upload access again is intentional:
          // downstream audit can see both the physical promotion and the later
          // metadata-update acceptance that completed the retried workflow.
          await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);
          return { success: true, key: destKey };
        }
        const promotedTusParts = await this.promoteTusPartsFromStaging(
          effectiveStagingDisk,
          primaryDisk,
          fileId,
          destKey,
          expectedSize
        );
        if (!promotedTusParts) {
          // Re-check primary: a concurrent request may have promoted the file
          // after the initial check but before/while the TUS attempt ran.
          primaryCheck = await this.checkPrimaryObject(primaryDisk, destKey);
          if (primaryCheck.available) {
            this.logger.verbose(
              `${this.logHeader} addDatastream() -> Promoted concurrently: ${destKey} via ${primaryCheck.via}`
            );
            await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);
            return { success: true, key: destKey };
          }
          throw new Error(
            `Attachment not found in staging: ${fileId}. Checked staged object '${fileId}' and TUS part prefixes: ${this.tusPartPrefixes(
              fileId
            ).join(', ')}. Primary object '${destKey}' available=${primaryCheck.available} via=${primaryCheck.via}`
          );
        }
        await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);
        this.logger.verbose(`${this.logHeader} addDatastream() -> Successfully added: ${destKey}`);
        return { success: true, key: destKey };
      }

      // Ownership lookup may have raced a successful promotion.
      if (requestContext && (await this.checkPrimaryObject(primaryDisk, destKey)).available) {
        await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);
        return { success: true, key: destKey };
      }
      const metadata = await effectiveStagingDisk.getMetaData(fileId);
      this.checkStagedLength(metadata.contentLength, expectedSize);
      const readable = await effectiveStagingDisk.getStream(fileId);
      try {
        await this.putStagedObject(
          primaryDisk,
          destKey,
          effectiveStagingDisk,
          fileId,
          readable,
          metadata.contentLength
        );
      } catch (err) {
        readable.destroy();
        throw err;
      }
      await effectiveStagingDisk.delete(fileId);

      await this.afterDatastreamPromoted(oid, fileId, destKey, datastream);

      this.logger.verbose(`${this.logHeader} addDatastream() -> Successfully added: ${destKey}`);
      return { success: true, key: destKey };
    }

    private async assertStagingOwnership(
      oid: string,
      fileId: string,
      disk: IDisk,
      context: DatastreamRequestContext,
      allowPending: boolean,
      requireComplete = true
    ): Promise<number | undefined> {
      if (!fileId || normalizeAttachmentStagingFileId(fileId) !== fileId) throw new Error('Invalid staging identity');
      const upload = await new TusStorageManagerDataStore({ disk, logger: this.logger }).getUpload(fileId);
      if (
        upload.id !== fileId ||
        [context.actorId, context.brandId, oid].some(value => typeof value !== 'string' || !value.trim()) ||
        (!allowPending && upload.metadata?.redboxRecord === 'pending-oid') ||
        upload.metadata?.redboxActor !== context.actorId ||
        upload.metadata?.redboxBrand !== context.brandId ||
        (upload.metadata?.redboxRecord !== oid && !(allowPending && upload.metadata?.redboxRecord === 'pending-oid'))
      ) {
        throw new Error('Staged attachment ownership does not match the actor, brand and record');
      }
      if (
        requireComplete &&
        (!Number.isSafeInteger(upload.size) || (upload.size ?? -1) < 0 || upload.offset !== upload.size)
      ) {
        throw new Error('Staged attachment upload is not complete');
      }
      return upload.size;
    }

    private async putStagedObject(
      primaryDisk: IDisk,
      destKey: string,
      stagingDisk: IDisk,
      fileId: string,
      readable: Readable,
      contentLength: number
    ): Promise<void> {
      try {
        await primaryDisk.putStream(destKey, readable, { contentLength });
      } catch (err) {
        if (!this.isNonRetryableStreamingWriteError(err)) {
          throw err;
        }
        const bytes = await this.readDiskObjectToBuffer(stagingDisk, fileId);
        await primaryDisk.put(destKey, bytes, { contentLength: bytes.length });
      }
    }

    private async readDiskObjectToBuffer(stagingDisk: IDisk, fileId: string): Promise<Buffer> {
      const readable = await stagingDisk.getStream(fileId);
      return this.readStreamToBuffer(readable);
    }

    private async readStreamToBuffer(readable: Readable): Promise<Buffer> {
      const chunks: Buffer[] = [];
      for await (const chunk of readable) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    }

    private isNonRetryableStreamingWriteError(err: unknown): boolean {
      const candidates = [err, _.get(err, 'cause'), _.get(err, 'cause.cause')];
      return candidates.some(candidate => {
        const message = String(_.get(candidate, 'message', '')).toLowerCase();
        return message.includes('non-retryable streaming request');
      });
    }

    private async afterDatastreamPromoted(
      oid: string,
      fileId: string,
      destKey: string,
      datastream: Datastream
    ): Promise<void> {
      try {
        const metadataRow = await this.buildMetadataRow(oid, fileId, destKey, datastream.metadata);
        await this.safelyUpsertMetadata(metadataRow);
      } catch (_err) {
        this.logger.error(`${this.logHeader} addDatastream() metadata sync failed for ${destKey}`);
      }
      await this.safelyRecordAccess({
        oid,
        fileId,
        storageKey: destKey,
        action: 'upload',
        accessedBy: typeof datastream.metadata?.uploadedBy === 'string' ? datastream.metadata.uploadedBy : undefined,
      });
    }

    /**
     * Remove a single datastream from the primary disk.
     */
    public async removeDatastream(oid: string, datastream: Datastream, brandId?: string): Promise<unknown> {
      const fileId = datastream.fileId;
      const destKey = this.storageKey(oid, fileId);
      this.logger.verbose(`${this.logHeader} removeDatastream() -> Deleting: ${destKey}`);

      const primaryDisk = this.input.disks.primaryDisk();
      try {
        await primaryDisk.delete(destKey);
        this.logger.verbose(`${this.logHeader} removeDatastream() -> Delete successful: ${destKey}`);
      } catch (error) {
        // A missing object is an idempotent delete; all other provider errors
        // must remain visible so the attachment journal can retain an
        // unresolved tombstone for the next manual save.
        if (!this.isStorageNotFoundError(error)) {
          throw error;
        }
        this.logger.verbose(`${this.logHeader} removeDatastream() -> File not found: ${destKey}`);
      }
      const metadataService = this.attachmentMetadataService();
      if (metadataService?.markDeleted && typeof datastream.metadata?.attachmentId === 'string') {
        await metadataService.markDeleted({
          oid,
          fileId,
          storageKey: destKey,
          attachmentId: datastream.metadata.attachmentId,
          operation: 'delete',
          mutationState: 'applied',
          generation: typeof datastream.metadata.generation === 'string' ? datastream.metadata.generation : undefined,
          attachmentField:
            typeof datastream.metadata.attachmentField === 'string' ? datastream.metadata.attachmentField : undefined,
        });
        // The object is confirmed absent. Retain the applied tombstone long
        // enough for reconciliation, then reap the physical metadata row.
        await this.safelyDeleteMetadata(destKey);
      } else {
        await this.safelyDeleteMetadata(destKey);
      }
      await this.safelyRecordAccess({ oid, brandId, fileId, storageKey: destKey, action: 'remove' });
      return { success: true };
    }

    /** Check only staging objects; committed primary blobs are never addressed. */
    public async stagingDatastreamExists(fileId: string): Promise<boolean> {
      const normalizedFileId = normalizeAttachmentStagingFileId(fileId);
      if (!normalizedFileId || (!this.host && normalizedFileId !== fileId))
        throw new Error('Invalid staged attachment identity.');
      const stagingDisk = this.input.disks.stagingDisk();
      if (await stagingDisk.exists(normalizedFileId)) return true;
      for (const prefix of this.tusBasePrefixes(normalizedFileId)) {
        if (await stagingDisk.exists(this.tusInfoKey(prefix))) return true;
      }
      for (const prefix of this.tusPartPrefixes(normalizedFileId)) {
        const listed = await stagingDisk.listAll(prefix, { recursive: true });
        for (const _entry of listed.objects) return true;
      }
      return false;
    }

    /** Delete only staging objects; committed primary blobs are never addressed. */
    public async removeStagedDatastream(
      fileId: string,
      context?: DatastreamRequestContext & { oid: string }
    ): Promise<void> {
      const normalizedFileId = normalizeAttachmentStagingFileId(fileId);
      if (!normalizedFileId || (!this.host && normalizedFileId !== fileId))
        throw new Error('Invalid staged attachment identity.');
      if (!this.host && !context) {
        throw new Error('Staged attachment cleanup requires its persisted ownership context');
      }
      const stagingDisk = this.input.disks.stagingDisk();
      // Missing legacy ownership remains an operator reconciliation task. A cancelled
      // metadata save is not authority to remove another actor's upload.
      if (context) await this.assertStagingOwnership(context.oid, normalizedFileId, stagingDisk, context, true, false);
      if (await stagingDisk.exists(normalizedFileId)) {
        await stagingDisk.delete(normalizedFileId);
      }
      for (const prefix of this.tusPartPrefixes(normalizedFileId)) {
        await stagingDisk.deleteAll(prefix);
      }
      for (const prefix of this.tusBasePrefixes(normalizedFileId)) {
        const infoKey = this.tusInfoKey(prefix);
        if (await stagingDisk.exists(infoKey)) await stagingDisk.delete(infoKey);
      }
    }

    /**
     * Add and remove datastreams in sequence (additions first, then removals).
     */
    public async addAndRemoveDatastreams(
      oid: string,
      addDatastreams: Datastream[],
      removeDatastreams: Datastream[],
      stagingDisk?: IDisk
    ): Promise<unknown> {
      for (const ds of addDatastreams) {
        await (this.host ?? this).addDatastream(oid, ds, stagingDisk);
      }
      for (const ds of removeDatastreams) {
        await (this.host ?? this).removeDatastream(oid, ds);
      }
      return { success: true };
    }

    /**
     * Get a datastream (file contents) from the primary disk.
     * Returns an Attachment with a readstream.
     */
    public async getDatastream(
      oid: string,
      fileId: string,
      requestContext?: DatastreamRequestContext
    ): Promise<{ readstream?: NodeJS.ReadableStream; body?: Buffer | string } & Record<string, unknown>> {
      const destKey = this.storageKey(oid, fileId);
      this.logger.verbose(`${this.logHeader} getDatastream() -> Key: ${destKey}`);

      const primaryDisk = this.input.disks.primaryDisk();

      // Check existence
      let exists = await primaryDisk.exists(destKey);
      if (!exists) {
        exists = await this.promoteFromStagingOnce(oid, fileId, destKey, primaryDisk, requestContext);
      }
      if (!exists) {
        throw new Error(`Attachment not found: ${destKey}`);
      }

      const metadataService = this.attachmentMetadataService();
      const metadataRow = await metadataService?.findOneByStorageKey(destKey);

      let contentType = '';
      let size = 0;
      if (metadataRow) {
        contentType = metadataRow.contentType ?? metadataRow.mimeType ?? '';
        size = metadataRow.contentLength ?? 0;
      } else {
        try {
          const meta = await primaryDisk.getMetaData(destKey);
          contentType = meta.contentType ?? '';
          size = meta.contentLength ?? 0;
          await this.safelyUpsertMetadata({
            oid,
            fileId,
            storageKey: destKey,
            contentType: meta.contentType,
            contentLength: meta.contentLength,
            etag: meta.etag,
            lastModified: this.safeToISOString(meta.lastModified),
          });
        } catch {
          // Metadata may not be available for all drivers
        }
      }

      // Resolve metadata before opening the body: an unread S3 stream holds a
      // connection that a subsequent metadata request may need to acquire.
      const readstream: Readable = await primaryDisk.getStream(destKey);
      await this.safelyRecordAccess({
        oid,
        fileId,
        storageKey: destKey,
        action: 'download',
        accessedBy: this.requestUsername(requestContext),
      });

      return {
        readstream,
        contentType,
        size,
      };
    }

    /**
     * Identify the stored bytes from primary disk metadata, without reading them or recording access.
     * Disk ETags change whenever an object is rewritten. Undefined until the attachment is on the primary disk.
     */
    public async getDatastreamFingerprint(oid: string, fileId: string): Promise<string | undefined> {
      try {
        const meta = await this.input.disks.primaryDisk().getMetaData(this.storageKey(oid, fileId));
        return meta.etag
          ? `${meta.etag}:${meta.contentLength}:${this.safeToISOString(meta.lastModified) ?? ''}`
          : undefined;
      } catch (err) {
        if (this.isStorageNotFoundError(err)) {
          return undefined;
        }
        throw err;
      }
    }

    /**
     * List datastreams for a record.
     * If fileId is provided, lists that specific file; otherwise lists all files for the oid.
     */
    public async listDatastreams(
      oid: string,
      fileId: string,
      requestContext?: DatastreamRequestContext
    ): Promise<Record<string, unknown>[]> {
      const primaryDisk = this.input.disks.primaryDisk();
      const metadataService = this.attachmentMetadataService();

      if (!_.isEmpty(fileId)) {
        const destKey = this.storageKey(oid, fileId);
        const exists = await primaryDisk.exists(destKey);
        if (!exists) {
          return [];
        }
        const metadataRow = await metadataService?.findOneByStorageKey(destKey);
        if (metadataRow) {
          await this.safelyRecordAccess({
            oid,
            fileId,
            storageKey: destKey,
            action: 'list',
            accessedBy: this.requestUsername(requestContext),
            itemCount: 1,
          });
          return [this.metadataToListEntry(metadataRow)];
        }
        try {
          const meta = await primaryDisk.getMetaData(destKey);
          const response = [
            this.datastreamListEntry(destKey, {
              contentType: meta.contentType,
              contentLength: meta.contentLength,
              lastModified: meta.lastModified,
              etag: meta.etag,
            }),
          ];
          await this.safelyUpsertMetadata({
            oid,
            fileId,
            storageKey: destKey,
            contentType: meta.contentType,
            contentLength: meta.contentLength,
            lastModified: this.safeToISOString(meta.lastModified),
            etag: meta.etag,
          });
          await this.safelyRecordAccess({
            oid,
            fileId,
            storageKey: destKey,
            action: 'list',
            accessedBy: this.requestUsername(requestContext),
            itemCount: response.length,
          });
          return response;
        } catch {
          const response = [this.datastreamListEntry(destKey)];
          await this.safelyRecordAccess({
            oid,
            fileId,
            storageKey: destKey,
            action: 'list',
            accessedBy: this.requestUsername(requestContext),
            itemCount: response.length,
          });
          return response;
        }
      }

      // List all files under the oid prefix
      const prefix = `${this.normalizedKeyPrefix()}${oid}/`;
      const result = await primaryDisk.listAll(prefix, { recursive: true });
      type ListedDatastreamEntry = {
        key: string;
        fileObj: Record<string, unknown>;
      };
      const fileEntries: ListedDatastreamEntry[] = Array.from(result.objects).map(obj => {
        const fileObj = obj as Record<string, unknown>;
        const key = String(fileObj['key'] ?? fileObj['name'] ?? obj);
        return {
          key,
          fileObj,
        };
      });

      const metadataRows = (await metadataService?.findByOid(oid)) ?? [];
      const metadataByKey = _.keyBy(metadataRows, 'storageKey');
      const hasCompleteMetadata = fileEntries.length > 0 && fileEntries.every(({ key }) => !!metadataByKey[key]);

      if (hasCompleteMetadata) {
        const response = fileEntries.map(({ key }) => this.metadataToListEntry(metadataByKey[key]));
        await this.safelyRecordAccess({
          oid,
          action: 'list',
          accessedBy: this.requestUsername(requestContext),
          itemCount: response.length,
        });
        return response;
      }

      const backfilledMetadataByKey = await this.backfillMetadataFromDisk(oid, fileEntries);
      const response = fileEntries.map(({ key, fileObj }) => {
        const metadataRow = metadataByKey[key];
        if (metadataRow) {
          return this.metadataToListEntry(metadataRow);
        }

        const backfilled = backfilledMetadataByKey[key];
        if (backfilled) {
          return this.datastreamListEntry(key, {
            ...fileObj,
            ...backfilled.details,
            metadata: {
              fileId: backfilled.row.fileId,
              name: backfilled.row.filename ?? backfilled.row.fileId,
              mimeType: backfilled.row.mimeType ?? backfilled.row.contentType,
              filename: backfilled.row.filename,
              uploadedBy: backfilled.row.uploadedBy,
              attachmentField: backfilled.row.attachmentField,
            },
          });
        }

        return this.datastreamListEntry(key, fileObj);
      });

      await this.safelyRecordAccess({
        oid,
        action: 'list',
        accessedBy: this.requestUsername(requestContext),
        itemCount: response.length,
      });
      return response;
    }
  }
}
