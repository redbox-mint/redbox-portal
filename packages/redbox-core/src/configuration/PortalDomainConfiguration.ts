import type { StaticAssetsConfig } from '../config/static_assets.config.js';
import type { CompanionConfig } from '../config/companionDefaults.js';
import type { CustomCacheConfig } from '../config/custom_cache.config.js';
import type { RecordTypeConfig } from '../config/recordtype.config.js';
import type { WorkflowConfig } from '../config/workflow.config.js';
import type { DashboardTypeConfig } from '../config/dashboardtype.config.js';
import type { AdminDashboardConfig } from '../config/adminDashboard.config.js';
import type { DashboardViewConfig } from '../config/dashboardview.config.js';
import type { WorkspaceTypeConfig } from '../config/workspacetype.config.js';
import type { I18nConfig } from '../config/i18n.config.js';
import type { VocabConfig } from '../config/vocab.config.js';
import type { SolrSearchConfig } from '../config/solr.config.js';
import type { SearchConfig } from '../config/search.config.js';
import type { NamedQueryConfig } from '../config/namedQuery.config.js';
import type { ActionConfig } from '../config/action.config.js';
import type { EmailNotificationConfig } from '../config/emailnotification.config.js';
import type { BrandingConfigurationDefaultsConfig } from '../config/brandingConfigurationDefaults.config.js';
import type { ContentSecurityPolicyConfig } from '../config/csp.config.js';
import type { BrandingConfig } from '../config/branding.config.js';
import type { ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';

/** Data consumed by concrete domains. The build emits the matching runtime JSON Schema. */
export interface PortalDomainConfiguration {
  static_assets: StaticAssetsConfig;
  companion: CompanionConfig;
  custom_cache: CustomCacheConfig;
  recordtype: RecordTypeConfig;
  workflow: WorkflowConfig;
  dashboardtype: DashboardTypeConfig;
  dashboardview: DashboardViewConfig;
  adminDashboard: AdminDashboardConfig;
  workspacetype: WorkspaceTypeConfig;
  i18n: I18nConfig;
  vocab: VocabConfig;
  solr: SolrSearchConfig;
  search: SearchConfig;
  namedQuery: NamedQueryConfig;
  action: ActionConfig;
  emailnotification: EmailNotificationConfig;
  brandingConfigurationDefaults: BrandingConfigurationDefaultsConfig;
  csp: ContentSecurityPolicyConfig;
  branding: BrandingConfig;
  reusableFormDefinitions: ReusableFormDefinitions;
}
