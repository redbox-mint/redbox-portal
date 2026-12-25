import type { GraphqlNamedQueryOperation, NamedQueryExplorerSource } from '@researchdatabox/sails-ng-common';
import type { PersistenceOwner } from '../../persistence/owner';
import { getReferenceRepositories } from '../../persistence/runtime';
import { savedGridRepository, type SavedGridScope } from '../../queries/savedGrid';
import * as domain from './owned-explorer';
export { explorerReference, explorerRecordType } from './owned-explorer';

export function createExplorerLinks(
  owner: PersistenceOwner,
  fallback: (recordType: string) => string,
) {
  const grids = () => savedGridRepository(owner);
  const listForBrand = (id: string) => getReferenceRepositories(owner).namedQueries.listForBrand(id);

  return {
    validateExplorerReference(
      definition: Parameters<typeof domain.validateExplorerReference>[0],
      caller?: Parameters<typeof domain.validateExplorerReference>[1],
      previous?: Parameters<typeof domain.validateExplorerReference>[2],
    ) {
      return domain.validateExplorerReference(definition, caller, previous, grids);
    },

    publishedExplorations<T extends { id: string; revision: number }>(scope: SavedGridScope, items: T[]) {
      return domain.publishedExplorations(scope, items, listForBrand);
    },

    async namedQueryExplorerSources<
      T extends { source?: unknown; valid?: boolean; graphql?: GraphqlNamedQueryOperation },
    >(scope: SavedGridScope, definitions: T[]) {
      const items: Array<T & { sourceSavedQuery?: NamedQueryExplorerSource | null }> =
        await domain.namedQueryExplorerSources(scope, definitions, grids, type => type);
      const types = new Set(items.map(item => item.sourceSavedQuery?.recordType).filter(
        (type): type is string => !!type
      ));
      if (!types.size) return items;
      const rows = await getReferenceRepositories(owner).recordTypes.listForBrand(scope.brandId);
      const labels = new Map<string, string>();
      for (const row of rows) {
        if (row.branding !== scope.brandId || !types.has(row.name)) continue;
        const settings = row.definitionSettings;
        const value = row.labels ?? (settings && typeof settings === 'object' && 'labels' in settings
          ? settings.labels : undefined);
        if (value && typeof value === 'object' && 'name' in value && typeof value.name === 'string' && value.name)
          labels.set(row.name, value.name);
      }
      return items.map(item => {
        const source = item.sourceSavedQuery;
        if (!source?.recordType) return item;
        const recordTypeLabel = labels.get(source.recordType) ?? fallback(source.recordType);
        return { ...item, sourceSavedQuery: { ...source, recordTypeLabel } };
      });
    },
  };
}
