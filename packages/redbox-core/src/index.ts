export { assertRelatedDisplayBatchAllowed } from './related-records/normalize-display-writes';
export { normalizeRelatedReferences } from './related-records/references';
export { withoutRuntimeRecordProperties } from './related-records/runtime-record';
export type { RelatedRecordReadContext, RelatedRelationResolutionConfig } from './related-records/types';
export type { RelatedResolutionStatus, RelatedMetadataRecord, RelatedResolutionIssue, RelatedMetadataEntry, RelatedMetadata, RelatedMetadataSelection, RelatedMetadataRequest } from '@researchdatabox/sails-ng-common';

export type { ILogger } from '@researchdatabox/sails-ng-common';
export type {
  JsonValue,
  CacheEntryRecord,
  CacheEntryWrite,
  CacheEntryRepository,
} from './persistence/cache/CacheEntryRepository';
export { assertJsonValue, assertCacheEntryWrite, InvalidCacheEntryError } from './persistence/cache/validation';
export { getCacheEntryRepository } from './persistence/cache/runtime';
import './sails';

export { Attachment } from './Attachment';
export { Controllers } from './CoreController';
export { Services } from './CoreService';
export { Datastream } from './Datastream';
export {
  claimRecordRenditionJob, getRecordRenditionJob, listPreviousRecordRenditions,
  recordRenditionJobKey, registerRecordRenditionJob,
  type RecordRenditionJobKey, type RecordRenditionJobRow, type RecordRenditionJobState
} from './record-rendition-job';
export { StorageServiceResponse, StorageMutationResponse } from './StorageServiceResponse';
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
} from './RecordSaveResponse';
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
} from './RecordSaveResponse';
export { formatRecordFormFingerprint } from './RecordFormFingerprint';
export { emitRecordConcurrencyEvent, recordConcurrencyMetricLabels } from './RecordConcurrencyObservability';
export type {
  RecordConcurrencyEvent,
  RecordConcurrencyEventKind,
  RecordConcurrencyPreconditionResult,
} from './RecordConcurrencyObservability';
export {
  RECORD_HTTP_HEADERS,
  parsePublicRecordConcurrencyRequest,
  recordConcurrencyRequestFailureResponse,
  recordRepresentationConcurrency,
  recordRepresentationRevision,
  recordSaveResultHeaderOption,
  recordSaveResultHeaders,
} from './RecordHttpConcurrency';
export type {
  PublicRecordConcurrencyRequestErrorCode,
  PublicRecordConcurrencyRequestOptions,
  PublicRecordConcurrencyRequestResult,
  RecordRepresentationConcurrency,
} from './RecordHttpConcurrency';
export { normalizeAttachmentStagingFileId } from './AttachmentStagingIdentity';
export {
  INITIAL_RECORD_REVISION,
  RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
  RecordConcurrencyCapabilityError,
  assertFullRecordStorageConcurrencyCapability,
  assertStorageConcurrencyCapabilityForMode,
  hasFullRecordStorageConcurrencyCapability,
  nextRecordRevision,
  normalizeRecordStorageMutationOptions,
} from './RecordStorageConcurrency';
export type {
  RecordMutationPrecondition,
  RecordStorageMutationOptions,
  StorageCapabilityProvider,
  StorageMutationNonApplicationReason,
  StorageServiceCapabilities,
} from './RecordStorageConcurrency';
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
export { formatRecordEntityTag, parseRecordEntityTag } from './RecordEntityTag';
export type {
  ParsedRecordEntityTag,
  RecordEntityTag,
  RecordEntityTagParseFailureReason,
  RecordEntityTagParseResult,
} from './RecordEntityTag';
export { DatastreamServiceResponse } from './DatastreamServiceResponse';

