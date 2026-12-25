import { assertRelatedDisplayBatchAllowed } from '@researchdatabox/redbox-core/extensions/storage';
import type { StoragePorts } from '../../src/persistence/StorageProtocol';
import { hasViewAccess, hasEditAccess } from '@researchdatabox/redbox-core/dist/records/access';
import { stub } from 'sinon';
import { of } from 'rxjs';

export function storageOwner(datastores: Record<string, unknown> = {}) {
  return {
    config: { datastores, storage: { mongodb: { indices: [] } }, record: { export: { maxRecords: 10 } } },
    log: { verbose() {}, debug() {}, info() {}, warn() {}, error() {}, trace() {} },
  };
}

function unexpected(): never { throw new Error('Unexpected storage fixture dependency'); }

export function storageDoubles() {
  return {
    RecordTypesService: { get: stub().returns(of(null)) },
    FormsService: { getFormByName: stub().returns(of(null)) },
    WorkflowStepsService: { getAllForRecordType: stub().returns(of([])) },
    BrandingService: { getDefault: stub().returns(null) },
    StorageManagerService: { disk: stub().callsFake(unexpected), stagingDisk: stub().callsFake(unexpected) },
    TranslationService: { t: stub().callsFake(unexpected) },
    RecordsService: { hasViewAccess, hasEditAccess },
  };
}

type Batch = Parameters<typeof assertRelatedDisplayBatchAllowed>[2];
type Owner = { log: StoragePorts['log']; config: Batch['config'] & { record?: { export: { maxRecords: number } }; log?: unknown } };

export function storagePorts(app: Owner, doubles = storageDoubles()): StoragePorts {
  return {
    preflightRelatedBatch: (type, rows) => assertRelatedDisplayBatchAllowed(type, rows, {
      config: app.config,
      forms: { getFormByName: doubles.FormsService.getFormByName, buildClientFormConfig: unexpected },
      recordTypes: doubles.RecordTypesService,
      workflows: doubles.WorkflowStepsService,
      branding: doubles.BrandingService,
      consistency: { projectMetadataClientFormConfig: unexpected },
      evaluateContextVariables: unexpected,
    }),
    get queueAccess() { return doubles.RecordsService; },
    get log() { return app.log; },
    get recordTypes() { return doubles.RecordTypesService; },
    get forms() { return doubles.FormsService; },
    get disks() { return doubles.StorageManagerService; },
    translate: key => doubles.TranslationService.t(key),
    get exportMaxRecords() { return app.config.record?.export.maxRecords ?? 10; },
  };
}
