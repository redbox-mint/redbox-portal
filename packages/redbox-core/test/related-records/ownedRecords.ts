import { stub } from 'sinon';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { record } from '../../src/config/record.config';
import { jsonld } from '../../src/config/jsonld.config';
import { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } from '../../src/RecordStorageConcurrency';
import type { RecordPipelineInput } from '../../src/records/Records';

export function relatedPipeline(getMeta = stub(), get = stub()): RecordPipelineInput {
  const brand = Object.assign(new BrandingModel(), { id: 'brand', name: 'default' });
  return {
    config: { jsonld, record: structuredClone(record), reusableFormDefinitions: {}, auth: { defaultPortal: 'rdmp' } },
    log: nothingLogger,
    storageService: {
      getMeta, create: stub(), updateMeta: stub(), createRecordAudit: stub(),
      getCapabilities: stub().returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION }),
      createBatch: stub(), provideUserAccessAndRemovePendingAccess: stub(), getRelatedRecords: stub(),
      delete: stub(), updateNotificationLog: stub(), restoreRecord: stub(), destroyDeletedRecord: stub(),
      getDeletedRecordMeta: stub(), getRecords: stub(), getDeletedRecords: stub(), exportAllPlans: stub(),
      exists: stub(), getRecordAudit: stub(), getIntegrationAudit: stub(),
    },
    searchService: { index: stub().resolves(true), searchFuzzy: stub(), remove: stub(), searchAdvanced: stub() },
    queueService: { now: stub().resolves(), every: stub(), schedule: stub(), scheduleUnique: stub() },
    datastreamService: {
      listDatastreams: stub().resolves([]), addDatastreams: stub(), updateDatastream: stub(),
      removeDatastream: stub(), addDatastream: stub(), addAndRemoveDatastreams: stub(), getDatastream: stub(),
    },
    repository: { records: { find: stub(), count: stub() } },
    branding: { getDefault: () => brand, getBrandById: () => brand, getBrand: () => brand },
    recordTypes: { get },
    workflows: {
      getFirst: stub(), get: stub(),
      getAllForRecordType: stub(),
      getAllForRecordTypeIncludingHidden: stub(),
    },
    forms: { getFormByName: stub(), getForm: stub().resolves({ name: 'edit' }), buildClientFormConfig: stub() },
    consistency: { projectMetadataClientFormConfig: stub() }, evaluateContextVariables: () => ({}),
    validation: { resolve: stub() }, roles: { getRole: stub().callsFake((_brand, name) => ({ id: name, name })) }, users: { getUserWithUsername: stub() },
    stagingDisk: stub(), translation: { t: key => key }, prepareSourceIntent: stub(),
    wakeFigshareRecord: stub().resolves(), resolveHook: stub(), emitSecurityEvent: stub(),
  };
}
