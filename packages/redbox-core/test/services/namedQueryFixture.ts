import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Services, type NamedQueriesInput } from '../../src/queries/NamedQueries.js';

export function namedQueryFixture(input: Partial<NamedQueriesInput> = {}) {
  const unexpected = (): never => {
    throw new Error('Unexpected named query repository or execution call');
  };
  return new Services.NamedQueryService({
    config: {},
    log: nothingLogger,
    defaultPortal: 'rdmp',
    usage: async () => ({}),
    queries: {
      findByKey: unexpected,
      listForBrand: unexpected,
      createDefinition: unexpected,
      reviseDefinition: unexpected,
      removeByKey: unexpected,
    },
    target: name => ({ name, scope: { type: 'field', fieldPath: 'metaMetadata.brandId' } }),
    execute: unexpected,
    ...input,
  });
}
