import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as Records } from '../../records/Records.js';
import type { UserModel } from '../../model/storage/UserModel.js';
import type { BrandingModel } from '../../model/storage/BrandingModel.js';
import type { RecordTypeModel } from '../../model/storage/RecordTypeModel.js';
import type { WorkflowDefinition } from '../../persistence/reference/ReferenceRepositories.js';
import type { FigshareSyncStore } from '../../services/figshare-v2/sync-store.js';
import type { FigshareSourceIntents } from '../../records/FigshareSourceIntents.js';
import type { AgendaQueue } from '../../queues/AgendaQueue.js';
import type { createFigshareConfiguration } from './config.js';
import type { createFigshareContext } from './context.js';
import type { createFigshareManagedAssets } from './managed-assets.js';
import type { createFigshareEmbargo } from './embargo.js';
import type { createFigshareAudit } from './audit.js';

export interface FigshareWorkerInput {
  readonly records: Pick<
    Records.Records,
    | 'getMeta'
    | 'hasViewAccess'
    | 'getFigshareIntentStorage'
    | 'hasEditAccess'
    | 'setRecordFields'
    | 'updateMetaInternal'
  >;
  brandById(id: string): BrandingModel | undefined;
  user(name: string): Promise<UserModel | null | undefined>;
  recordType(brand: BrandingModel, name: string): Promise<RecordTypeModel | null | undefined>;
  workflowStep(type: RecordTypeModel, name: string): Promise<WorkflowDefinition | null | undefined>;
  readonly queue: Pick<AgendaQueue, 'scheduleUnique'>;
  readonly configuration: ReturnType<typeof createFigshareConfiguration>['resolveFigsharePublishingConfig'];
  readonly context: ReturnType<typeof createFigshareContext>['createRunContext'];
  readonly assets: ReturnType<typeof createFigshareManagedAssets>;
  readonly embargo: ReturnType<typeof createFigshareEmbargo>['syncEmbargoPhase'];
  readonly eligible: FigshareSourceIntents['currentExecutionEligible'];
  readonly audit: ReturnType<typeof createFigshareAudit>;
  readonly log: ILogger;
  store(): FigshareSyncStore;
  work<T>(operation: () => Promise<T>): Promise<T>;
}

export interface FigshareAdminInput extends Pick<
  FigshareWorkerInput,
  'records' | 'brandById' | 'user' | 'configuration' | 'context' | 'log' | 'store' | 'work'
> {
  userById?(id: string): Promise<UserModel | null | undefined>;
  brands?(): string[];
  brandByName?(name: string): BrandingModel | undefined;
  publishing?(
    name: string
  ): import('../../configmodels/FigsharePublishing.js').FigsharePublishingConfigData | undefined;
  administrator(roles: UserModel['roles']): unknown;
}
