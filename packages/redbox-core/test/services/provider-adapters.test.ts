import { strict as assert } from 'node:assert';
import { setupServiceTestGlobals, cleanupServiceTestGlobals } from './testHelper';
import { Services as EmailHost } from '../../src/services/EmailService';
import { createFigshareConfiguration } from '../../src/integrations/figshare/config';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { FigshareWorkers } from '../../src/integrations/figshare/Workers';
import { nothingLogger } from '@researchdatabox/sails-ng-common';

describe('Integration service registry compatibility', () => {
  beforeEach(() => setupServiceTestGlobals());
  afterEach(() => cleanupServiceTestGlobals());

  for (const [moduleName, className, methods] of [
    ['DoiService', 'Doi', 'init publishDoi publishDoiTrigger publishDoiTriggerSync updateDoiTriggerSync deleteDoi changeDoiState lookupDataciteDois getAuthenticationString addDoiDataToRecord'],
    ['EmailService', 'Email', 'sendMessage buildFromTemplate buildFromTemplateAsync validateExposedConfig buildPreviewContext sendTemplate sendRecordNotification evaluateProperties runTemplate'],
    ['FigshareService', 'FigshareService', 'createUpdateFigshareArticle uploadFilesToFigshareArticle deleteFilesFromRedbox deleteFilesFromRedboxTrigger publishAfterUploadFilesJob queueDeleteFiles queuePublishAfterUploadFiles transitionRecordWorkflowFromFigshareArticlePropertiesJob preparePublication syncMetadata syncAssets syncEmbargo publishIfNeeded writeBack syncRecordWithFigshare init drain validateFigshareRecord wakeFigshareRecord requestFigshareCleanup dispatchSyncJob syncRecordJob'],
    ['HarvestRunService', 'HarvestRunService', 'init drain pruneHistory pruneHistoryJob listRunChunks submitCompatibilityRecords submitLegacyRecords submitChunk listRuns getStatistics getRun runExists listRunEvents'],
    ['OniService', 'OniService', 'exportDataset init getConfig'],
    ['OrcidService', 'Orcids', 'searchOrcid'],
    ['RaidService', 'Raid', 'mintTrigger getContributors buildContribVal mintPostCreateRetryHandler mintRetryJob'],
  ]) {
    it(`constructs ${moduleName} before initialization and exports its public operations`, () => {
      const Service = require('../../src/services/' + moduleName).Services[className];
      const registry = new Service().exports();
      for (const method of ['convertToType', ...methods.split(' ')]) {
        assert.equal(typeof registry[method], 'function', method);
      }
    });
  }

  it('dispatches an inherited email hook with the original receiver', () => {
    class Extension extends EmailHost.Email {
      private readonly prefix = 'extension';
      override runTemplate(template: string, variables: Record<string, unknown>) {
        return this.prefix + '/' + super.runTemplate(template, variables);
      }
    }
    const { runTemplate } = new Extension().exports();
    assert.equal((runTemplate as Extension['runTemplate'])('subject', {}), 'extension/subject');
  });
});

describe('Owned Figshare lifetime and configuration', () => {
  it('waits for admitted work and rejects a second admission after quiescing', async () => {
    const worker = new FigshareWorkers(operation => operation());
    const gate = Promise.withResolvers<void>();
    const admitted = worker.work(() => gate.promise);
    worker.quiesce();
    let drained = false;
    const closing = worker.close().then(() => { drained = true; });
    await assert.rejects(worker.work(async () => undefined), /draining/);
    assert.equal(drained, false);
    gate.resolve();
    await Promise.all([admitted, closing]);
    assert.equal(drained, true);
  });

  it('isolates disabled publishing configuration and never selects production fixtures', () => {
    const publishing = new FigsharePublishing();
    publishing.enabled = false;
    const configuration = createFigshareConfiguration({
      configuration: () => ({ figsharePublishing: publishing }),
      brandById: () => undefined,
      brandByName: () => undefined,
      development: { enabled: true, mode: 'fixture' },
      environment: 'production',
      log: nothingLogger,
    });
    assert.equal(configuration.resolveFigsharePublishingConfig(), null);
    const resolved = configuration.resolveFigsharePublishingConfig(undefined, { requireToken: false, includeDisabled: true });
    assert(resolved);
    assert.equal(resolved.runtime.mode, 'live');
    assert.equal(resolved.runtime.fixtures, undefined);
    resolved.enabled = true;
    assert.equal(publishing.enabled, false);
  });
});
