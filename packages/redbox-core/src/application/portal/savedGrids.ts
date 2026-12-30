import { getReferenceRepositories } from '../../persistence/runtime.js';
import { Services } from '../../services/SavedGridService.js';
import type { PortalApplicationContext } from './application.js';
import { portalRecordGraphql } from './recordGraphql.js';

export function portalSavedGrids(portal: PortalApplicationContext): Services.SavedGrids {
  const ref = portal.data.reference;
  const repositories = () => getReferenceRepositories(portal.owner);
  return new Services.SavedGrids({
    get repository() {
      return repositories().savedGrids;
    },
    graphql: portalRecordGraphql(portal),
    get catalogue() {
      return { types: ref.types.get(), workflows: ref.workflows.get(), forms: ref.forms.get() };
    },
    recordTypes: portal.config.recordtype,
    publications: async brandId =>
      (await repositories().namedQueries.listForBrand(brandId))
        .filter(row => row.source === 'graphql')
        .map(row => ({ name: row.name, graphql: row.graphql })),
    warn: message => portal.log.warn(message),
  });
}
