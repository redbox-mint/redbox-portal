interface ExpressModules {
  adminOperations: typeof import('../../../../src/http/express/adminOperations');
  adminUsers: typeof import('../../../../src/http/express/adminUsers');
  brandingOperations: typeof import('../../../../src/http/express/brandingOperations');
  bulkDeletedRecords: typeof import('../../../../src/http/express/bulkDeletedRecords');
  configuration: typeof import('../../../../src/http/express/configuration');
  configurationWrites: typeof import('../../../../src/http/express/configurationWrites');
  configuredActions: typeof import('../../../../src/http/express/configuredActions');
  exportJobs: typeof import('../../../../src/http/express/exportJobs');
  figshareAdministration: typeof import('../../../../src/http/express/figshareAdministration');
  figshareRecords: typeof import('../../../../src/http/express/figshareRecords');
  formDelivery: typeof import('../../../../src/http/express/formDelivery');
  formVocabulary: typeof import('../../../../src/http/express/formVocabulary');
  generationLaunch: typeof import('../../../../src/http/express/generationLaunch');
  generationModels: typeof import('../../../../src/http/express/generationModels');
  harvestMutations: typeof import('../../../../src/http/express/harvestMutations');
  identityAdministration: typeof import('../../../../src/http/express/identityAdministration');
  identityLinks: typeof import('../../../../src/http/express/identityLinks');
  integrationOperations: typeof import('../../../../src/http/express/integrationOperations');
  metadata: typeof import('../../../../src/http/express/metadata');
  pageAssets: typeof import('../../../../src/http/express/pageAssets');
  queryAssistance: typeof import('../../../../src/http/express/queryAssistance');
  queryExplorer: typeof import('../../../../src/http/express/queryExplorer');
  queryReads: typeof import('../../../../src/http/express/queryReads');
  queryWrites: typeof import('../../../../src/http/express/queryWrites');
  recordActions: typeof import('../../../../src/http/express/recordActions');
  recordGraphql: typeof import('../../../../src/http/express/recordGraphql');
  recordMutations: typeof import('../../../../src/http/express/recordMutations');
  recordReads: typeof import('../../../../src/http/express/recordReads');
  recordSchemaReads: typeof import('../../../../src/http/express/recordSchemaReads');
  recordTypes: typeof import('../../../../src/http/express/recordTypes');
  reporting: typeof import('../../../../src/http/express/reporting');
  siemWrites: typeof import('../../../../src/http/express/siemWrites');
  translationAdmin: typeof import('../../../../src/http/express/translationAdmin');
  vocabularyAdministration: typeof import('../../../../src/http/express/vocabularyAdministration');
  vocabularyIntegrations: typeof import('../../../../src/http/express/vocabularyIntegrations');
}

export function retainedModules(): {
  hashes: Record<string, string>;
  readonly schema: ExpressModules['recordSchemaReads'];
  owner<M extends keyof ExpressModules>(name: M): ExpressModules[M];
  mount<M extends keyof ExpressModules, K extends keyof ExpressModules[M]>(name: M, method: K): ExpressModules[M][K];
  parameterSubstitution(this: object, ...args: unknown[]): unknown;
  close(): Promise<void>;
};
