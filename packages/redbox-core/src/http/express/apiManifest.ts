import { reportingRoutes } from './reporting';
import { adminUserRoutes } from './adminUsers';
import { figshareRecordRoutes } from './figshareRecords';
import { translationAdminRoutes } from './translationAdmin';
import { queryExplorerRoutes } from './queryExplorer';
import { queryAssistanceRoutes } from './queryAssistance';
import { generationLaunchRoutes } from './generationLaunch';
import { generationModelAdminRoutes, generationProfileAdminRoutes } from './generationModels';
import { exportJobRoutes } from './exportJobs';
import { bulkDeletedRecordsRoute } from './bulkDeletedRecords';
import { partyImportRoutes, relatedRoutes } from './recordActions';
import { recordGraphqlRoutes } from './recordGraphql';
/** Offline API coverage. This manifest never dispatches requests or constructs providers. */
import { recordTypeApiRoutes } from '../../api-routes/groups/recordtypes';
import { metadataReadRoutes } from './metadata';
import { configurationReadRoutes } from './configuration';
import { configurationWriteRoutes } from './configurationWrites';
import { formDeliveryRoutes } from './formDelivery';
import { queryReadRoutes } from './queryReads';
import { queryWriteRoutes } from './queryWrites';
import { recordReadRoutes } from './recordReads';
import { recordMutationRoutes } from './recordMutations';
import { harvestMutationRoutes } from './harvestMutations';
import { portalIdentityAdministrationRoutes } from './identityAdministration';
import { portalIdentityLinkRoutes } from './identityLinks';
import { vocabularyIntegrationRoutes } from './vocabularyIntegrations';
import { vocabularyAdministrationRoutes } from './vocabularyAdministration';
import { siemWriteRoutes } from './siemWrites';
import { adminOperationRoutes } from './adminOperations';
import { brandingOperationRoutes } from './brandingOperations';
import { brandingUploadRoutes } from './brandingUploads';
import { figshareAdministrationRoutes } from './figshareAdministration';
import { integrationOperationRoutes } from './integrationOperations';
import { datastreamReadRoutes } from './datastreamReads';
import { datastreamWriteRoutes } from './datastreamWrites';

export const ownedHttpDeclarations = [
  ...recordTypeApiRoutes,
  ...metadataReadRoutes,
  ...translationAdminRoutes,
  ...configurationReadRoutes,
  ...configurationWriteRoutes,
  ...formDeliveryRoutes,
  ...queryExplorerRoutes,
  ...queryAssistanceRoutes,
  ...queryReadRoutes,
  ...queryWriteRoutes,
  ...recordReadRoutes,
  ...exportJobRoutes,
  ...generationLaunchRoutes,
  ...generationModelAdminRoutes,
  ...generationProfileAdminRoutes,
  ...recordMutationRoutes,
  bulkDeletedRecordsRoute,
  ...harvestMutationRoutes,
  ...reportingRoutes,
  ...adminUserRoutes,
  ...portalIdentityAdministrationRoutes,
  ...portalIdentityLinkRoutes,
  ...vocabularyIntegrationRoutes,
  ...vocabularyAdministrationRoutes,
  ...siemWriteRoutes,
  ...adminOperationRoutes,
  ...brandingOperationRoutes,
  ...brandingUploadRoutes,
  ...figshareAdministrationRoutes,
  ...figshareRecordRoutes,
  ...integrationOperationRoutes,
  ...datastreamReadRoutes,
  ...datastreamWriteRoutes,
  ...recordGraphqlRoutes,
  ...partyImportRoutes,
  ...relatedRoutes,
];

// Coverage compares the registry against concrete mount declarations, including
// browser aliases. Selection by URL or schema metadata would hide real handlers.
export const apiHttpDeclarations = ownedHttpDeclarations;
