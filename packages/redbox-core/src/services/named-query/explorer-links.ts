import type { GraphqlNamedQueryOperation } from '@researchdatabox/sails-ng-common';
import { getReferenceRepositories } from '../../persistence/runtime';
import { savedGridRepository, type SavedGridScope } from '../../queries/savedGrid';
import * as domain from './owned-explorer';
export { explorerReference, explorerRecordType } from './owned-explorer';

export function validateExplorerReference(...args: Parameters<typeof domain.validateExplorerReference>) {
  return domain.validateExplorerReference(args[0], args[1], args[2], savedGridRepository);
}

export function explorerRecordTypeLabel(recordType: string | null): string | null {
  if (!recordType) return null;
  return sails.config.recordtype?.[recordType]?.labels?.name || recordType;
}

export function publishedExplorations<T extends { id: string; revision: number }>(scope: SavedGridScope, grids: T[]) {
  return domain.publishedExplorations(scope, grids, id => getReferenceRepositories().namedQueries.listForBrand(id));
}

export function namedQueryExplorerSources<
  T extends { source?: unknown; valid?: boolean; graphql?: GraphqlNamedQueryOperation },
>(scope: SavedGridScope, definitions: T[]) {
  return domain.namedQueryExplorerSources(scope, definitions, savedGridRepository, explorerRecordTypeLabel);
}
