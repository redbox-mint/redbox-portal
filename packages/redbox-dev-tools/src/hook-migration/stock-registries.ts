// Registry IDs captured from v4.6.1 (575b56ce3). Treat these IDs as
// potentially inherited across v4 releases. Only a matching portal
// snapshot can supply their original values.
const recordTypes = ['rdmp', 'dataRecord', 'dataPublication', 'existing-locations', 'consolidated', 'party'];
export const stockRegistries: Record<string, string[]> = {
  'form.forms': ['default-1.0-draft', 'dataRecord-1.0-draft', 'dataPublication-1.0-draft',
    'dataPublication-1.0-embargoed', 'dataPublication-1.0-published', 'dataPublication-1.0-queued',
    'dataPublication-1.0-retired', 'existing-locations-1.0-draft'],
  recordtype: recordTypes,
  workflow: recordTypes,
  dashboardtype: ['standard', 'workspace', 'consolidated'],
  dashboardview: [],
  workspacetype: ['existing-locations'],
  action: [],
  namedQuery: ['listRDMPRecords', 'listDRRecords', 'listDPRecords', 'listEmbargoedDPRecords',
    'listWorkspaceRecords', 'listDraftInactiveRDMPRecords', 'listUsers'],
  reports: ['rdmpRecords', 'dataRecords', 'dataPublications', 'embargoedDataPublications', 'workspaces', 'user'],
  'jsonld.contexts': ['default-1.0-draft', 'default-1.0-active', 'default-1.0-retired'],
  'vocab.queries': ['party', 'rdmp'],
  'vocab.external': ['geonames', 'geonamesCountries'],
  'vocab.services': [],
  'vocab.nonAnds': [],
};