export { DatastreamService } from './DatastreamService';
export { QueueService } from './QueueService';
export { RecordsService, createRecordMetadataDelta } from './RecordsService';
export { HarvestRunService } from './HarvestRunService';
export type { HarvestHistoryRetentionOptions, HarvestHistoryRetentionResult } from './HarvestRunService';
export type {
  RecordRelationshipExpandOptions,
  RecordRelationshipGraph,
  RecordRelationshipEdge,
  RecordMetaWithRelationships,
  LegacyRelatedRecordsResponse,
  RecordMetadataSubmission,
  RecordTypeLookupSummary,
} from './RecordsService';
export { classifyRecordWrite, recordWriteRequiresFormValidation } from './RecordWriteClassification';
export type { RecordWriteClassification } from './RecordWriteClassification';
export { SearchService } from './SearchService';
export {
  StorageService,
  RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS,
  getMissingRecordSchemaStorageCapabilities,
  isRecordFilterFieldPath,
} from './StorageService';
export type {
  FigshareArticleScope,
  RecordQueryOptions,
  RecordRelationQuery,
  RecordRelationQueryResult,
  RecordSchemaStorageCapabilityMethod,
} from './StorageService';
export { RecordAuditParams } from './RecordAuditParams';
export { IntegrationAuditParams } from './IntegrationAuditParams';
export type {
  IntegrationOutcome,
  IntegrationOutcomeSeverity,
  IntegrationStatusSummary,
  IntegrationStatusRecordContext,
  IntegrationOutcomeMapper,
} from './services/IntegrationAuditService';
export * from './model/storage/HarvestRunModel';
export * from './model';
export * from './record-contract';
export * from './decorator';
export { buildInvalidNewRecordError, buildInvalidUpdateRecordError } from './persistence/validationErrors';
export type * from './persistence/rows';

export {
  compareHookPrecedence,
  discoverRedboxHookPackages,
  getHookPrecedenceOrder,
  getHookProcessingOrder,
  readHookLoadPriority,
} from './hooks/hookDiscovery';
export type {
  RedboxHookDiscoveryOptions,
  RedboxHookOrderConfig,
  RedboxHookPackageMetadata,
} from './hooks/hookDiscovery';
export {
  discoverRedboxHookResources,
  getHookAssetRoots,
  getHookViewRoots,
  resolveHookAssetFile,
  resolveHookViewFile,
} from './hooks/hookResources';
export type { RedboxHookResource, ResolvedHookFile } from './hooks/hookResources';

export * from './transformers/ExportJSONTransformer';

export * from './configmodels/ConfigModels';
export * from './configmodels/DashboardSettings';
export * from './services/DashboardLegacyConversion';
export * from './configmodels/MenuConfig';
export * from './configmodels/HomePanelConfig';
export * from './configmodels/AdminSidebarConfig';
export * from './configmodels/FigsharePublishing';
export * from './configmodels/RaidPublishing';
export { mintRaidProgram, runRaidProgram } from './services/raid-v2/runtime';
export * from './services/raid-v2/errors';
export * from './services/raid-v2/tags';
export type * from './services/raid-v2/types';
export * from './configmodels/OniPublishing';
export * from './configmodels/SiemConfiguration';
export {
  DoiPublishing,
  DOI_PUBLISHING_SCHEMA,
  createDefaultBinding,
  fromDoiPublishingFormModel,
  resolveDoiConnectionPassword,
  toDoiPublishingFormModel,
} from './configmodels/DoiPublishing';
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
} from './configmodels/DoiPublishing';
export * from './configmodels/AppConfig.interface';
export * from './configmodels/AuthorizedDomainsEmails';
export * from './configmodels/SystemMessage';

export { Policies } from './policies';

export { FormConfigExports } from './form-config';

import * as Middleware from './middleware/redboxSession';
export { Middleware };

import * as Responses from './responses';
export { Responses };

