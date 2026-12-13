export * from './SavedGrid';
import { SavedGridWLDef } from './SavedGrid';
import { RecordRenditionJobWLDef } from './RecordRenditionJob';
export * from './AttachmentAccessAudit';
export * from './AttachmentMetadata';
export * from './AppConfig';
export * from './AsynchProgress';
export * from './ExportJob';
export * from './BrandingConfig';
export * from './BrandingConfigHistory';
export * from './CacheEntry';
export * from './Counter';
export * from './DashboardConfiguration';
export * from './DashboardType';
export * from './FigshareVocabularyCategory';
export * from './FigshareVocabularyCrosswalk';
export * from './FigshareVocabularyCrosswalkMapping';
export * from './FigshareVocabularySource';
export * from './FigshareVocabularySyncRun';
export * from './FigshareSync';
export * from './EmailTemplate';
export * from './EmailTemplateDraft';
export * from './EmailTemplateHistory';
export * from './Form';
export * from './HarvestRecordEvent';
export * from './HarvestRun';
export * from './HarvestRunChunk';
export * from './I18nBundle';
export * from './I18nTranslation';
export * from './Migration';
export * from './NamedQuery';
export * from './PathRule';
export * from './RecordType';
export * from './RBReport';
export * from './Role';
export * from './SecurityEvent';
export * from './SiemDeliveryAttempt';
export * from './ThemeConfig';
export * from './User';
export * from './UserLink';
export * from './UserAudit';
export * from './Vocabulary';
export * from './VocabularyEntry';
export * from './WorkflowStep';
export * from './WorkspaceApp';
export * from './WorkspaceAsync';
export * from './WorkspaceType';
export * from './GenerationProfile';
export * from './GenerationProfileVersion';
export * from './GenerationBinding';
export * from './GenerationModelConnection';
export * from './GenerationModelDeployment';
export * from './KnowledgeCollection';
export * from './KnowledgeCollectionVersion';
export * from './KnowledgeDocument';
export * from './KnowledgeChunk';
export * from './GenerationRun';
export * from './GenerationRunArtifact';
export * from './GenerationFieldProvenance';

// Re-export Waterline model definitions for convenience
import { AttachmentAccessAuditWLDef } from './AttachmentAccessAudit';
import { AttachmentMetadataWLDef } from './AttachmentMetadata';
import { AppConfigWLDef } from './AppConfig';
import { AsynchProgressWLDef } from './AsynchProgress';
import { ExportJobWLDef } from './ExportJob';
import { BrandingConfigWLDef } from './BrandingConfig';
import { BrandingConfigHistoryWLDef } from './BrandingConfigHistory';
import { CacheEntryWLDef } from './CacheEntry';
import { CounterWLDef } from './Counter';
import { DashboardConfigurationWLDef } from './DashboardConfiguration';
import { DashboardTypeWLDef } from './DashboardType';
import { FigshareVocabularyCategoryWLDef } from './FigshareVocabularyCategory';
import { FigshareVocabularyCrosswalkWLDef } from './FigshareVocabularyCrosswalk';
import { FigshareVocabularyCrosswalkMappingWLDef } from './FigshareVocabularyCrosswalkMapping';
import { FigshareVocabularySourceWLDef } from './FigshareVocabularySource';
import { FigshareVocabularySyncRunWLDef } from './FigshareVocabularySyncRun';
import { FigshareSyncWLDef } from './FigshareSync';
import { EmailTemplateDraftWLDef } from './EmailTemplateDraft';
import { EmailTemplateHistoryWLDef } from './EmailTemplateHistory';
import { EmailTemplateWLDef } from './EmailTemplate';
import { FormWLDef } from './Form';
import { HarvestRecordEventWLDef } from './HarvestRecordEvent';
import { HarvestRunWLDef } from './HarvestRun';
import { HarvestRunChunkWLDef } from './HarvestRunChunk';
import { I18nBundleWLDef } from './I18nBundle';
import { I18nTranslationWLDef } from './I18nTranslation';
import { MigrationWLDef } from './Migration';
import { NamedQueryWLDef } from './NamedQuery';
import { PathRuleWLDef } from './PathRule';
import { RecordTypeWLDef } from './RecordType';
import { ReportWLDef } from './RBReport';
import { RoleWLDef } from './Role';
import { SecurityEventWLDef } from './SecurityEvent';
import { SiemDeliveryAttemptWLDef } from './SiemDeliveryAttempt';
import { ThemeConfigWLDef } from './ThemeConfig';
import { UserWLDef } from './User';
import { UserLinkWLDef } from './UserLink';
import { UserAuditWLDef } from './UserAudit';
import { VocabularyWLDef } from './Vocabulary';
import { VocabularyEntryWLDef } from './VocabularyEntry';
import { WorkflowStepWLDef } from './WorkflowStep';
import { WorkspaceAppWLDef } from './WorkspaceApp';
import { WorkspaceAsyncWLDef } from './WorkspaceAsync';
import { WorkspaceTypeWLDef } from './WorkspaceType';
import { GenerationProfileWLDef } from './GenerationProfile';
import { GenerationProfileVersionWLDef } from './GenerationProfileVersion';
import { GenerationBindingWLDef } from './GenerationBinding';
import { GenerationModelConnectionWLDef } from './GenerationModelConnection';
import { GenerationModelDeploymentWLDef } from './GenerationModelDeployment';
import { KnowledgeCollectionWLDef } from './KnowledgeCollection';
import { KnowledgeCollectionVersionWLDef } from './KnowledgeCollectionVersion';
import { KnowledgeDocumentWLDef } from './KnowledgeDocument';
import { KnowledgeChunkWLDef } from './KnowledgeChunk';
import { GenerationRunWLDef } from './GenerationRun';
import { GenerationRunArtifactWLDef } from './GenerationRunArtifact';
import { GenerationFieldProvenanceWLDef } from './GenerationFieldProvenance';

