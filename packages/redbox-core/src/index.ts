export { assertRelatedDisplayBatchAllowed } from './related-records/normalize-display-writes.js';
export { normalizeRelatedReferences } from './related-records/references.js';
export { withoutRuntimeRecordProperties } from './related-records/runtime-record.js';
export type { RelatedRecordReadContext, RelatedRelationResolutionConfig } from './related-records/types.js';
export type {
  RelatedResolutionStatus,
  RelatedMetadataRecord,
  RelatedResolutionIssue,
  RelatedMetadataEntry,
  RelatedMetadata,
  RelatedMetadataSelection,
  RelatedMetadataRequest,
} from '@researchdatabox/sails-ng-common';

export type { ILogger } from '@researchdatabox/sails-ng-common';
export type {
  JsonValue,
  CacheEntryRecord,
  CacheEntryWrite,
  CacheEntryRepository,
} from './persistence/cache/CacheEntryRepository.js';
export { assertJsonValue, assertCacheEntryWrite, InvalidCacheEntryError } from './persistence/cache/validation.js';
export { getCacheEntryRepository } from './persistence/cache/runtime.js';

export { Attachment } from './Attachment.js';
export { Services } from './CoreService.js';
export { Datastream } from './Datastream.js';
export { StorageServiceResponse, StorageMutationResponse } from './StorageServiceResponse.js';
export {
  RecordSaveResponse,
  RecordSaveTracker,
  RECORD_VALIDATION_BYPASS_REASONS,
  createRecordSaveContext,
  createRecordSaveSchemaOutcomeMetadata,
  isInternalRecordValidationBypass,
  isRecordSaveContext,
  isCanonicalSaveRequestId,
  isRecordValidationBypassReason,
  normalizeRecordConcurrencyContext,
  parsePublicValidationOperation,
  readSaveRequestId,
  recordSaveDisplayErrors,
  recordSaveFailureStatus,
  recordSaveProblem,
  resolveStorageMutationState,
} from './RecordSaveResponse.js';
export type {
  RecordConcurrencyContext,
  RecordSaveContext,
  RecordSaveContextOptions,
  RecordSaveOperation,
  RecordSaveRouteFamily,
  RecordSaveSchemaOutcomeInput,
  RecordSaveSchemaOutcomeMetadata,
  NormalizedRecordSchemaOperation,
  InternalRecordValidationBypass,
  RecordValidationBypassReason,
  StorageMutationLogger,
  PublicValidationOperationParseResult,
  RecordSaveDisplayError,
} from './RecordSaveResponse.js';
export { formatRecordFormFingerprint } from './RecordFormFingerprint.js';
export { emitRecordConcurrencyEvent, recordConcurrencyMetricLabels } from './RecordConcurrencyObservability.js';
export type {
  RecordConcurrencyEvent,
  RecordConcurrencyEventKind,
  RecordConcurrencyPreconditionResult,
} from './RecordConcurrencyObservability.js';
export {
  RECORD_HTTP_HEADERS,
  parsePublicRecordConcurrencyRequest,
  recordConcurrencyRequestFailureResponse,
  recordRepresentationConcurrency,
  recordRepresentationRevision,
  recordSaveResultHeaderOption,
  recordSaveResultHeaders,
} from './RecordHttpConcurrency.js';
export type {
  PublicRecordConcurrencyRequestErrorCode,
  PublicRecordConcurrencyRequestOptions,
  PublicRecordConcurrencyRequestResult,
  RecordRepresentationConcurrency,
} from './RecordHttpConcurrency.js';
export { normalizeAttachmentStagingFileId } from './AttachmentStagingIdentity.js';
export {
  INITIAL_RECORD_REVISION,
  RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
  RecordConcurrencyCapabilityError,
  assertFullRecordStorageConcurrencyCapability,
  assertStorageConcurrencyCapabilityForMode,
  hasFullRecordStorageConcurrencyCapability,
  nextRecordRevision,
  normalizeRecordStorageMutationOptions,
} from './RecordStorageConcurrency.js';
export type {
  RecordMutationPrecondition,
  RecordStorageMutationOptions,
  StorageCapabilityProvider,
  StorageMutationNonApplicationReason,
  StorageServiceCapabilities,
} from './RecordStorageConcurrency.js';
// Shared concurrency policy/result contracts are re-exported here so server
// code has one import site for record-save contracts.
export {
  DEFAULT_RECORD_CONCURRENT_MODIFICATION_CONFIG,
  DEFAULT_RECORD_CONCURRENT_MODIFICATION_MODE,
  coerceRecordConcurrentModificationConfig,
  isRecordConcurrencyMetadata,
  isRecordConcurrencyProblemCode,
  isRecordConcurrencyResolution,
  isRecordConcurrentModificationConfig,
  isRecordConcurrentModificationMode,
  isRecordEntityTag,
  isRecordFormFingerprint,
  isRecordRevision,
  resolveRecordConcurrentModificationConfig,
  resolveRecordConcurrentModificationMode,
  sanitizeRecordConcurrencyMetadata,
  validateRecordConcurrentModificationConfig,
  RECORD_CONCURRENCY_PROBLEM_CODES,
  RECORD_CONCURRENCY_RESOLUTIONS,
  RECORD_CONCURRENT_MODIFICATION_MODES,
} from '@researchdatabox/sails-ng-common';
export type {
  RecordConcurrencyMetadata,
  RecordConcurrencyProblemCode,
  RecordConcurrencyResolution,
  RecordConcurrentModificationConfigValidation,
} from '@researchdatabox/sails-ng-common';
export { formatRecordEntityTag, parseRecordEntityTag } from './RecordEntityTag.js';
export type {
  ParsedRecordEntityTag,
  RecordEntityTag,
  RecordEntityTagParseFailureReason,
  RecordEntityTagParseResult,
} from './RecordEntityTag.js';
export { DatastreamServiceResponse } from './DatastreamServiceResponse.js';

