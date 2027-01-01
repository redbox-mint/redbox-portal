import path from 'path';
import type _ from 'lodash';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FigsharePublishingConfigData } from '../../configmodels/FigsharePublishing.js';
import { RBValidationError } from '../../model/RBValidationError.js';
import type { Services as StorageManagerServices } from '../../storage/StorageManager.js';
import type { FigshareClient } from '../../services/figshare-v2/http.js';
import type { ResolvedFigsharePublishingConfigData } from './config.js';
import type {
  RecordModel,
  FigshareArticle,
  FigshareFile,
  FigshareUploadPart,
  FigshareSyncState,
  DataLocationEntry,
  AssetSyncResult,
} from '../../services/figshare-v2/types.js';
import { setSyncState } from './config.js';
import { getSelectedDataLocations } from '../../services/figshare-v2/plan.js';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { DatastreamService } from '../../DatastreamService.js';

type IDisk = StorageManagerServices.IDisk;

export interface DatastreamResponse {
  readstream: NodeJS.ReadableStream;
  size?: number;
}

export interface FigshareAssetsInput {
  datastream(): Pick<DatastreamService, 'getDatastream' | 'getDatastreamFingerprint'> | undefined;
  readonly disks: Pick<StorageManagerServices.StorageManager, 'disk' | 'stagingDisk'>;
  readonly log: ILogger;
}
export function createFigshareAssets(input: FigshareAssetsInput) {
  const LINK_FILE_CREATE_RETRY_COUNT = 3;
  const FIGSHARE_UPLOAD_PENDING_STATUS = 'created';
  const DEFAULT_FIGSHARE_STAGING_DISK = 'figshare-staging';

  function getRecordOid(record: RecordModel): string {
    return record.redboxOid ?? record.id ?? '';
  }

  function validationError(message: string): RBValidationError {
    return new RBValidationError({
      message,
      displayErrors: [{ title: message, detail: message }],
    });
  }

  async function getAttachmentStream(oid: string, fileId: string): Promise<DatastreamResponse> {
    const datastreamService = input.datastream();
    if (datastreamService == null) {
      throw new Error('Datastream service is not configured');
    }

    const response = await datastreamService.getDatastream(oid, fileId);
    if (response?.readstream == null) {
      throw new Error(`Unable to read datastream '${fileId}' for record '${oid}'`);
    }
    return { readstream: response.readstream, size: typeof response.size === 'number' ? response.size : undefined };
  }

  /** Identify stored attachment bytes without reading them, when the datastream service supports it. */
  async function getAttachmentFingerprint(oid: string, fileId: string): Promise<string | undefined> {
    const datastreamService = input.datastream();
    const fingerprint = datastreamService?.getDatastreamFingerprint;
    if (typeof fingerprint !== 'function') {
      return undefined;
    }
    return (await fingerprint.call(datastreamService, oid, fileId)) || undefined;
  }

  async function ensureAttachmentDatastream(oid: string, fileId: string): Promise<void> {
    const response = await getAttachmentStream(oid, fileId);
    const stream = response.readstream as Readable | undefined;
    if (typeof stream?.destroy === 'function') {
      const ignoreDestroyError = () => undefined;
      const removeDestroyErrorHandler = () => {
        stream.off('error', ignoreDestroyError);
        stream.off('close', removeDestroyErrorHandler);
        stream.off('finish', removeDestroyErrorHandler);
      };
      stream.once('error', ignoreDestroyError);
      stream.once('close', removeDestroyErrorHandler);
      stream.once('finish', removeDestroyErrorHandler);
      stream.destroy();
    }
  }

  function sanitizePathComponent(value: string): string {
    return (
      value
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/-\./g, '.')
        .replace(/^-+|-+$/g, '') || 'item'
    );
  }

  function getStagingDisk(config: FigsharePublishingConfigData): IDisk {
    const diskName = config.assets.staging.disk?.trim();
    if (!diskName) {
      return input.disks.stagingDisk();
    }
    try {
      return input.disks.disk(diskName);
    } catch (error) {
      if (diskName !== DEFAULT_FIGSHARE_STAGING_DISK) {
        throw error;
      }
      // A deployment that overrides storage.disks may not register the default
      // 'figshare-staging' disk. Fall back to the configured staging disk rather
      // than failing the upload before staging starts.
      input.log.warn(
        `FigService - staging disk '${diskName}' is not registered; falling back to the default staging disk`
      );
      return input.disks.stagingDisk();
    }
  }

  function buildStagingKey(
    config: FigsharePublishingConfigData,
    articleId: string,
    oid: string,
    fileId: string,
    fileName: string,
    logger?: ILogger
  ): string {
    const prefix = (config.assets.staging.keyPrefix ?? 'figshare/').replace(/^\/+|\/+$/g, '') || 'figshare';
    const originalFileName = path.basename(fileName).trim();
    if (originalFileName === '') {
      throw validationError(`Attachment '${fileName}' does not contain a valid file name`);
    }
    // basename() can still yield the reserved '.'/'..' segments, which would point the
    // staging key at the directory itself or escape it on an fs-backed disk.
    if (originalFileName === '.' || originalFileName === '..') {
      throw validationError(`Attachment '${fileName}' does not contain a valid file name`);
    }
    const storageFileName = sanitizePathComponent(originalFileName);
    if (storageFileName !== originalFileName) {
      logger?.verbose(
        `FigService - sanitized staging filename '${originalFileName}' to '${storageFileName}' for attachment '${fileId}'`
      );
    }
    // Append a per-attempt random segment so concurrent or retried uploads of the
    // same attachment never share a staging key (which would let one attempt
    // overwrite or delete the object another attempt is still streaming).
    const dir = `${sanitizePathComponent(articleId)}-${sanitizePathComponent(oid)}-${sanitizePathComponent(fileId)}-${randomUUID()}`;
    return `${prefix}/${dir}/${storageFileName}`;
  }

  async function stageAttachmentToDisk(disk: IDisk, key: string, response: DatastreamResponse): Promise<number> {
    const expectedSize = Number(response.size ?? 0);
    await disk.putStream(key, response.readstream as Readable, expectedSize > 0 ? { contentLength: expectedSize } : {});
    const meta = await disk.getMetaData(key);
    return meta.contentLength;
  }

  async function* readPartsSequentially(
    source: Readable,
    parts: FigshareUploadPart[]
  ): AsyncGenerator<{ partNo: number; stream: Readable }> {
    const ordered = [...parts].sort((a, b) => a.startOffset - b.startOffset);
    let consumed = 0;
    let carry = Buffer.alloc(0);
    const iterator = source[Symbol.asyncIterator]();

    for (const part of ordered) {
      const partSize = part.endOffset - part.startOffset + 1;
      if (part.startOffset !== consumed) {
        throw validationError(
          `Figshare upload part ${part.partNo} starts at ${part.startOffset}; expected ${consumed}`
        );
      }

      async function* partStream(): AsyncGenerator<Buffer> {
        let need = partSize;
        while (need > 0) {
          if (carry.length === 0) {
            const { value, done } = await iterator.next();
            if (done === true) {
              throw validationError(
                `Staged object truncated at offset ${consumed}; expected more bytes for part ${part.partNo}`
              );
            }
            carry = Buffer.isBuffer(value) ? value : Buffer.from(value);
          }

          const take = Math.min(need, carry.length);
          const chunk = carry.subarray(0, take);
          carry = carry.subarray(take);
          need -= take;
          consumed += take;
          yield chunk;
        }
      }

      yield { partNo: part.partNo, stream: Readable.from(partStream()) };
    }
  }

  async function listArticleFiles(client: FigshareClient, articleId: string): Promise<FigshareFile[]> {
    const currentFiles: FigshareFile[] = [];
    let page = 1;
    const pageSize = 20;
    while (true) {
      const pageResults = await client.listArticleFiles(articleId, page, pageSize);
      if (!Array.isArray(pageResults) || pageResults.length === 0) {
        break;
      }
      currentFiles.push(...pageResults);
      if (pageResults.length < pageSize) {
        break;
      }
      page++;
    }
    return currentFiles;
  }

  function hasPendingUploads(files: FigshareFile[]): boolean {
    return files.some(entry => String(entry.status ?? '').toLowerCase() === FIGSHARE_UPLOAD_PENDING_STATUS);
  }

  async function uploadAttachment(
    client: FigshareClient,
    config: FigsharePublishingConfigData,
    articleId: string,
    oid: string,
    attachment: DataLocationEntry,
    logger?: ILogger
  ): Promise<FigshareFile> {
    const fileId = attachment.fileId ?? '';
    const fileName = attachment.name ?? '';
    if (fileId === '' || fileName === '') {
      throw validationError('Attachment entry is missing fileId or name');
    }

    const disk = getStagingDisk(config);
    const stagingKey = buildStagingKey(config, articleId, oid, fileId, fileName, logger);
    const datastream = await getAttachmentStream(oid, fileId);

    let uploadSucceeded = false;

    try {
      const stagedSize = await stageAttachmentToDisk(disk, stagingKey, datastream);
      const uploadInit = await client.createArticleFile(articleId, {
        name: fileName,
        size: stagedSize,
      });
      const uploadDescriptor = await client.getLocation(uploadInit.location);
      const uploadUrl = uploadDescriptor.upload_url;
      const figshareFileId = String(uploadDescriptor.id);
      const partsDescriptor = await client.getLocation(uploadUrl);
      const parts = partsDescriptor.parts ?? [];

      const source = await disk.getStream(stagingKey);
      for await (const { partNo, stream } of readPartsSequentially(source, parts)) {
        await client.uploadFilePart(uploadUrl, partNo, stream);
      }

      await client.completeFileUpload(articleId, figshareFileId, {});
      const uploadedFile = await client.getLocation(uploadInit.location);
      uploadSucceeded = true;
      return uploadedFile as unknown as FigshareFile;
    } finally {
      // Stored configs may omit cleanupPolicy; default to delete-after-success so
      // staged objects are not retained on the staging disk indefinitely.
      const cleanupPolicy = config.assets.staging.cleanupPolicy ?? 'deleteAfterSuccess';
      const shouldDelete = !uploadSucceeded || cleanupPolicy === 'deleteAfterSuccess';
      if (shouldDelete) {
        await disk
          .delete(stagingKey)
          .catch(_error => input.log.warn(`FigService - failed to delete staged object '${stagingKey}'`));
      }
    }
  }

  async function syncLinkOnlyFiles(
    client: FigshareClient,
    articleId: string,
    selectedUrls: DataLocationEntry[],
    currentFiles: FigshareFile[]
  ): Promise<FigshareFile[]> {
    const existingLinkFiles = currentFiles.filter(entry => entry.is_link_only === true);
    const retainedLinkIds = new Set<string>();

    const uploadedUrls: FigshareFile[] = [];
    const creationErrors: Error[] = [];
    for (const entry of selectedUrls) {
      if (entry.ignore === true) {
        continue;
      }
      const link = entry.location ?? '';
      // Both save phases (and later retries) can sync the same URL. Figshare
      // rejects creating another linked file when the article already has one.
      if (uploadedUrls.some(file => file.download_url === link)) {
        continue;
      }
      const existingLink = existingLinkFiles.find(file => file.download_url === link);
      if (existingLink != null) {
        retainedLinkIds.add(String(existingLink.id));
        uploadedUrls.push(existingLink);
        continue;
      }
      let responseLocation: { location: string } | null = null;
      let attempt = 0;
      while (attempt < LINK_FILE_CREATE_RETRY_COUNT) {
        attempt += 1;
        try {
          responseLocation = await client.createArticleFile(articleId, {
            link,
          });
          break;
        } catch (error) {
          if (attempt >= LINK_FILE_CREATE_RETRY_COUNT) {
            creationErrors.push(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }
      if (responseLocation != null) {
        try {
          const uploadedFile = await client.getLocation(responseLocation.location);
          uploadedUrls.push({
            id: uploadedFile.id,
            article_id: articleId,
            name: entry.name ?? entry.originalFileName ?? String(entry.location ?? ''),
            status: uploadedFile.status,
            download_url: uploadedFile.download_url,
            is_link_only: true,
          } as FigshareFile);
        } catch (error) {
          creationErrors.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
    }

    if (creationErrors.length > 0) {
      throw validationError(
        `Failed to create ${creationErrors.length} Figshare link file(s); existing link files were not deleted`
      );
    }

    for (const file of existingLinkFiles) {
      if (retainedLinkIds.has(String(file.id))) {
        continue;
      }
      await client.deleteArticleFile(articleId, String(file.id));
    }
    return uploadedUrls;
  }

  function getPublishableUrlEntries(selectedUrls: DataLocationEntry[]): DataLocationEntry[] {
    const seenUrls = new Set<string>();
    return selectedUrls.filter(entry => {
      if (entry.ignore === true) {
        return false;
      }
      const url = entry.location ?? '';
      if (seenUrls.has(url)) {
        return false;
      }
      seenUrls.add(url);
      return true;
    });
  }

  function toFixtureFigshareFile(
    entry: DataLocationEntry,
    articleId: string,
    index: number,
    isLinkOnly: boolean
  ): FigshareFile {
    const derivedName =
      entry.name ?? entry.originalFileName ?? (isLinkOnly ? `link-${index + 1}` : `attachment-${index + 1}`);
    return {
      id: `fixture-${isLinkOnly ? 'url' : 'attachment'}-${index + 1}`,
      name: derivedName,
      article_id: articleId,
      status: 'available',
      size: 0,
      is_link_only: isLinkOnly,
      download_url: isLinkOnly ? String(entry.location ?? '') : String(entry.download_url ?? ''),
      computed_md5: 'fixture-md5',
    } as FigshareFile;
  }

  async function syncAssetsPhase(
    client: FigshareClient,
    config: ResolvedFigsharePublishingConfigData,
    record: RecordModel,
    article: FigshareArticle,
    syncState: FigshareSyncState,
    logger?: ILogger
  ): Promise<AssetSyncResult> {
    const selectedDataLocations = getSelectedDataLocations(config, record);
    const selectedAttachments = selectedDataLocations.filter(entry => entry.type === 'attachment');
    const selectedUrls = selectedDataLocations.filter(entry => entry.type === 'url');
    const articleId = String(article.id);

    const attachmentCount = selectedAttachments.length;
    const urlCount = selectedUrls.length;
    // Preserve the 4.x behaviour: hosted attachments take precedence over
    // linked files. URL data locations remain available to metadata mappings.
    const syncLinkedFiles = config.assets.enableLinkFiles && !(config.assets.enableHostedFiles && attachmentCount > 0);
    const publishableUrls = syncLinkedFiles ? getPublishableUrlEntries(selectedUrls) : [];
    const currentFiles = await listArticleFiles(client, articleId);

    if (hasPendingUploads(currentFiles)) {
      throw validationError(`Figshare file uploads are already in progress for article '${articleId}'`);
    }

    if (config.runtime.mode === 'fixture') {
      const uploadsComplete = !(attachmentCount > 0 && config.article.publishMode === 'afterUploadsComplete');
      syncState.status =
        attachmentCount > 0 && config.article.publishMode === 'afterUploadsComplete'
          ? 'awaiting_upload_completion'
          : 'syncing';
      syncState.partialProgress = {
        articleId,
        attachmentCount,
        urlCount,
        uploadsComplete,
        uploadedAttachmentCount: attachmentCount,
        uploadedUrlCount: publishableUrls.length,
      };
      setSyncState(config, record, syncState);
      return {
        articleId,
        attachmentCount,
        urlCount,
        uploadsComplete,
        uploadedAttachments: selectedAttachments.map((entry, index) =>
          toFixtureFigshareFile(entry, articleId, index, false)
        ),
        uploadedUrls: publishableUrls.map((entry, index) => toFixtureFigshareFile(entry, articleId, index, true)),
        dataLocations: selectedDataLocations,
      };
    }

    const oid = getRecordOid(record);
    const uploadedAttachments: FigshareFile[] = [];
    let uploadedAttachmentCountThisRun = 0;
    if (config.assets.enableHostedFiles) {
      for (const attachment of selectedAttachments) {
        const fileName = attachment.name ?? '';
        const alreadyUploaded = currentFiles.find(entry => entry.name === fileName);
        if (alreadyUploaded != null) {
          await ensureAttachmentDatastream(oid, attachment.fileId ?? '');
          uploadedAttachments.push(alreadyUploaded);
          continue;
        }
        uploadedAttachments.push(await uploadAttachment(client, config, articleId, oid, attachment, logger));
        uploadedAttachmentCountThisRun += 1;
      }
    }

    const uploadedUrls = syncLinkedFiles
      ? await syncLinkOnlyFiles(client, articleId, publishableUrls, currentFiles)
      : [];

    const refreshedFiles = attachmentCount > 0 ? await listArticleFiles(client, articleId) : currentFiles;
    const uploadsComplete =
      attachmentCount === 0
        ? true
        : config.article.publishMode === 'afterUploadsComplete' && uploadedAttachmentCountThisRun > 0
          ? false
          : !hasPendingUploads(refreshedFiles);

    syncState.status =
      attachmentCount > 0 && config.article.publishMode === 'afterUploadsComplete'
        ? 'awaiting_upload_completion'
        : 'syncing';
    syncState.partialProgress = {
      articleId,
      attachmentCount,
      urlCount,
      uploadsComplete,
      uploadedAttachmentCountThisRun,
      uploadedAttachmentCount: uploadedAttachments.length,
      uploadedUrlCount: uploadedUrls.length,
    };
    setSyncState(config, record, syncState);

    return {
      articleId,
      attachmentCount,
      urlCount,
      uploadsComplete,
      uploadedAttachments,
      uploadedUrls,
      dataLocations: selectedDataLocations,
    };
  }

  return {
    getAttachmentStream,
    getAttachmentFingerprint,
    getStagingDisk,
    buildStagingKey,
    stageAttachmentToDisk,
    readPartsSequentially,
    syncAssetsPhase,
  };
}
