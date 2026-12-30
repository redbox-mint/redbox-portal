/** First-party storage adapter seams, deliberately excluding the legacy core barrel. */
export type { PersistenceOwner } from '../persistence/owner.js';
export * from '../persistence/runtime.js';
export { PersistenceError } from '../persistence/errors.js';
export * from '../persistence/indexes.js';
export * from '../persistence/storage/prismaAdapter.js';
export type { GridStorageRequest, GridStoragePage } from '../record-graphql/grid-types.js';
export type { StoragePrismaClient } from '../persistence/prisma/client.js';
export { prismaModelRow } from '../persistence/prisma/modelRow.js';
export { storageAuditFields } from '../persistence/storage/auditFields.js';
export { assertJsonValue } from '../persistence/cache/validation.js';
export { normalizePersistenceField } from '../persistence/scalars.js';
export { persistenceStringTimestamps } from '../persistence/timestamps.js';
export { writeGridFSStream } from '../storage/writeGridFSStream.js';
export { ownGridFSDownload } from '../storage/ownGridFSDownload.js';
export { TusStorageManagerDataStore } from '../storage/TusStorageManagerDataStore.js';
export { StorageServiceResponse, StorageMutationResponse } from '../StorageServiceResponse.js';
export { DatastreamServiceResponse } from '../DatastreamServiceResponse.js';
export { Datastream } from '../Datastream.js';
export { Attachment } from '../Attachment.js';
export { isRecordFilterFieldPath } from '../StorageService.js';
export type {
  StorageService,
  RecordQueryOptions,
  DeletionFilters,
  RecordRelationQuery,
  RecordRelationQueryResult,
} from '../StorageService.js';
export type { DatastreamService, DatastreamRequestContext } from '../DatastreamService.js';
export type * as StorageManagerService from '../storage/StorageManager.js';
export type * from '../model/index.js';
export { RBValidationError } from '../model/RBValidationError.js';
export type { RecordRelationshipExpandOptions, RecordRelationshipGraph } from '../RecordsService.js';
export * from '../RecordWriteOptions.js';
export * from '../record-rendition-job.js';
export { recordRepresentationRevision } from '../RecordHttpConcurrency.js';
export { getStorageRepositories } from '../persistence/storage/runtime.js';
export * from '../RecordStorageConcurrency.js';
export { isCanonicalSaveRequestId } from '../RecordSaveResponse.js';
export { normalizeAttachmentStagingFileId } from '../AttachmentStagingIdentity.js';
export { isRecordConcurrencyResolution, isRecordRevision } from '@researchdatabox/sails-ng-common';
export { ExportJSONTransformer } from '../transformers/ExportJSONTransformer.js';
export { normalizeRecordRelations, type NormalizedRecordRelation } from '../config/recordtype.config.js';
export { normalizeRedboxCanonicalJsonV1 } from '../record-contract/canonical-json.js';
export { RECORD_CONTRACT_FORMAT_V1 } from '../record-contract/types.js';
export type * from '../record-contract/types.js';
export { RECORD_SCHEMA_PROBLEM_CODES } from '../record-contract/codes.js';
export {
  isDeletedRecordLifecycleOperation,
  isDeletedRecordLifecycleOperationForState,
  isDeletedRecordLifecycleState,
} from '../model/storage/DeletedRecordModel.js';
export { RecordAuditParams } from '../RecordAuditParams.js';
export { IntegrationAuditParams } from '../IntegrationAuditParams.js';
export { metTriggerCondition } from '../utilities/metTriggerCondition.js';
/** Physical codecs for finite, application-owned institution data migrations. */
export { encodeReference, decodeReference, referenceId } from '../persistence/reference/physical.js';
export { encodeConfiguration, decodeConfiguration } from '../persistence/configuration/physical.js';
export { decodeVocabulary, prepareVocabulary } from '../persistence/vocabulary/physical.js';
export { prismaVocabularyRepositories } from '../persistence/vocabulary/PrismaVocabularyRepositories.js';

export type { RecordTypes } from '../recordTypes/index.js';
import type { Services as StorageManagerServices } from '../storage/StorageManager.js';
import type { Forms } from '../forms/Forms.js';
export type StorageDisks = Pick<StorageManagerServices.StorageManager, 'disk' | 'stagingDisk'>;
export type StorageFormReader = Pick<Forms, 'getFormByName'>;
