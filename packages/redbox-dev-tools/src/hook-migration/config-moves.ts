// v4.6.1 stock config versus v5 Config, declarations and runtime consumers.
// A null destination marks a stock setting with no confirmed v5 reader.
// Registry IDs and arbitrary hook-owned keys are never inferred from spelling.
export const configMoves = {
  // Both releases route GET /:branding/:portal/query/vocab/:queryId here.
  // Other VocabController actions have different destinations or no v5 route.
  'policies.VocabController.getRecords': 'policies.FormVocabularyController.getRecords',
  'auth.default': 'brandingConfigurationDefaults.auth',
  namedQuery: 'namedQuery.queries',
  'record.customFields': 'record.contextVariables',
  'record.attachments.stageDir': ['record.attachments.file.directory', 'storage.disks.$stagingDisk.config.root'],
  'views.engine': 'views.extension',
  'record.mongodbDisk': null,
  'record.helpEmail': null,
  'record.auditing.recordAuditJobName': null,
  'record.baseUrl.mint': null,
  'record.api.create': null,
  'record.api.query': null,
  'record.api.getMeta': null,
  'record.api.updateMeta': null,
  'record.api.harvest': null,
  'record.api.getDatastream': null,
  'record.api.addDatastream': null,
  'record.api.removeDatastream': null,
  'record.api.addDatastreams': null,
  'record.api.addAndRemoveDatastreams': null,
  'record.api.listDatastreams': null,
  'record.api.getRecordRelationships': null,
  'record.api.delete': null,
  'vocab.clientCacheExpiry': null,
  'vocab.bootStrapVocabs': null,
  'vocab.rootUrl': null,
  'vocab.conceptUri': null,
  'vocab.cacheExpiry': null,
  'mint.api': null,
  'peopleSearch.orcid': null,
  'peopleSearch.nla': null,
  'dynamicconfig.active': null,
  'log.createPinoLogger': null,
  'webpack.watch': null,
  'webpack.watchOptions': null,
  'redboxToCkan.urlBase': null,
  'redboxToCkan.ckan': null,
} as const;

// Resolve placeholders as literal path components, even for disk names
// containing dots. Planning and conversion must agree on every destination.
export function configDestinations(target: string | readonly string[] | null, stagingDisk: () => string) {
  return (typeof target === 'string' ? [target] : target ?? []).map(destination =>
    destination.split('.').map(part => part === '$stagingDisk' ? stagingDisk() : part));
}

// These v4 namespaces cannot be copied to the top level. The publishing
// readers take per-brand settings, with different schemas and secret storage.
// H4 must review these conversions before any legacy override is emitted.
export const brandedSettings: Record<string, string> = {
  raid: 'raidPublishing',
  datacite: 'doiPublishing',
  doi: 'doiPublishing',
  figshareAPI: 'figsharePublishing',
  figshareAPIEnv: 'figsharePublishing',
  figshareReDBoxFORMapping: 'figsharePublishing',
  figshare: 'figsharePublishing',
  oni: 'oniPublishing',
  webAnalytics: 'webAnalytics',
  authorizedDomainsEmails: 'authorizedDomainsEmails',
  integrationNotification: 'integrationNotification',
  systemMessage: 'systemMessage',
  menu: 'menu',
  homePanels: 'homePanels',
  adminSidebar: 'adminSidebar',
  generationProviderSecrets: 'generationProviderSecrets',
};