// Consolidated Models map for hook-based loader
// Note: Record, DeletedRecord, RecordAudit are provided by storage hooks
// and registered via the core-loader's registerModels() mechanism
export const WaterlineModels = {
  SavedGrid: SavedGridWLDef,
  RecordRenditionJob: RecordRenditionJobWLDef,
  AttachmentAccessAudit: AttachmentAccessAuditWLDef,
  AttachmentMetadata: AttachmentMetadataWLDef,
  AppConfig: AppConfigWLDef,
  AsynchProgress: AsynchProgressWLDef,
  ExportJob: ExportJobWLDef,
  BrandingConfig: BrandingConfigWLDef,
  BrandingConfigHistory: BrandingConfigHistoryWLDef,
  CacheEntry: CacheEntryWLDef,
  Counter: CounterWLDef,
  DashboardConfiguration: DashboardConfigurationWLDef,
  DashboardType: DashboardTypeWLDef,
  FigshareVocabularyCategory: FigshareVocabularyCategoryWLDef,
  FigshareVocabularyCrosswalk: FigshareVocabularyCrosswalkWLDef,
  FigshareVocabularyCrosswalkMapping: FigshareVocabularyCrosswalkMappingWLDef,
  FigshareVocabularySource: FigshareVocabularySourceWLDef,
  FigshareVocabularySyncRun: FigshareVocabularySyncRunWLDef,
  FigshareSync: FigshareSyncWLDef,
  EmailTemplate: EmailTemplateWLDef,
  EmailTemplateDraft: EmailTemplateDraftWLDef,
  EmailTemplateHistory: EmailTemplateHistoryWLDef,
  Form: FormWLDef,
  HarvestRecordEvent: HarvestRecordEventWLDef,
  HarvestRun: HarvestRunWLDef,
  HarvestRunChunk: HarvestRunChunkWLDef,
  I18nBundle: I18nBundleWLDef,
  I18nTranslation: I18nTranslationWLDef,
  Migration: MigrationWLDef,
  NamedQuery: NamedQueryWLDef,
  PathRule: PathRuleWLDef,
  RecordType: RecordTypeWLDef,
  RBReport: ReportWLDef,
  Role: RoleWLDef,
  SecurityEvent: SecurityEventWLDef,
  SiemDeliveryAttempt: SiemDeliveryAttemptWLDef,
  ThemeConfig: ThemeConfigWLDef,
  User: UserWLDef,
  UserLink: UserLinkWLDef,
  UserAudit: UserAuditWLDef,
  Vocabulary: VocabularyWLDef,
  VocabularyEntry: VocabularyEntryWLDef,
  WorkflowStep: WorkflowStepWLDef,
  WorkspaceApp: WorkspaceAppWLDef,
  WorkspaceAsync: WorkspaceAsyncWLDef,
  WorkspaceType: WorkspaceTypeWLDef,
  GenerationProfile: GenerationProfileWLDef,
  GenerationProfileVersion: GenerationProfileVersionWLDef,
  GenerationBinding: GenerationBindingWLDef,
  GenerationModelConnection: GenerationModelConnectionWLDef,
  GenerationModelDeployment: GenerationModelDeploymentWLDef,
  KnowledgeCollection: KnowledgeCollectionWLDef,
  KnowledgeCollectionVersion: KnowledgeCollectionVersionWLDef,
  KnowledgeDocument: KnowledgeDocumentWLDef,
  KnowledgeChunk: KnowledgeChunkWLDef,
  GenerationRun: GenerationRunWLDef,
  GenerationRunArtifact: GenerationRunArtifactWLDef,
  GenerationFieldProvenance: GenerationFieldProvenanceWLDef,
};
