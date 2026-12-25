import { confirmationSecret } from './named-query/update-review';
import { savedGridRepository } from '../queries/savedGrid';
import { ownedService } from './ownedService';
import { Services as Domain, type NamedQueriesInput } from '../queries/NamedQueries';
import { getReferenceRepositories, getConfigurationRepositories, getIdentityRepositories, mongoDatabase, persistenceOperation } from '../persistence/runtime';
import { namedQueryTarget, executeNamedQuery } from '../persistence/reference/NamedQueryExecution';
import type { RecordsService } from '../RecordsService';
export * from '../queries/NamedQueries';
const Service = ownedService(Domain.NamedQueryService, (): NamedQueriesInput => ({
  get confirmationSecret() { return confirmationSecret(); },
  savedGrids: savedGridRepository,
  get graphExecution() { return RecordGraphqlService; },
  get log() { return sails.log; },
  get config() { return sails.config; },
  get queries() { return getReferenceRepositories().namedQueries; },
  get references() { return getReferenceRepositories(); },
  get dashboards() { return getConfigurationRepositories().dashboards; },
  get identities() { return getIdentityRepositories(); },
  get graphql() { return RecordGraphqlService; },
  get appConfig() { return AppConfigService; },
  get records() { return sails.services.recordsservice as unknown as RecordsService; },
  recordTypeSummary: (brand, type) => {
    const records = sails.services.recordsservice as unknown as {
      getRecordTypeSummary: NamedQueriesInput['recordTypeSummary'];
    };
    return records.getRecordTypeSummary(brand, type);
  },
  target: name => namedQueryTarget(sails, name),
  execute: (request, count) => executeNamedQuery(sails, request, count),
  readRecords: read => persistenceOperation(sails, async () =>
    read((await mongoDatabase(sails, 'redboxStorage')).collection('record'))),
}));

export namespace Services {
  export class NamedQueryService extends Service {
    protected override _exportedMethods: string[] = [
      "bootstrapData",
      "getNamedQueryConfig",
      "getSupportedCollections",
      "resolveBrandScope",
      "performNamedQuery",
      "performNamedQueryFromConfig",
      "performNamedQueryFromConfigResults",
      "create",
      "list",
      "getUsage",
      "update",
      "reviewUpdate",
      "delete",
    ];
  }
}

declare global {
  let NamedQueryService: Services.NamedQueryService;
}
