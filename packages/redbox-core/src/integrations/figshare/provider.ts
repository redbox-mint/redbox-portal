import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as Audits } from '../../queries/IntegrationAudits.js';
import type { AgendaQueue } from '../../queues/AgendaQueue.js';
import type { FigshareLicense } from '../../services/figshare-v2/types.js';
import { makeClientLayer } from '../../services/figshare-v2/http.js';
import { Services as Figshare } from '../Figshare.js';
import { createFigshareConfiguration, type FigshareConfigurationInput } from './config.js';
import { createFigshareContext } from './context.js';
import { createFigshareBindings, type CrosswalkResolver } from './bindings.js';
import { createFigshareMetadata } from './metadata.js';
import { createFigshareAssets, type FigshareAssetsInput } from './assets.js';
import { createFigshareEmbargo } from './embargo.js';
import { createFigshareRuntime } from './runtime.js';
import { createFigshareManagedAssets } from './managed-assets.js';
import { createFigshareWorker } from './worker.js';
import { createFigshareRecord } from './admin-record.js';
import { createFigshareInspection } from './admin-inspection.js';
import { createFigshareQueue } from './admin-queue.js';
import { createFigsharePreview } from './admin-preview.js';
import { createFigshareCommit } from './admin-commit.js';
import { createFigshareAdministration } from './admin.js';
import { createFigshareAudit } from './audit.js';
import { FigshareWorkers } from './Workers.js';
import type { FigshareWorkerInput, FigshareAdminInput } from './worker-input.js';

export interface FigshareProviderInput extends Pick<
  FigshareWorkerInput,
  'records' | 'user' | 'recordType' | 'workflowStep' | 'eligible' | 'store'
> {
  readonly configuration: FigshareConfigurationInput;
  readonly datastream: FigshareAssetsInput['datastream'];
  readonly disks: FigshareAssetsInput['disks'];
  readonly crosswalk: CrosswalkResolver;
  readonly audit: Pick<Audits.IntegrationAuditService, 'startAudit' | 'completeAudit' | 'failAudit'>;
  readonly queue: Pick<AgendaQueue, 'scheduleUnique'>;
  readonly userById?: FigshareAdminInput['userById'];
  readonly brands?: FigshareAdminInput['brands'];
  readonly administrator: FigshareAdminInput['administrator'];
  readonly log: ILogger;
  translate(key: string): string;
  runWork<T>(operation: () => Promise<T>): Promise<T>;
}

/** One selected provider owns its caches, work admission and all publishing paths. */
export function createFigshareProvider(input: FigshareProviderInput) {
  const workers = new FigshareWorkers(operation => input.runWork(operation));
  const licenses = new Map<string, FigshareLicense[]>();
  const configuration = createFigshareConfiguration(input.configuration);
  const context = createFigshareContext({
    brandName: configuration.getBrandName,
    branding: {
      getBrandById: id => input.configuration.brandById(id),
      getBrand: name => input.configuration.brandByName(name),
    },
  });
  const bindings = createFigshareBindings({ crosswalk: input.crosswalk, log: input.log });
  const mappingInput = {
    bindings,
    bindingContext: context.createBindingContext,
    licenseCache: licenses,
    log: input.log,
  };
  const mapping = createFigshareMetadata(mappingInput);
  const assets = createFigshareAssets({ disks: input.disks, datastream: () => input.datastream(), log: input.log });
  const embargo = createFigshareEmbargo(mappingInput);
  const runtime = createFigshareRuntime({
    metadata: mapping,
    brandName: configuration.getBrandName,
    clientLayer: (config, run) => makeClientLayer(config, run, input.log),
  });
  const shared = {
    records: input.records,
    user: (name: string) => input.user(name),
    brandById: (id: string) => input.configuration.brandById(id),
    queue: input.queue,
    configuration: configuration.resolveFigsharePublishingConfig,
    context: context.createRunContext,
    log: input.log,
    store: () => input.store(),
    work: <T>(operation: () => Promise<T>) => workers.work(operation),
  };
  const worker = createFigshareWorker({
    ...shared,
    recordType: (brand, name) => input.recordType(brand, name),
    workflowStep: (type, name) => input.workflowStep(type, name),
    eligible: (...args) => input.eligible(...args),
    assets: createFigshareManagedAssets(assets),
    embargo: embargo.syncEmbargoPhase,
    audit: createFigshareAudit(input.audit),
  });
  const admin: FigshareAdminInput = {
    ...shared,
    userById: input.userById,
    brands: input.brands,
    brandByName: name => input.configuration.brandByName(name),
    publishing: name =>
      (
        input.configuration.configuration(name) as
          | { figsharePublishing?: import('../../configmodels/FigsharePublishing.js').FigsharePublishingConfigData }
          | undefined
      )?.figsharePublishing,
    administrator: roles => input.administrator(roles),
  };
  const record = createFigshareRecord(admin);
  const inspection = createFigshareInspection(admin, record);
  const preview = createFigsharePreview(admin, inspection, record);
  const administration = {
    ...createFigshareAdministration(admin, record),
    ...createFigshareCommit(admin, inspection, preview, record),
    ...createFigshareQueue(admin, inspection, record),
    currentFigshareAdmin: record.currentFigshareAdmin,
    reconcileFigshareDraft: inspection.reconcileFigshareDraft,
    inspectFigshareAdmin: inspection.inspectFigshareAdmin,
  };
  const service = new Figshare.FigshareService({
    ...shared,
    translate: key => input.translate(key),
    brandName: configuration.getBrandName,
    bindings,
    mapping,
    assets,
    embargo,
    runtime,
    worker,
    drain: () => workers.drain(),
    close: async () => {
      await workers.close();
      licenses.clear();
    },
  });
  return {
    service,
    administration,
    quiesce: () => workers.quiesce(),
    drain: () => service.drain(),
    close: () => service.close(),
  };
}
