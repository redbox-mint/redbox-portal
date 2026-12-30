export * from './branding.config.js';
export * from './brandingConfigurationDefaults.config.js';
export * from './raid.config.js';
export * from './report.config.js';
export * from './recordtype.config.js';
export * from './workflow.config.js';
export * from './dashboardview.config.js';
export * from './adminDashboard.config.js';
export * from './agendaQueue.config.js';
export * from './bootstrap.config.js';
export * from './policies.config.js';
// Pure domain defaults. Deployment configuration is resolved by configuration/portal.
export * from './appConfigSecrets.config.js';
export * from './api.config.js';
export * from './appmode.config.js';
export * from './record.config.js';
export * from './vocab.config.js';
export * from './static_assets.config.js';
export * from './i18n.config.js';
export * from './search.config.js';
export * from './namedQuery.config.js';
export * from './action.config.js';
export * from './dynamicasset.config.js';
export * from './peopleSearch.config.js';
export * from './reusableFormDefinitions.config.js';
export * from './log.config.js';
export * from './ng2.config.js';
export * from './datastores.config.js';
export * from './redboxSession.config.js';
export * from './queue.config.js';
export * from './storage.config.js';
export * from './orcid.config.js';
export * from './mint.config.js';
export * from './jsonld.config.js';
export * from './generation.config.js';
export * from './emailnotification.config.js';
export * from './figshareDev.config.js';
export * from './solr.config.js';
export { webpack, type WebpackConfig } from './legacy-webpack.js';
export * from './csp.config.js';
export * from './dompurify.config.js';
export * from './companion.config.js';
export * from './auth.config.js';
export * from './custom.config.js';
export * from './dynamicconfig.config.js';
export * from './dashboardtype.config.js';
export * from './workspacetype.config.js';
export * from './lognamespace.config.js';
export * from './redboxToCkan.config.js';
export * from './custom_cache.config.js';
export * from './validators.config.js';
export * from './recordValidation.config.js';
export * from './recordSchema.config.js';
export * from './recordGraphql.config.js';
export * from './reporting.config.js';
export * from './harvestRuns.config.js';
import { appConfigSecrets } from './appConfigSecrets.config.js';
import { api } from './api.config.js';
import { appmode } from './appmode.config.js';
import { record } from './record.config.js';
import { vocab } from './vocab.config.js';
import { static_assets } from './static_assets.config.js';
import { i18n } from './i18n.config.js';
import { search } from './search.config.js';
import { namedQuery } from './namedQuery.config.js';
import { action } from './action.config.js';
import { dynamicasset } from './dynamicasset.config.js';
import { peopleSearch } from './peopleSearch.config.js';
import { reusableFormDefinitions } from './reusableFormDefinitions.config.js';
import { log } from './log.config.js';
import { ng2 } from './ng2.config.js';
import { datastores } from './datastores.config.js';
import { redboxSession } from './redboxSession.config.js';
import { queue } from './queue.config.js';
import { storage } from './storage.config.js';
import { orcid } from './orcid.config.js';
import { mint } from './mint.config.js';
import { jsonld } from './jsonld.config.js';
import { generation } from './generation.config.js';
import { emailnotification } from './emailnotification.config.js';
import { figshareDev } from './figshareDev.config.js';
import { solr } from './solr.config.js';
import { webpack } from './legacy-webpack.js';
import { csp } from './csp.config.js';
import { dompurify } from './dompurify.config.js';
import { companion } from './companion.config.js';
import { auth } from './auth.config.js';
import { custom } from './custom.config.js';
import { dynamicconfig } from './dynamicconfig.config.js';
import { dashboardtype } from './dashboardtype.config.js';
import { workspacetype } from './workspacetype.config.js';
import { lognamespace } from './lognamespace.config.js';
import { redboxToCkan } from './redboxToCkan.config.js';
import { custom_cache } from './custom_cache.config.js';
import { validators } from './validators.config.js';
import { recordValidation } from './recordValidation.config.js';
import { recordGraphql } from './recordGraphql.config.js';
import { reporting } from './reporting.config.js';
import { recordSchema } from './recordSchema.config.js';
import { harvestRuns } from './harvestRuns.config.js';
export const Config = {
  appConfigSecrets,
  api,
  appmode,
  record,
  vocab,
  static_assets,
  i18n,
  search,
  namedQuery,
  action,
  dynamicasset,
  peopleSearch,
  reusableFormDefinitions,
  log,
  ng2,
  datastores,
  redboxSession,
  queue,
  storage,
  orcid,
  mint,
  jsonld,
  generation,
  emailnotification,
  figshareDev,
  solr,
  /** @deprecated Import the portal webpack configuration from redbox-dev-tools. */
  webpack,
  csp,
  dompurify,
  companion,
  auth,
  custom,
  dynamicconfig,
  dashboardtype,
  workspacetype,
  lognamespace,
  redboxToCkan,
  custom_cache,
  validators,
  recordValidation,
  recordSchema,
  recordGraphql,
  reporting,
  harvestRuns,
} as const;
export type ConfigType = typeof Config;
export type AuthConfig = import('./brandingConfigurationDefaults.config.js').AuthBootstrapConfig &
  import('./brandingConfigurationDefaults.config.js').BrandAuthConfig;
export type BrandingAwareFunction = (
  brandName?: string
) => import('./brandingConfigurationDefaults.config.js').BrandingConfigurationDefaultsConfig;
