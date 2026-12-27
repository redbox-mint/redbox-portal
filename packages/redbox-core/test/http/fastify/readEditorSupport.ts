import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ObjectId } from 'mongodb';
import * as explorers from '../../../src/queries/QueryExplorer';
import { SavedGridError, savedGridRepository } from '../../../src/queries/savedGrid';
import { queryExplorerRoutes, recordGraphqlRoutes, type recordQueryReadDeclarations } from '../../../src/http/readRoutes';
import type { referenceProductionFixture } from './referenceProductionFixture';

type Route = (typeof recordQueryReadDeclarations)[number];
type Fixture = Awaited<ReturnType<typeof referenceProductionFixture>>;
export const explorer = (route: Route) => queryExplorerRoutes.some(r => r.action === route.action && r.controller === route.controller);
export const graph = (route: Route) => recordGraphqlRoutes.some(r => r.action === route.action && r.controller === route.controller);
export const browser = (route: Route) => explorer(route) || route.action === 'getDeletedRecordList' ||
  (route.controller === 'ReportController' && route.action === 'previewConfig');
const exploration = {
  version: 1, mode: 'graphql', name: 'FM024 saved exploration',
  document: 'query ReadProbe { __typename }', variables: {}, resultPath: [],
} as const;

export async function seedExploration(f: Fixture) {
  const repository = savedGridRepository(f.owner);
  const scope = { brandId: String(f.brand.id), portal: 'rdmp' };
  // A stable physical ID keeps strong/weak validators comparable across hosts.
  const id = '000000000000000000000095';
  await f.client.db().collection('savedgrid').insertOne({ _id: new ObjectId(id), ...scope, revision: 1, definition: exploration });
  const saved = await repository.read(scope, id);
  assert(saved && saved.id === id && saved.revision === 1);
  const before = await repository.list(scope, undefined, {});
  assert(before.some(row => row.id === saved.id));
  return {
    id: saved.id,
    async verify() {
      assert.deepEqual(await repository.list(scope, undefined, {}), before);
      assert.deepEqual(await repository.read(scope, saved.id), saved);
    },
  };
}

export function postBody(route: Route, id: string, scenario: string) {
  if (graph(route)) return JSON.stringify({ query: exploration.document, operationName: 'ReadProbe', variables: {} });
  if (route.action === 'prepareSavedExploration')
    return JSON.stringify({ id: scenario === 'missing' ? '000000000000000000000099' : id,
      revision: scenario === 'stale-revision' ? 2 : 1 });
  if (route.action === 'preparePromotion') return JSON.stringify({ exploration });
  if (route.action === 'previewConfig' || route.action === 'validateConfig')
    return JSON.stringify({ name: 'preview', title: 'Preview', reportSource: 'database',
      databaseQuery: { queryName: 'records' }, filter: [], columns: [{ label: 'Title', property: 'title' }], solrQuery: null });
  return '';
}

// Express captures a service at mount time. Native constructs one on demand.
// Wrap both factories before either host starts, keeping their production ports.
export function observeExplorers() {
  const sandbox = sinon.createSandbox();
  const create = explorers.createQueryExplorer;
  let current: { action: string; calls: number; fault: boolean; refusal?: number } | undefined;
  function observe<T>(action: string, run: () => T) {
    if (current) {
      assert.equal(action, current.action);
      current.calls++;
      if (current.refusal) throw new SavedGridError(current.refusal, current.refusal === 403 ? 'auth-required' : 'grid-missing');
      if (current.fault) throw new Error('secret FM024 backend diagnostic');
    }
    return run();
  }
  sandbox.stub(explorers, 'createQueryExplorer').callsFake(ports => {
    const service = create(ports);
    return {
      savedExplorations: (...args: Parameters<typeof service.savedExplorations>) => observe('savedExplorations', () => service.savedExplorations(...args)),
      prepareSavedExploration: (...args: Parameters<typeof service.prepareSavedExploration>) => observe('prepareSavedExploration', () => service.prepareSavedExploration(...args)),
      preparePromotion: (...args: Parameters<typeof service.preparePromotion>) => observe('preparePromotion', () => service.preparePromotion(...args)),
    };
  });
  return {
    start(action: string, fault: boolean, refusal?: number) {
      current = { action, calls: 0, fault, refusal };
      return current;
    },
    reset() { current = undefined; },
    close() { sandbox.restore(); },
  };
}
