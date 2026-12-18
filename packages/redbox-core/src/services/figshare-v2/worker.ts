import { createFigshareWorker } from '../../integrations/figshare/worker';
import { getFigshareSyncRepository } from '../../persistence/runtime';
import { figshareWork } from './worker-lifecycle';
import { resolveFigsharePublishingConfig } from './config';
import { createRunContext } from './context';
import { currentExecutionEligible } from './source-intent';
import * as assets from './managed-assets';
import { syncEmbargoPhase } from './embargo';
import * as audit from './audit';

export type { QueuedFigshareService } from '../../integrations/figshare/worker';

// Resolve the active services at dispatch time so hook overrides keep their receiver.
export const { contentHash, getSyncStore, projectionPaths, importRecordIntent, dispatchFigshare, runFigshareWorker } =
  createFigshareWorker({
    get records() { return RecordsService; },
    get log() { return sails.log; },
    get queue() { return AgendaQueueService; },
    store: () => getFigshareSyncRepository(),
    work: operation => figshareWork(sails, operation),
    brandById: id => BrandingService.getBrandById(id),
    user: name => UsersService.getUserWithUsername(name).toPromise(),
    recordType: (brand, name) => RecordTypesService.get(brand, name).toPromise(),
    workflowStep: (type, name) => WorkflowStepsService.get(type, name).toPromise(),
    configuration: resolveFigsharePublishingConfig,
    context: createRunContext,
    eligible: currentExecutionEligible,
    assets,
    audit,
    embargo: syncEmbargoPhase,
  });
