import { assertRelatedDisplayBatchAllowed } from '@researchdatabox/redbox-core/extensions/storage';
import type { StorageOwner, StoragePorts } from './StorageProtocol';
import { PrismaStorage as StorageProtocol } from './StorageProtocol';
import { guardPrismaStorage } from './guardPrismaStorage';
import { runtimeReportingRegistry } from '@researchdatabox/redbox-core';

export { guardPrismaStorage };

/** Sails comparison adapter. Resolve its services only when the operation needs them. */
export class PrismaStorage extends StorageProtocol {
  constructor(app: StorageOwner, ports?: StoragePorts) {
    super(app, ports ?? {
      preflightRelatedBatch: (type, rows) => assertRelatedDisplayBatchAllowed(type, rows),
      queueAccess: {
        hasViewAccess: (...args) => RecordsService.hasViewAccess(...args),
        hasEditAccess: (...args) => RecordsService.hasEditAccess(...args),
      },
      get log() { return sails.log; },
      get recordTypes() { return RecordTypesService; },
      get forms() { return FormsService; },
      get disks() { return StorageManagerService; },
      translate: key => TranslationService.t(key),
      get exportMaxRecords() { return sails.config.record.export.maxRecords; },
      reportingRegistry: runtimeReportingRegistry,
    });
  }
}

export async function createPrismaStorage(app: StorageOwner, ports?: StoragePorts): Promise<PrismaStorage> {
  const repository = new PrismaStorage(app, ports);
  await repository.init();
  return guardPrismaStorage(app, repository);
}