// Config types and default values
export * from './model/generation/types';
export type { GenerationModelConnectionAttributes, GenerationModelDeploymentAttributes, NewConnection as NewGenerationModelConnection, NewDeployment as NewGenerationModelDeployment } from './model/generation/GenerationModels';
export * from './model/generation/errors';
export { canonicalHash, canonicalJson as canonicalGenerationJson } from './model/generation/canonical';
export * from './model/generation/json-pointer';
export * from './config';
export * from './action-execution';
export { Config, SailsConfig } from './config';

// Bootstrap functions
export { coreBootstrap, preLiftSetup, BootstrapProvider } from './bootstrap';
export { initializeCachePersistence, cleanupCachePersistence } from './persistence/cache/runtime';
export { inspectCachePersistence, ensureCachePersistenceIndex } from './persistence/cache/preflight';
export type { CacheIndexInspection } from './persistence/cache/preflight';
export { CachePersistenceError, DuplicateCacheEntryError } from './persistence/cache/errors';
export { discoverRecordContractContributorRegistry, generateAllShims, mergeRedboxConfig } from './loader/index';
export type { LoaderOptions, GenerateAllShimsResult, RedboxMigration } from './loader/index';
export { createGeneratedBootstrap } from './loader/bootstrapShimRuntime';
export type { GeneratedHookBootstrap } from './loader/bootstrapShimRuntime';
export { runPendingMigrations } from './loader/MigrationRunner';

// Shims for backward compatibility
export * from './shims';

// Sails hooks
export * from './hooks';

// Services
export { ServiceExports } from './services';
export * from './services';

// Controllers
export {
  ControllerExports,
  WebserviceControllerExports,
  ControllerNames,
  WebserviceControllerNames,
} from './controllers';
export * from './controllers';

// Visitors
export * from './visitor/attachment-fields.visitor';
export * from './visitor/client.visitor';
export * from './visitor/construct.visitor';
export * from './visitor/context-variables.visitor';
export * from './visitor/data-value.visitor';
export * from './visitor/json-type-def.visitor';
export * from './visitor/migrate-config-v4-v5.visitor';
export * from './visitor/template.visitor';
export * from './visitor/validator.visitor';
export * from './visitor/vocab-inline.visitor';
export * from './utilities/ContextVariableUtils';
export * from './visitor/visitor-helpers';
export * from './api-routes';

export * from './reporting';
export * from './RecordWriteOptions';
export * from './model/storage/FigshareSyncModel';

export type { PersistenceId, LogicalDatastore, PersistenceGroup, PersistenceResource } from './persistence/types';
export { initializePersistence, cleanupPersistence, registerPersistenceResource } from './persistence/runtime';
export {
  initializeReferencePersistence,
  getReferenceRepositories,
  inspectReferencePersistence,
  ensureReferencePersistenceIndexes,
  registerNamedQueryTarget,
} from './persistence/runtime';
export type {
  ReferenceRepositories,
  Definition,
  BrandedDefinition,
  FormDefinition,
  WorkflowDefinition,
  WorkflowWithForm,
} from './persistence/reference/ReferenceRepositories';
export { assertPersistenceConfiguration } from './persistence/selection';
export type { PersistenceIndex, PersistenceIndexInspection } from './persistence/indexes';
export { inspectPersistenceIndex, ensurePersistenceIndex, requirePersistenceIndex } from './persistence/indexes';

export { PersistenceError } from './persistence/errors';
export type { MigrationExecution, MigrationLedgerRepository } from './persistence/migration/MigrationLedgerRepository';
export {
  initializeMigrationPersistence,
  getMigrationLedgerRepository,
  inspectMigrationPersistence,
  ensureMigrationPersistenceIndex,
} from './persistence/runtime';

export type {
  NamedQueryTargetMetadata,
  NamedQueryRequest,
  NamedQueryPage,
  InstitutionNamedQueryTarget,
} from './persistence/reference/NamedQueryExecution';

