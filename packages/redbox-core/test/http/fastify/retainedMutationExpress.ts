import * as generationLaunch from '../../../src/http/express/generationLaunch';
import * as bulkDeletedRecords from '../../../src/http/express/bulkDeletedRecords';
import * as exportJobs from '../../../src/http/express/exportJobs';
import * as queryAssistance from '../../../src/http/express/queryAssistance';
import * as recordActions from '../../../src/http/express/recordActions';
import { retainedModules } from './fixtures/retained-f3.cjs';
import { retainedMounts } from './retainedMounts';
import * as recordMutations from '../../../src/http/express/recordMutations';
import * as configurationWrites from '../../../src/http/express/configurationWrites';
import * as queryWrites from '../../../src/http/express/queryWrites';
import * as harvestMutations from '../../../src/http/express/harvestMutations';
import * as configuredActions from '../../../src/http/express/configuredActions';

export async function retainedMutationExpress() {
  const reference = retainedModules();
  return {
    hashes: reference.hashes,
    close: reference.close,
    install: () => retainedMounts(sandbox => {
      const generation = reference.owner('generationLaunch');
      sandbox.replace(generationLaunch, 'generationParser', generation.generationParser);
      sandbox.replace(generationLaunch, 'generationErrors', generation.generationErrors);
      sandbox.replace(generationLaunch, 'generationRequest', generation.generationRequest);
      const jobs = reference.owner('exportJobs');
      const assistance = reference.owner('queryAssistance');
      const actions = reference.owner('recordActions');
      sandbox.replace(exportJobs, 'exportJobHeaders', jobs.exportJobHeaders);
      sandbox.replace(queryAssistance, 'assistanceParser', assistance.assistanceParser);
      return [
        sandbox.stub(generationLaunch, 'mountGenerationLaunch').callsFake(generation.mountGenerationLaunch),
        sandbox.stub(bulkDeletedRecords, 'mountBulkDeletedRecords')
          .callsFake(reference.owner('bulkDeletedRecords').mountBulkDeletedRecords),
        sandbox.stub(exportJobs, 'mountExportJobs').callsFake(jobs.mountExportJobs),
        sandbox.stub(queryAssistance, 'mountQueryAssistance').callsFake(assistance.mountQueryAssistance),
        sandbox.stub(recordActions, 'partyAdministrator').callsFake(actions.partyAdministrator),
        sandbox.stub(recordActions, 'mountRecordActions').callsFake(actions.mountRecordActions),
        sandbox
          .stub(recordMutations, 'mountRecordMutationRoutes')
          .callsFake(reference.mount('recordMutations', 'mountRecordMutationRoutes')),
        sandbox
          .stub(configurationWrites, 'mountConfigurationWriteRoutes')
          .callsFake(reference.mount('configurationWrites', 'mountConfigurationWriteRoutes')),
        sandbox
          .stub(queryWrites, 'mountQueryWriteRoutes')
          .callsFake(reference.mount('queryWrites', 'mountQueryWriteRoutes')),
        sandbox
          .stub(harvestMutations, 'mountHarvestMutationRoutes')
          .callsFake(reference.mount('harvestMutations', 'mountHarvestMutationRoutes')),
        sandbox
          .stub(configuredActions, 'mountConfiguredActionRoutes')
          .callsFake(reference.mount('configuredActions', 'mountConfiguredActionRoutes')),
      ];
    }),
  };
}
