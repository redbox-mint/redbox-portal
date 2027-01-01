import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as Records } from '../../records/Records.js';
import type { AgendaQueue } from '../../queues/AgendaQueue.js';
import type { createFigshareConfiguration } from './config.js';
import type { createFigshareContext } from './context.js';
import type { createFigshareBindings } from './bindings.js';
import type { createFigshareMetadata } from './metadata.js';
import type { createFigshareAssets } from './assets.js';
import type { createFigshareEmbargo } from './embargo.js';
import type { createFigshareRuntime } from './runtime.js';
import type { createFigshareWorker } from './worker.js';

export interface FigshareInput {
  readonly log: ILogger;
  translate(key: string): string;
  readonly configuration: ReturnType<typeof createFigshareConfiguration>['resolveFigsharePublishingConfig'];
  readonly brandName: ReturnType<typeof createFigshareConfiguration>['getBrandName'];
  readonly context: ReturnType<typeof createFigshareContext>['createRunContext'];
  readonly bindings: Pick<ReturnType<typeof createFigshareBindings>, 'validateHandlebarsTemplate'>;
  readonly mapping: Pick<ReturnType<typeof createFigshareMetadata>, 'buildMetadataPayload'>;
  readonly assets: Pick<ReturnType<typeof createFigshareAssets>, 'syncAssetsPhase'>;
  readonly embargo: ReturnType<typeof createFigshareEmbargo>;
  readonly runtime: Pick<
    ReturnType<typeof createFigshareRuntime>,
    'runBuildMetadataPayload' | 'runSyncMetadataProgram'
  >;
  readonly worker: ReturnType<typeof createFigshareWorker>;
  readonly records: Pick<Records.Records, 'getMeta'>;
  readonly queue: Pick<AgendaQueue, 'scheduleUnique'>;
  work<T>(operation: () => Promise<T>): Promise<T>;
  drain(): Promise<void>;
  close(): Promise<void>;
}