export type {
  ConfigurationRepositories,
  AppConfiguration,
  DashboardAggregate,
  TranslationBundle,
  TranslationEntry,
  SecretLeaseRepository,
  SecretLock,
} from './persistence/configuration/ConfigurationRepositories';
export {
  initializeConfigurationPersistence,
  getConfigurationRepositories,
  inspectConfigurationPersistence,
  ensureConfigurationPersistenceIndexes,
} from './persistence/runtime';

export type {
  ProgressRepositories,
  ProgressRow,
  WorkspaceStatus,
  ProgressQuery,
} from './persistence/progress/ProgressRepositories';
export {
  initializeProgressPersistence,
  getProgressRepositories,
  inspectProgressPersistence,
} from './persistence/runtime';

export type {
  HarvestRepositories,
  HarvestRunRow,
  HarvestChunkRow,
  HarvestEventRow,
  HarvestRunLookup,
  HarvestRunFilter,
  HarvestEventFilter,
} from './persistence/harvest/HarvestRepositories';
export {
  initializeHarvestPersistence,
  getHarvestRepositories,
  inspectHarvestPersistence,
  ensureHarvestPersistenceIndexes,
} from './persistence/runtime';

export type {
  SiemRepository,
  SecurityEventRow,
  DeliveryAttemptRow,
  SiemEventFilter,
  SiemAttemptFilter,
} from './persistence/siem/SiemRepository';
export {
  initializeSiemPersistence,
  getSiemRepository,
  inspectSiemPersistence,
  ensureSiemPersistenceIndexes,
} from './persistence/runtime';

export type { FigshareSyncRepository } from './persistence/figshare/FigshareSyncRepository';
export {
  initializeFigsharePersistence,
  getFigshareSyncRepository,
  inspectFigsharePersistence,
  ensureFigsharePersistenceIndexes,
} from './persistence/runtime';

export type {
  AttachmentRepository,
  CounterRepository,
  CounterSnapshot,
  StorageRepositories,
} from './persistence/storage/StorageRepositories';
export { initializeStoragePersistence, getStorageRepositories } from './persistence/storage/runtime';

export { inspectStoragePersistence, ensureStoragePersistenceIndexes } from './persistence/runtime';
// First-party concrete adapter seams; excluded from the hook extension catalogue.
export { mongoDatabase, mongoSessionDatabase, prismaDatabase, persistenceOperation } from './persistence/runtime';
export { storageAuditFields } from './persistence/storage/auditFields';
export { writeGridFSStream } from './storage/writeGridFSStream';
export { ownGridFSDownload } from './storage/ownGridFSDownload';

export { coercePersistenceScalar, normalizePersistenceField } from './persistence/scalars';

// Shared model clock for first-party storage audit codecs.
export { persistenceStringTimestamps } from './persistence/timestamps';

export {
  initializeVocabularyPersistence,
  getVocabularyRepositories,
  inspectVocabularyPersistence,
  ensureVocabularyPersistenceIndexes,
} from './persistence/runtime';
export type {
  VocabularyRepositories,
  VocabularyRow,
  EntryRow,
  SourceRow,
  CategoryRow,
  CrosswalkRow,
  MappingRow,
  SyncRunRow,
} from './persistence/vocabulary/VocabularyRepositories';