export type { DatastreamService } from './DatastreamService.js';
export type { QueueService } from './QueueService.js';
export { type RecordsService, createRecordMetadataDelta } from './RecordsService.js';
export type { HarvestRunService } from './HarvestRunService.js';
export type {
  RecordRelationshipExpandOptions,
  RecordRelationshipGraph,
  RecordRelationshipEdge,
  RecordMetaWithRelationships,
  LegacyRelatedRecordsResponse,
  RecordMetadataSubmission,
  RecordTypeLookupSummary,
} from './RecordsService.js';
export { classifyRecordWrite, recordWriteRequiresFormValidation } from './RecordWriteClassification.js';
export type { RecordWriteClassification } from './RecordWriteClassification.js';
export type { SearchService } from './SearchService.js';
export {
  type StorageService,
  RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS,
  getMissingRecordSchemaStorageCapabilities,
} from './StorageService.js';
export type { RecordSchemaStorageCapabilityMethod } from './StorageService.js';
export { RecordAuditParams } from './RecordAuditParams.js';
export { IntegrationAuditParams } from './IntegrationAuditParams.js';
export type {
  IntegrationOutcome,
  IntegrationOutcomeSeverity,
  IntegrationStatusSummary,
  IntegrationStatusRecordContext,
  IntegrationOutcomeMapper,
} from './queries/IntegrationAudits.js';
export * from './model/storage/HarvestRunModel.js';
export * from './model/index.js';
export * from './record-contract/index.js';
export * from './decorator/index.js';
export { buildInvalidNewRecordError, buildInvalidUpdateRecordError } from './persistence/validationErrors.js';
export type * from './persistence/rows/index.js';

export * from './transformers/ExportJSONTransformer.js';

