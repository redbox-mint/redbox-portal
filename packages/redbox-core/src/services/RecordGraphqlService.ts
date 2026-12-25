import { GraphQLError } from 'graphql';
import { firstValueFrom } from 'rxjs';
import type { RecordCollectionStorage } from '../record-graphql/grid-types';
import { Services as services } from '../CoreService';
import { recordGraphql } from '../config/recordGraphql.config';
import { configuredReadContracts } from '../record-graphql/read-contract';
import { isObject } from '../record-graphql/renderer';
import { Services as Domain, type RecordGraphqlDependencies } from '../record-graphql/RecordGraphql';
export { graphqlFailure, RecordGraphqlDisabledError, type RecordGraphqlDependencies, type RecordGraphqlResponse } from '../record-graphql/RecordGraphql';

function hasCollectionStorage(value: unknown): value is RecordCollectionStorage {
  return (
    value !== null && typeof value === 'object' && typeof Reflect.get(value, 'executeRecordCollection') === 'function'
  );
}
export namespace Services {
  export class RecordGraphql extends services.Core.Service {
    protected _exportedMethods = ['init', 'execute', 'describeReadSchema', 'getReadSchema', 'getBootstrapReadSchema'];
    private readonly domain: Domain.RecordGraphql;
    constructor(dependencies: Partial<RecordGraphqlDependencies> = {}) {
      super();
      const ports: RecordGraphqlDependencies = {
        getConfig: () => sails.config.recordGraphql ?? recordGraphql,
        getCandidates: caller => configuredReadContracts(caller.brand),
        getReusableDefinitions: () => sails.config.reusableFormDefinitions,
        getContributorRegistry: () => undefined,
        getContributorRegistrationIssues: () => [],
        getGridEnvironment: async (caller, recordType) => {
          const type = await firstValueFrom(RecordTypesService.get(caller.brand, recordType));
          if (!type)
            throw new GraphQLError('Record type is unavailable.', { extensions: { code: 'UNKNOWN_RECORD_TYPE' } });
          const storage: unknown = sails.services[sails.config.storage.serviceName];
          if (!hasCollectionStorage(storage))
            throw new GraphQLError('Configured storage provider does not support record collections.', {
              extensions: { code: 'COLLECTION_UNAVAILABLE' },
            });
          const steps = await firstValueFrom(WorkflowStepsService.getAllForRecordTypeIncludingHidden(type));
          return {
            recordTypeLabel: sails.config.recordtype?.[recordType]?.labels?.name || recordType,
            workflowLabels: steps.flatMap(step => {
              const workflow = isObject(step.config) && isObject(step.config.workflow) ? step.config.workflow : {};
              return typeof workflow.stage === 'string' && typeof workflow.stageLabel === 'string'
                ? [{ value: workflow.stage, label: workflow.stageLabel }]
                : [];
            }),
            execute: request => storage.executeRecordCollection(request),
            cursorSecret: ports.getConfig().cursorSecret,
          };
        },
        getChoiceLabels: async (caller, reference, deadline) => {
          if (Date.now() > deadline) throw new Error('Field vocabulary lookup timed out.');
          // Only references on readable contract fields reach this port. This
          // local, brand-scoped read never executes an external/named query.
          const page = await VocabularyService.getEntries(String(caller.brand.id), reference, {
            limit: 1000,
            includeHistoricalValues: true,
          });
          if (Date.now() > deadline) throw new Error('Field vocabulary lookup timed out.');
          return page && page.meta.total <= 1000
            ? page.entries.map(entry => ({ label: entry.label, value: entry.value }))
            : [];
        },
        getRecord: oid => RecordsService.getMeta(oid),
        hasViewAccess: (caller, record) =>
          RecordsService.hasViewAccess(caller.brand, caller.user, caller.roles, record),
        ...dependencies,
      };
      this.domain = new Domain.RecordGraphql(ports);
    }

    public init(...args: Parameters<Domain.RecordGraphql['init']>) {
      return this.domain.init(...args);
    }
    public describeReadSchema(...args: Parameters<Domain.RecordGraphql['describeReadSchema']>) {
      return this.domain.describeReadSchema(...args);
    }
    public getReadSchema(...args: Parameters<Domain.RecordGraphql['getReadSchema']>) {
      return this.domain.getReadSchema(...args);
    }
    public getBootstrapReadSchema(...args: Parameters<Domain.RecordGraphql['getBootstrapReadSchema']>) {
      return this.domain.getBootstrapReadSchema(...args);
    }
    public execute(...args: Parameters<Domain.RecordGraphql['execute']>) {
      return this.domain.execute(...args);
    }
  }
}

declare global {
  var RecordGraphqlService: Services.RecordGraphql;
}