export {
  initializeSavedGridPersistence,
  getSavedGridRepository,
  initializeGenerationProfilePersistence,
  initializeGenerationRunPersistence,
  initializeGenerationProvenancePersistence,
  initializeKnowledgePersistence,
  initializeGenerationModelPersistence,
  initializeRenditionJobPersistence,
  initializeExportJobPersistence,
  getGenerationProfileRepository,
  getGenerationRunRepository,
  getGenerationProvenanceRepository,
  getKnowledgeRepository,
  getGenerationModelRepository,
  getRenditionJobRepository,
  getExportJobRepository,
  inspectGenerationProfilePersistence,
  inspectGenerationRunPersistence,
  inspectGenerationProvenancePersistence,
  inspectKnowledgePersistence,
  inspectGenerationModelPersistence,
  inspectRenditionJobPersistence,
  inspectExportJobPersistence,
  ensureGenerationProfilePersistenceIndexes,
  ensureGenerationRunPersistenceIndexes,
  ensureGenerationProvenancePersistenceIndexes,
  ensureKnowledgePersistenceIndexes,
  ensureGenerationModelPersistenceIndexes,
  ensureRenditionJobPersistenceIndexes,
  ensureExportJobPersistenceIndexes,
  initializeEmailPersistence,
  getEmailRepository,
  inspectEmailPersistence,
  ensureEmailPersistenceIndexes,
  initializeBrandingPersistence,
  getBrandingRepository,
  inspectBrandingPersistence,
  ensureBrandingPersistenceIndexes,
} from './persistence/runtime';
export type { GenerationProfileRepository } from './persistence/generation-profile/GenerationProfileRepository';
export type { GenerationRunRepository } from './persistence/generation-run/GenerationRunRepository';
export type { GenerationProvenanceRepository } from './persistence/generation-provenance/GenerationProvenanceRepository';
export type { KnowledgeRepository } from './persistence/knowledge/KnowledgeRepository';
export type { GenerationModelRepository } from './persistence/generation-model/GenerationModelRepository';
export type { RenditionJobRepository } from './persistence/rendition-job/RenditionJobRepository';
export type { ExportJobRepository, ExportScope, ExportFailureTarget } from './persistence/export-job/ExportJobRepository';
export type { SavedGridRepository, StoredGrid } from './persistence/saved-grid/SavedGridRepository';
export type { EmailRepository, Live as EmailLiveRow, DraftRow as EmailDraftRow, EmailHistoryRow } from './persistence/email/EmailRepository';
export type { BrandingRepository, BrandRow, BrandingHistoryRow } from './persistence/branding/BrandingRepository';

// First-party concrete S adapters; no query handles enter storage capability contracts.
export type { StoragePrismaClient } from './persistence/prisma/client';
export {
  prismaRecordSnapshot,
  prismaRecordValues,
  prismaRecordFieldOperations,
  prismaModelFilter,
  persistenceCollections,
  persistenceCollectionIndexes,
  prismaRecordRevisionBatches,
} from './persistence/storage/prismaAdapter';

export {
  initializeIdentityPersistence,
  getIdentityRepositories,
  inspectIdentityPersistence,
  ensureIdentityPersistenceIndexes,
} from './persistence/runtime';
export type { IdentityRepositories, IdentityRows, IdentityRead } from './persistence/identity/IdentityRepositories';

export { prismaModelRow } from './persistence/prisma/modelRow';

export * from './decorators';
export { WaterlineModels } from './waterline-models';
export { ensureFigshareQueueIndexes } from './services/figshare-v2/admin-queue-indexes';
export { figshareArticleReference } from './services/figshare-v2/binding-identity';
export { mongoQueueRecords, type QueueRead as FigshareQueueRead } from './services/figshare-v2/admin-queue-mongo';
export { MongoFigshareAdminPreviewStore, type FigshareAdminPreviewStore } from './services/figshare-v2/admin-preview-store';
export { EmailTemplateError, EmailTemplateConflictError } from './services/EmailTemplateService';
export type { EmailTemplateContent, ResolvedEmailTemplate, EmailTemplateErrorCode } from './services/EmailTemplateService';
export type { EmailRenderContext } from './services/EmailService';

export { isGridQueryError } from './record-graphql/catalogue';
export { MongoRecordCollectionProvider, compileCollectionPipeline } from './record-graphql/mongo';
export type { GridStorageRequest, GridStoragePage, RecordCollectionStorage } from './record-graphql/grid-types';
export type { GenerationRunAttributes, GenerationRunArtifactAttributes } from './model/generation/GenerationRuns';
export type { GenerationFieldProvenanceAttributes } from './model/generation/GenerationProvenance';