export * from './configuration/ConfigModelRegistry.js';
export * from './configmodels/DashboardSettings.js';
export * from './dashboards/DashboardLegacyConversion.js';
export * from './configmodels/MenuConfig.js';
export * from './configmodels/HomePanelConfig.js';
export * from './configmodels/AdminSidebarConfig.js';
export * from './configmodels/FigsharePublishing.js';
export * from './configmodels/RaidPublishing.js';
export { mintRaidProgram, runRaidProgram } from './services/raid-v2/runtime.js';
export * from './services/raid-v2/errors.js';
export * from './services/raid-v2/tags.js';
export type * from './services/raid-v2/types.js';
export * from './configmodels/OniPublishing.js';
export * from './configmodels/SiemConfiguration.js';
export {
  DoiPublishing,
  DOI_PUBLISHING_SCHEMA,
  createDefaultBinding,
  fromDoiPublishingFormModel,
  resolveDoiConnectionPassword,
  toDoiPublishingFormModel,
} from './configmodels/DoiPublishing.js';
export type {
  DoiPublishingConfigData,
  DoiPublishingFormData,
  DoiProfile,
  DoiProfileFormEntry,
  DoiCreatorMapping,
  DoiContributorMapping,
  DoiTitleMapping,
  DoiSubjectMapping,
  DoiDateMapping,
  DoiIdentifierMapping,
  DoiRelatedIdentifierMapping,
  DoiRightsMapping,
  DoiDescriptionMapping,
  DoiGeoLocationMapping,
  DoiFundingReferenceMapping,
  DoiRelatedItemMapping,
} from './configmodels/DoiPublishing.js';
export * from './configmodels/AppConfig.interface.js';
export * from './configmodels/AuthorizedDomainsEmails.js';
export * from './configmodels/SystemMessage.js';

export { FormConfigExports } from './form-config/index.js';

// Config types and default values
export * from './config/index.js';
export * from './reporting/index.js';
export * as ReportingService from './services/ReportingService.js';
export * from './action-execution/index.js';
export { Config } from './config/index.js';

// Shims for backward compatibility
export * from './shims/index.js';

// Services
export * from './services/index.js';

// Visitors
export * from './visitor/attachment-fields.visitor.js';
export * from './visitor/client.visitor.js';
export * from './visitor/construct.visitor.js';
export * from './visitor/context-variables.visitor.js';
export * from './visitor/data-value.visitor.js';
export * from './visitor/json-type-def.visitor.js';
export * from './visitor/migrate-config-v4-v5.visitor.js';
export * from './visitor/template.visitor.js';
export * from './visitor/validator.visitor.js';
export * from './visitor/vocab-inline.visitor.js';
export * from './utilities/ContextVariableUtils.js';
export * from './visitor/visitor-helpers.js';
export * from './api-routes/index.js';

export * from './RecordWriteOptions.js';
export * from './record-rendition-job.js';
export * from './model/storage/FigshareSyncModel.js';

export type { PersistenceId, LogicalDatastore, PersistenceGroup, PersistenceResource } from './persistence/types.js';
export type { PersistenceOwner, PersistenceConfiguration } from './persistence/owner.js';
export { initializePersistence, cleanupPersistence, registerPersistenceResource } from './persistence/runtime.js';
export {
  initializeReferencePersistence,
  getReferenceRepositories,
  inspectReferencePersistence,
  ensureReferencePersistenceIndexes,
  registerNamedQueryTarget,
} from './persistence/runtime.js';
export type {
  ReferenceRepositories,
  Definition,
  BrandedDefinition,
  FormDefinition,
  WorkflowDefinition,
  WorkflowWithForm,
} from './persistence/reference/ReferenceRepositories.js';
export { assertPersistenceConfiguration } from './persistence/selection.js';
export type { PersistenceIndex, PersistenceIndexInspection } from './persistence/indexes.js';
export { inspectPersistenceIndex, ensurePersistenceIndex, requirePersistenceIndex } from './persistence/indexes.js';

export { PersistenceError } from './persistence/errors.js';
export type {
  MigrationExecution,
  MigrationLedgerRepository,
} from './persistence/migration/MigrationLedgerRepository.js';
export {
  initializeMigrationPersistence,
  getMigrationLedgerRepository,
  inspectMigrationPersistence,
  ensureMigrationPersistenceIndex,
} from './persistence/runtime.js';

export type {
  NamedQueryTargetMetadata,
  NamedQueryRequest,
  NamedQueryPage,
  InstitutionNamedQueryTarget,
} from './persistence/reference/NamedQueryExecution.js';

export type {
  ConfigurationRepositories,
  AppConfiguration,
  DashboardAggregate,
  TranslationBundle,
  TranslationEntry,
  SecretLeaseRepository,
  SecretLock,
} from './persistence/configuration/ConfigurationRepositories.js';
export {
  initializeConfigurationPersistence,
  getConfigurationRepositories,
  inspectConfigurationPersistence,
  ensureConfigurationPersistenceIndexes,
} from './persistence/runtime.js';

