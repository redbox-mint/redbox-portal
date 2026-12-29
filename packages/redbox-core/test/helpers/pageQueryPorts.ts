import { brandingConfigurationDefaults } from '../../src/config/brandingConfigurationDefaults.config';
import { normalizeRecordRelations } from '../../src/config/recordtype.config';
import { auth } from '../../src/config/auth.config';
import { dashboardview } from '../../src/config/dashboardview.config';
import { namedQuery } from '../../src/config/namedQuery.config';
import { solr } from '../../src/config/solr.config';
import { vocab } from '../../src/config/vocab.config';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { getReferenceRepositories } from '../../src/persistence/reference/runtime';
import { getIdentityRepositories } from '../../src/persistence/identity/runtime';
import { getConfigurationRepositories } from '../../src/persistence/configuration/runtime';
import { mongoDatabase, persistenceOperation } from '../../src/persistence/runtime';
import type { NamedQueriesInput } from '../../src/queries/NamedQueries';
import type { ReportsInput } from '../../src/queries/Reports';
import { GraphqlNamedQueryExecutionError } from '../../src/services/named-query/graphql-execution';
import { GraphqlNamedQueryValidationError } from '../../src/services/named-query/graphql-validation';
export const queryErrors = { execution: GraphqlNamedQueryExecutionError, validation: GraphqlNamedQueryValidationError };
const bootstrap = { bootstrapDataPath: __dirname };
export function queryPorts(owner: PersistenceOwner): Omit<NamedQueriesInput, 'queries' | 'log' | 'target' | 'execute'> {
  if (!brandingConfigurationDefaults.auth) throw new Error('Missing brand auth defaults');
  const references = getReferenceRepositories(owner);
  return {
    references,
    identities: getIdentityRepositories(owner),
    get dashboards() { return getConfigurationRepositories(owner).dashboards; },
    config: { auth: {...auth, ...brandingConfigurationDefaults.auth}, dashboardview, namedQuery, vocab, bootstrap },
    graphql: { getBootstrapReadSchema: async () => { throw new Error('No GraphQL contracts installed in this fixture'); } },
    appConfig: { getMaskedAppConfigurationForBrand: () => ({}) },
    recordTypeSummary: async (brand, type) => {
      const row = await references.recordTypes.findByName(brand.id, type);
      return row ? { relatedTo: normalizeRecordRelations(type, row.relatedTo) } : null;
    },
    readRecords: read => persistenceOperation(owner, async () => read((await mongoDatabase(owner, 'redboxStorage')).collection('record'))),
  };
}
export const reportPorts: Pick<ReportsInput, 'config' | 'editor'> = {
  config: { bootstrap, solr },
  editor: {
    describeSaved: async () => { throw new Error('Unexpected editor description'); },
    previewDraft: async () => { throw new Error('Unexpected editor preview'); },
  },
};
