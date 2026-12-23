import { inspectGraphqlNamedQuery } from './named-query/graphql-validation';
import { hostService } from './hostService';
import type { SearchService } from '../SearchService';
import { Services as Owned } from '../vocabulary/FormVocabulary';

export namespace Services {
  export class FormVocabulary extends hostService(Owned.FormVocabulary) {
    protected override _exportedMethods: string[] = [
      'findInExternalService',
      'findInServiceLookup',
      'findRecords',
      'inspectNamedQueryLookup',
      'buildNamedQueryParamMap',
      'getResultObjectMappings',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        get config() { return sails.config.vocab; },
        get queries() { return NamedQueryService; },
        get search() { return sails.services[sails.config.search.serviceName] as unknown as SearchService; },
        inspectGraphql: inspectGraphqlNamedQuery,
        bootstrapSchema: (brand, portal) => RecordGraphqlService.getBootstrapReadSchema(brand, portal),
        resolveLookup(serviceName, methodName) {
          const registry = sails.services as Record<string, Record<string, unknown>> | undefined;
          const target = registry?.[serviceName] ?? registry?.[serviceName.toLowerCase()]
            ?? Object.entries(registry ?? {}).find(([name]) => name.toLowerCase() === serviceName.toLowerCase())?.[1];
          const method = target?.[methodName];
          return typeof method === 'function' ? method.bind(target) : undefined;
        },
      });
    }
  }
}

declare global {
  let FormVocabularyService: Services.FormVocabulary;
}
