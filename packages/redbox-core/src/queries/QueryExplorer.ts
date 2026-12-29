import type { ReadCaller } from '../record-graphql/read-record';
import type { SavedGridRepository } from '../persistence/saved-grid/SavedGridRepository';
import type { NamedQueryRepository } from '../persistence/reference/ReferenceRepositories';
import { listSavedGrids, readSavedGrid, type SavedGridListOptions } from './savedGrid';
import { explorerPage, publishedExplorations, savedExploration } from '../services/named-query/owned-explorer';
import { prepareExplorerNamedQuery } from '../services/named-query/owned-promotion';

/** Read-only ports. The only GraphQL request made here is visual field discovery. */
export function createQueryExplorer(ports: {
  grids(): Pick<SavedGridRepository, 'list' | 'read'>;
  listForBrand: NamedQueryRepository['listForBrand'];
  label(type: string | null): string | null;
  graph: Parameters<typeof prepareExplorerNamedQuery>[2];
}) {
  return {
    async savedExplorations(caller: ReadCaller, after: string | undefined, options: SavedGridListOptions) {
      const scope = { brandId: caller.brand.id, portal: caller.portal };
      const page = await listSavedGrids(ports.grids, scope, after, options);
      const grids = await publishedExplorations(scope, page.grids, ports.listForBrand);
      return explorerPage(grids, page.next, ports.label);
    },
    async prepareSavedExploration(input: unknown, caller: ReadCaller) {
      const grid = await savedExploration(input, caller, (scope, id) => readSavedGrid(ports.grids, scope, id));
      return prepareExplorerNamedQuery(grid, caller, ports.graph);
    },
    preparePromotion(input: unknown, caller: ReadCaller) {
      return prepareExplorerNamedQuery(input, caller, ports.graph);
    },
  };
}