export type {
  ProgressRepositories,
  ProgressRow,
  WorkspaceStatus,
  ProgressQuery,
} from './persistence/progress/ProgressRepositories.js';
export {
  initializeProgressPersistence,
  getProgressRepositories,
  inspectProgressPersistence,
} from './persistence/runtime.js';

export type {
  HarvestRepositories,
  HarvestRunRow,
  HarvestChunkRow,
  HarvestEventRow,
  HarvestRunLookup,
  HarvestRunFilter,
  HarvestEventFilter,
} from './persistence/harvest/HarvestRepositories.js';
export {
  initializeHarvestPersistence,
  getHarvestRepositories,
  inspectHarvestPersistence,
  ensureHarvestPersistenceIndexes,
} from './persistence/runtime.js';

export type {
  SiemRepository,
  SecurityEventRow,
  DeliveryAttemptRow,
  SiemEventFilter,
  SiemAttemptFilter,
} from './persistence/siem/SiemRepository.js';
export {
  initializeSiemPersistence,
  getSiemRepository,
  inspectSiemPersistence,
  ensureSiemPersistenceIndexes,
} from './persistence/runtime.js';

export type { GenerationRepository } from './persistence/generation/GenerationRepository.js';
export { initializeGenerationPersistence, getGenerationRepository } from './persistence/generation/runtime.js';
export type { FigshareSyncRepository } from './persistence/figshare/FigshareSyncRepository.js';
export {
  initializeFigsharePersistence,
  getFigshareSyncRepository,
  inspectFigsharePersistence,
  ensureFigsharePersistenceIndexes,
} from './persistence/runtime.js';

export type {
  AttachmentRepository,
  CounterRepository,
  CounterSnapshot,
  StorageRepositories,
} from './persistence/storage/StorageRepositories.js';
export { initializeStoragePersistence, getStorageRepositories } from './persistence/storage/runtime.js';

export { inspectStoragePersistence, ensureStoragePersistenceIndexes } from './persistence/runtime.js';
// First-party concrete adapter seams; excluded from the hook extension catalogue.
export { mongoDatabase, mongoSessionDatabase, prismaDatabase, persistenceOperation } from './persistence/runtime.js';
export { storageAuditFields } from './persistence/storage/auditFields.js';
export { writeGridFSStream } from './storage/writeGridFSStream.js';
export { ownGridFSDownload } from './storage/ownGridFSDownload.js';

export { coercePersistenceScalar, normalizePersistenceField } from './persistence/scalars.js';

// Shared model clock for first-party storage audit codecs.
export { persistenceStringTimestamps } from './persistence/timestamps.js';

export {
  initializeVocabularyPersistence,
  getVocabularyRepositories,
  inspectVocabularyPersistence,
  ensureVocabularyPersistenceIndexes,
} from './persistence/runtime.js';
export type {
  VocabularyRepositories,
  VocabularyRow,
  EntryRow,
  SourceRow,
  CategoryRow,
  CrosswalkRow,
  MappingRow,
  SyncRunRow,
} from './persistence/vocabulary/VocabularyRepositories.js';

export {
  initializeBrandingPersistence,
  getBrandingRepository,
  inspectBrandingPersistence,
  ensureBrandingPersistenceIndexes,
} from './persistence/runtime.js';
export type { BrandingRepository, BrandRow, BrandingHistoryRow } from './persistence/branding/BrandingRepository.js';

// First-party concrete S adapters; no query handles enter storage capability contracts.
export type { StoragePrismaClient } from './persistence/prisma/client.js';
export {
  prismaRecordSnapshot,
  prismaRecordValues,
  prismaRecordFieldOperations,
  prismaModelFilter,
  persistenceCollections,
  persistenceCollectionIndexes,
  prismaRecordRevisionBatches,
} from './persistence/storage/prismaAdapter.js';

export {
  initializeIdentityPersistence,
  getIdentityRepositories,
  inspectIdentityPersistence,
  ensureIdentityPersistenceIndexes,
} from './persistence/runtime.js';
export type { IdentityRepositories, IdentityRows, IdentityRead } from './persistence/identity/IdentityRepositories.js';

export { prismaModelRow } from './persistence/prisma/modelRow.js';

export type { McpAdapterInput, McpAdapter, CreateMcpAdapter } from './application/portal/mcpAdapter.js';
