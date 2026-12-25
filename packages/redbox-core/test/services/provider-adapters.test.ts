import { strict as assert } from 'node:assert';
import { Services as EmailHost } from '../../src/integrations/Email';
import { createFigshareConfiguration } from '../../src/integrations/figshare/config';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { FigshareWorkers } from '../../src/integrations/figshare/Workers';
import { nothingLogger } from '@researchdatabox/sails-ng-common';

describe('Owned integration operations', () => {
  const unused = new Proxy({}, { get() { throw new Error('unexpected dependency read before initialization'); } });
  for (const [moduleName, className, methods] of [
    ['integrations/Doi', 'Doi', 'publishDoi publishDoiTrigger publishDoiTriggerSync updateDoiTriggerSync deleteDoi changeDoiState lookupDataciteDois getAuthenticationString addDoiDataToRecord'],
    ['integrations/Email', 'Email', 'sendMessage buildFromTemplate buildFromTemplateAsync validateExposedConfig buildPreviewContext sendTemplate sendRecordNotification evaluateProperties runTemplate'],
    ['integrations/Figshare', 'FigshareService', 'createUpdateFigshareArticle uploadFilesToFigshareArticle deleteFilesFromRedbox deleteFilesFromRedboxTrigger publishAfterUploadFilesJob queueDeleteFiles queuePublishAfterUploadFiles transitionRecordWorkflowFromFigshareArticlePropertiesJob preparePublication syncMetadata syncAssets syncEmbargo publishIfNeeded writeBack syncRecordWithFigshare init drain validateFigshareRecord wakeFigshareRecord requestFigshareCleanup dispatchSyncJob syncRecordJob'],
    ['records/HarvestRuns', 'HarvestRunService', 'quiesce drain pruneHistory pruneHistoryJob listRunChunks submitCompatibilityRecords submitLegacyRecords submitChunk listRuns getStatistics getRun runExists listRunEvents'],
    ['integrations/Oni', 'OniService', 'exportDataset init getConfig'],
    ['integrations/Orcid', 'Orcids', 'searchOrcid'],
    ['integrations/Raid', 'Raid', 'mintTrigger getContributors buildContribVal mintPostCreateRetryHandler mintRetryJob'],
  ]) {
    it(`constructs ${moduleName} before initialization and exposes its public operations`, () => {
      const Service = require('../../src/' + moduleName).Services[className];
      const registry = new Service(unused);
      for (const method of methods.split(' ')) {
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
    const extension: Extension = Reflect.construct(Extension, [unused]);
    const runTemplate = extension.runTemplate.bind(extension);
    assert.equal(runTemplate('subject', {}), 'extension/subject');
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
