import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { stub } from 'sinon';
import { record } from '../../src/config/record.config';
import { jsonld } from '../../src/config/jsonld.config';
import type { RecordPipelineInput } from '../../src/records/Records';

export function recordPipelineFixture() {
  return {
    config: { record: structuredClone(record), jsonld },
    log: nothingLogger,
    users: { getUserWithUsername: stub() },
    storageService: {
      getMeta: stub(), create: stub(), updateMeta: stub(), createRecordAudit: stub(), getCapabilities: stub(),
      createBatch: stub(), provideUserAccessAndRemovePendingAccess: stub(), getRelatedRecords: stub(),
      delete: stub(), updateNotificationLog: stub(), restoreRecord: stub(), destroyDeletedRecord: stub(),
      getDeletedRecordMeta: stub(), getRecords: stub(), getDeletedRecords: stub(), exportAllPlans: stub(),
      exists: stub(), getRecordAudit: stub(), getIntegrationAudit: stub(),
    },
    searchService: { index: stub(), searchFuzzy: stub(), remove: stub(), searchAdvanced: stub() },
    queueService: { now: stub(), every: stub(), schedule: stub(), scheduleUnique: stub() },
    datastreamService: {
      listDatastreams: stub(), addDatastreams: stub(), updateDatastream: stub(), removeDatastream: stub(),
      addDatastream: stub(), addAndRemoveDatastreams: stub(), getDatastream: stub(),
    },
    repository: { records: { find: stub(), count: stub() } },
    branding: { getDefault: stub(), getBrandById: stub(), getBrand: stub() },
    recordTypes: { get: stub() },
    workflows: {
      getFirst: stub(), get: stub(), getAllForRecordType: stub(), getAllForRecordTypeIncludingHidden: stub(),
    },
    forms: { getFormByName: stub(), getForm: stub(), buildClientFormConfig: stub() },
    consistency: { projectMetadataClientFormConfig: stub() },
    evaluateContextVariables: () => ({}),
    roles: { getRole: stub() },
    stagingDisk: stub(),
    translation: { t: key => key },
    prepareSourceIntent: stub(),
    wakeFigshareRecord: stub(),
    resolveHook: stub(),
    emitSecurityEvent: stub(),
  } satisfies RecordPipelineInput;
}
