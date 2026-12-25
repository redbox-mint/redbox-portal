import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recordTypeApiRoutes } from '../../src/api-routes/groups/recordtypes';
import { mountRecordTypeRoutes } from '../../src/http/express/recordTypes';
import { recordReadRoutes } from '../../src/http/express/recordReads';
import { mountRecordSchemaReadRoutes, recordSchemaReadRoutes } from '../../src/http/express/recordSchemaReads';
import { bulkDeletedRecordsRoute } from '../../src/http/express/bulkDeletedRecords';
import { portalIdentityAdministrationRoutes } from '../../src/http/express/identityAdministration';
import { portalIdentityLinkRoutes } from '../../src/http/express/identityLinks';
import { ownedHttpDeclarations } from '../../src/http/express/apiManifest';
import { portalOwnedHttpRoutes } from '../../src/http/express/ownedRoutes';
import { canonicalHttpRoutePath } from '../../src/extensions/resolution';
import type { ApiRouteDefinition, ApiRequestSource } from '../../src/api-routes/types';
import type { ZodType } from 'zod';

import { registerCoreApiRoutes } from '../../src/api-routes/route-registry';
import { csrfTokenRoute } from '../../src/http/express/csrf';
import * as helpers from '../../src/api-routes/helpers';
import * as extractor from '../../src/api-routes/request-extraction';

// The accepted registry and config are retained in the comparison host. The
// original archive is independent of both the comparison host and the native routes.
const { archivedRoutes, ownerInputs, nativeDeclarations, provenance, compareSchemas } = require('../helpers/httpInputInventory.cjs');

type ArchivedTarget = string | {
  controller?: string;
  action?: string;
  csrf?: boolean;
  locals?: Record<string, unknown>;
  policy?: unknown;
  skipAssets?: boolean;
};
const archived: Record<string, ArchivedTarget> = archivedRoutes();
const historical = JSON.parse(
  fs.readFileSync(
    path.resolve(
      __dirname,
      '../../../../test/fixtures/sails-retirement/http-acceptance.json'
    ),
    'utf8'
  )
);
const inventory = JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../../../../test/fixtures/sails-retirement/http-acceptance.current.json'), 'utf8'
));
const normalize = (value: string) => value.replace(':key*', '*key').replace('datastream*', 'datastream{*tail}');
const key = (route: { method: string; path: string }) => route.method + ' ' + normalize(route.path);
type Declaration = { method: string; path: string; controller?: string; action?: string;
  declaration: string; exported: string; dispatch?: { file: string; export: string }; request?: ApiRouteDefinition['request'] };
const declarations: Declaration[] = nativeDeclarations();
const routes = new Map(declarations.map(route => [key(route), route]));
const manifest = new Map(ownedHttpDeclarations.map(route => [key(route), route]));
const sourceRoot = path.resolve(__dirname, '../../../..');
const expressPath = 'packages/redbox-core/src/http/express/';

function verifyOwner(route: Declaration) {
  // Resolve the selected source export independently. Never require a path supplied by the fixture.
  const selected = require(path.join(sourceRoot, route.declaration))[route.exported];
  const matches = (Array.isArray(selected) ? selected : [selected]).filter(item => key(item) === key(route));
  assert.equal(matches.length, 1, key(route));
  const original = matches[0];
  assert.deepEqual([original.controller, original.action], [route.controller, route.action]);
  if (manifest.has(key(route))) assert.equal(original, manifest.get(key(route)));
  let expected;
  if (recordTypeApiRoutes.some(item => item === original)) {
    assert.equal(route.declaration, 'packages/redbox-core/src/api-routes/groups/recordtypes.ts');
    assert.equal(selected, recordTypeApiRoutes);
    expected = { file: expressPath + 'recordTypes.ts', export: 'mountRecordTypeRoutes' };
    assert.equal(require(path.join(sourceRoot, expected.file))[expected.export], mountRecordTypeRoutes);
  } else if (recordSchemaReadRoutes.some(item => item === original)) {
    assert.equal(route.declaration, expressPath + 'recordReads.ts');
    assert.equal(selected, recordReadRoutes);
    expected = { file: expressPath + 'recordSchemaReads.ts', export: 'mountRecordSchemaReadRoutes' };
    assert.equal(require(path.join(sourceRoot, expected.file))[expected.export], mountRecordSchemaReadRoutes);
  } else if (original === bulkDeletedRecordsRoute) {
    assert.equal(selected, bulkDeletedRecordsRoute);
  } else if (portalIdentityAdministrationRoutes.some(item => item === original)) {
    assert.equal(selected, portalIdentityAdministrationRoutes);
  } else if (portalIdentityLinkRoutes.some(item => item === original)) {
    assert.equal(selected, portalIdentityLinkRoutes);
  }
  assert.deepEqual(route.dispatch, expected, key(route));
}

const registered = registerCoreApiRoutes();
const contracts = new Map(registered.map(route => [key(route), route]));
const exceptions = ['HTTP-259', 'HTTP-264', 'HTTP-266'];
type Cell = { source: ApiRequestSource; name: string | null; mode: string; case: string; media: string;
  compared: boolean; after: { accepted: boolean; extracted: string } };
const cellKey = (cell: Cell) => JSON.stringify([cell.source, cell.name, cell.mode, cell.case]);
type Row = { id: string; method: string; path: string; contractCases: Cell[]; baseline: { resolved: boolean } };
function coverage(pattern: string, rows: Row[]) {
  const match = /^(?:(get|post|put|patch|delete|head|options|all)\s+)?(\/.*)$/i.exec(pattern);
  assert(match, pattern);
  const method = match[1]?.toLowerCase();
  const target = normalize(match[2]).replace(':token([a-z0-9]+)', ':token').replace(/\/:([A-Za-z_]\w*)\?/g, '{/:$1}');
  return rows.filter(row => row.path === target && (!method || method === 'all' || row.method === 'all' || row.method === method))
    .map(row => row.id);
}
function checkPatterns(data: typeof inventory) {
  assert.equal(new Set(data.baselineRoutes.map((r: { pattern: string }) => r.pattern)).size, data.baselineRoutes.length);
  assert.deepEqual(data.baselineCoverage, data.baselineRoutes.map(({ pattern }: { pattern: string }) => {
    const ids = coverage(pattern, data.rows);
    return { pattern, routes: ids, disposition: ids.length ? 'mapped-to-native-route' : 'unresolved' };
  }));
  assert.deepEqual(data.baselineCoverage.filter((entry: { routes: string[] }) => !entry.routes.length), []);
}
function verifyArchive() {
  assert.equal(historical.baseline, 'a49366803164429f9d8bdd249dadcdf856c9d13e');
  assert.equal(inventory.archivedBaseline, historical.baseline);
  assert.equal(inventory.provenance.historical, '26379eb3098e3bfe88cc64610e9c340651b2d7156c669f4b34f2092bcd2071dd');
  assert.equal(historical.supplemental.length, 10);
  assert.equal(historical.bundled.length, 3);
  assert.equal(historical.baselineCoverage.length, 331);
  assert.deepEqual(historical.rows.filter((row: Row) => !row.baseline.resolved).map((row: Row) => row.id), exceptions);
  checkPatterns(historical);
  const seen = new Set<string>();
  let fields = 0, extractions = 0, snapshots = 0;
  for (const original of historical.rows) {
    const row: Row = inventory.rows.find((r: Row) => r.id === original.id);
    assert(row && key(row) === key(original), original.id);
    for (const cell of original.contractCases) {
      const id = row.id + cellKey(cell);
      assert(!seen.has(id), id);
      seen.add(id);
      const matches = row.contractCases.filter(candidate => cellKey(candidate) === cellKey(cell));
      assert.equal(matches.length, 1, id);
      const actual = matches[0];
      if (cell.mode === 'extraction') {
        extractions++;
        assert(actual.compared, id);
        assert.deepEqual(cell.before, cell.after, id);
        assert.equal(actual.after.extracted, JSON.stringify(cell.after), id);
      } else {
        fields++;
        assert.equal(cell.mode, 'field');
        assert.equal(actual.after.accepted, cell.after, id);
        if (cell.before === null) snapshots++;
        else {
          assert(actual.compared, id);
          assert.equal(cell.before, cell.after, id);
          assert.equal(actual.after.extracted, cell.baselineExtracted.defined
            ? JSON.stringify(cell.baselineExtracted.value) : JSON.stringify({ $undefined: true }), id);
        }
      }
    }
  }
  assert.deepEqual([seen.size, fields, extractions, seen.size - snapshots, snapshots], [7145, 6648, 497, 5945, 1200]);
}
const samples: Record<string, unknown> = {
  absent: undefined,
  null: null,
  empty: '',
  text: 'sample',
  'numeric-string': '12',
  integer: 12,
  'zero-string': '0',
  'true-string': 'true',
  'false-string': 'false',
  boolean: true,
  array: ['sample'],
  object: { nested: 'sample' },
};

describe('Complete HTTP input inventory', () => {
  it('retains archived projections and compares strict controller body inputs independently', () => {
    // Ordered [media, field, sample, extracted, accepted] from the accepted #5077 inventory.
    const projections = new Map([
      ['HTTP-389', 'b9e2fdadd74c7f1451ab6918006565c17a02ffe91e39454113c1357a35c15e97'],
      ['HTTP-390', '8ccbcf1014feef075a0e2a5574ac99d85150f9b4c0a0a89458964f4636fae170'],
      ['HTTP-391', '7b94c284fb4b9024bdeb0bd15a9e4ef3cf09fe3c6d5b0adca7dfcadc7cb136a9']
    ] as const);
    type ProjectedRow = Row & { baseline: { bodyProjection: [string, string | null, string, string, boolean][] } }
    const guarded: ProjectedRow[] = inventory.rows.filter((row: { baseline: { bodyProjection?: unknown } }) =>
      row.baseline.bodyProjection !== undefined);
    assert.equal(guarded.length, projections.size);
    for (const [id, digest] of projections) {
      const row = guarded.find((entry: Row) => entry.id === id);
      assert(row);
      const projection: [string, string | null, string, string, boolean][] = row.baseline.bodyProjection;
      assert.equal(createHash('sha256').update(JSON.stringify(projection)).digest('hex'), digest);
      const cells: Cell[] = row.contractCases.filter((cell: Cell) => cell.source === 'body');
      assert.equal(cells.length, projection.length);
      assert.equal(contracts.get(key(row))?.request?.strictInput, true);
      for (const [index, cell] of cells.entries()) {
        const [media, name, label, extracted, accepted] = projection[index];
        assert.deepEqual([media, name, label], [cell.media, cell.name, cell.case]);
        assert(cell.compared);
        if (id === 'HTTP-389' || (id === 'HTTP-391' && name === 'draft' && label === 'object')) {
          assert.deepEqual([extracted, accepted], ['{}', true]);
          assert(Object.hasOwn(samples, label));
          const raw = samples[label];
          assert.equal(cell.after.extracted, JSON.stringify(raw === undefined ? { $undefined: true } : raw));
          assert.equal(cell.after.accepted, false);
        } else {
          assert.deepEqual(cell.after, { extracted, accepted });
        }
      }
    }
  });

  it('accounts for every native matcher, implicit HEAD, all-method route, and conditional Companion/health route', () => {
    assert.deepEqual(inventory.provenance, provenance());
    assert.equal(inventory.baseline, '68c076c07b7fd91408505f2b26882462c2e56d67');
    assert.equal(inventory.provenance.baseline, inventory.baseline);
    assert.equal(inventory.provenance.baselineDigest, '7d44c19338fb2d10aca8f0a579ed6387cfabfa7a0fa99ea58b043847bf1868b6');
    assert.equal(routes.size, declarations.length);
    assert.equal(manifest.size, ownedHttpDeclarations.length);
    assert.equal(recordTypeApiRoutes.length, 2);
    assert.equal(recordSchemaReadRoutes.length, 3);
    for (const route of [...recordTypeApiRoutes, ...recordSchemaReadRoutes, bulkDeletedRecordsRoute,
      ...portalIdentityAdministrationRoutes, ...portalIdentityLinkRoutes])
      assert.equal(manifest.get(key(route)), route);
    for (const route of declarations) verifyOwner(route);
    assert.deepEqual(Object.keys(inventory.owners).sort(),
      [...new Set(declarations.map(route => route.dispatch?.file ?? route.declaration))].sort());
    for (const file of new Set(declarations.map(route => route.dispatch?.file ?? route.declaration))) {
      assert.deepEqual(inventory.owners[file], ownerInputs(file), file);
    }
    const csrf = routes.get(key(csrfTokenRoute));
    assert(csrf);
    assert.equal(csrf.exported, 'csrfTokenRoute');
    assert.equal(csrf.declaration, expressPath + 'csrf.ts');
    assert.equal(csrf.action, csrfTokenRoute.action);
    const targets = Object.values(archived);
    assert.equal(targets.filter(target => typeof target === 'object' && target.csrf === true).length, 64);
    assert.equal(targets.filter(target => typeof target === 'object' && target.csrf === false).length, 177);
    assert.equal(targets.filter(target => typeof target === 'object' && target.locals).length, 17);
    assert.equal(routes.size, 450);
    const email = declarations.filter(route => route.controller === 'EmailTemplateAdminController' && route.action !== 'page');
    assert.equal(email.length, 17);
    assert.deepEqual(email.map(route => [key(route), route.action, route.declaration, route.exported]),
      Object.entries(archived).filter(([, target]) => typeof target === 'object' &&
        target.controller === 'EmailTemplateAdminController' && target.action !== 'page')
        .map(([pattern, target]) => [pattern, typeof target === 'object' && target.action, expressPath + 'emailTemplates.ts', 'emailTemplateRoutes']));
    assert.deepEqual(declarations.filter(route => route.controller === 'SavedGridController')
      .map(route => [key(route), route.action, route.declaration, route.exported]),
      Object.entries(archived).filter(([, target]) => typeof target === 'object' && target.controller === 'SavedGridController')
        .map(([pattern, target]) => [pattern, typeof target === 'object' && target.action, expressPath + 'savedGrids.ts', 'savedGridRoutes']));
    assert.equal(contracts.size, registered.length);
    assert.equal(contracts.size, 230);
    assert.equal(ownedHttpDeclarations.length - contracts.size, 108);
    assert.equal(inventory.rows.length, routes.size);
    assert.equal(inventory.counts.api, 178);
    assert.equal(inventory.counts.registered, contracts.size);
    for (const [name, contract] of contracts) {
      const route = routes.get(name);
      assert(route, name);
      assert.deepEqual([route.controller, route.action], [contract.controller, contract.action], name);
    }
    verifyArchive();
    for (const enabled of [true, false]) for (const rootContext of ['', '/nested/site']) {
      const expanded = new Set<string>();
      const separate = new Set<string>();
      for (const route of [
        ...inventory.rows,
        ...(enabled ? [{ method: 'all', path: '/companion' }, { method: 'all', path: '/companion/{*companionPath}' }] : []),
        ...(rootContext ? [] : [{ method: 'get', path: '/healthz' }, { method: 'get', path: '/readyz' }]),
      ]) {
        const methods = route.method === 'all' ? ['get', 'head', 'post', 'put', 'patch', 'delete', 'options']
          : route.method === 'get' ? ['get', 'head'] : [route.method];
        const pattern = canonicalHttpRoutePath(route.path);
        if (route.method === 'head' || route.method === 'all') separate.add(pattern);
        methods.forEach(method => expanded.add(method + ' ' + pattern));
      }
      const actual = portalOwnedHttpRoutes({ server: { rootContext }, companion: { enabled, route: '/companion' } });
      assert.deepEqual([...expanded].sort(), actual.map(route => route.method + ' ' + canonicalHttpRoutePath(route.path)).sort());
      for (const route of actual) {
        assert.equal(Boolean(route.separateHead), route.method === 'get' && separate.has(canonicalHttpRoutePath(route.path)));
        assert.equal(Boolean(route.reserved), !rootContext && ['/healthz', '/readyz'].includes(route.path));
      }
    }
    assert.equal(historical.rows.length, 335);
    assert.equal(historical.counts.cases, 7145);
    assert.equal(historical.rows.filter((route: { path: string }) => route.path.includes('/api/')).length, 152);
    const ids = new Map<string, string>();
    for (const row of inventory.rows) {
      assert(!ids.has(row.id), 'Duplicate declaration ' + row.id);
      ids.set(row.id, key(row));
    }
    for (const row of historical.rows) assert.equal(ids.get(row.id), key(row));
    const expectedIds = new Map<string, string>(historical.rows.map((r: Row) => [key(r), r.id]));
    for (const name of [...routes.keys()].sort())
      if (!expectedIds.has(name)) expectedIds.set(name, 'HTTP-' + String(expectedIds.size + 1).padStart(3, '0'));
    assert.deepEqual(ids, new Map([...expectedIds].map(([name, id]) => [id, name])));
    assert.deepEqual(inventory.nativeCaseGroups, historical.nativeCaseGroups);
    assert.equal(inventory.rows.length, inventory.counts.declarations);
    assert.equal(inventory.rows.reduce((n: number, row: { contractCases: unknown[] }) => n + row.contractCases.length, 0), inventory.counts.cases);
    assert(inventory.counts.cases >= historical.counts.cases);
    assert.equal(inventory.rows.filter((route: { path: string }) => route.path.includes('/api/')).length, inventory.counts.api);
    assert.equal(inventory.supplemental.length, 10);
    assert.deepEqual(inventory.supplemental.map(({ method, path }: Row) => [method, path]), [
      ['all', '/companion'], ['all', '/companion/{*companionPath}'], ['get/head', '/healthz'], ['get/head', '/readyz'],
      ['get/head', 'artifact-manifest-path'], ['all', '/:branding/:portal{/*pageNotFound}'],
      ['upgrade', 'configured-progress-socket-path'], ['upgrade', 'configured-companion-socket-path'],
      ['all', 'registered-extension-routes'], ['all', 'unmatched'],
    ]);
    assert.equal(inventory.counts.supplemental, inventory.supplemental.length);
    assert.equal(inventory.counts.bundled, inventory.bundled.length);
    assert.deepEqual(inventory.bundled.map((item: { package: string }) => item.package), ['sails-hook-redbox-storage-mongo']);
    assert.equal(inventory.supplemental.find((item: Row) => item.path === 'registered-extension-routes').owner,
      '../../application/portal/application.ts');
    assert.deepEqual(inventory.baselineRoutes, Object.entries(archived).map(([pattern, target]) => ({ pattern, target })));
    assert.equal(inventory.counts.baselineRoutePatterns, Object.keys(archived).length);
    checkPatterns(inventory);
    const cells: Cell[] = inventory.rows.flatMap((row: Row) => row.contractCases);
    assert.equal(inventory.counts.differentialCases, cells.filter(cell => cell.compared).length);
    assert.equal(inventory.counts.currentAliasSnapshotCases, cells.filter(cell => !cell.compared).length);
    assert.equal(inventory.counts.fields, inventory.rows.reduce((n: number, row: { fields: unknown[] }) => n + row.fields.length, 0));
    assert.equal(inventory.counts.baselineControllerResolved, inventory.rows.length - exceptions.length);
    assert.equal(inventory.counts.schemaGaps, 0);
    assert.equal(inventory.counts.unresolvedBaselinePatterns, 0);
    assert.equal(inventory.counts.differences, 0);
    assert.equal(
      inventory.counts.cases,
      inventory.counts.differentialCases + inventory.counts.currentAliasSnapshotCases
    );
    assert.equal(
      inventory.nativeCaseGroups.reduce(
        (count: number, group: { acceptedCases?: number; controlCases?: number }) =>
          count + (group.acceptedCases ?? 0) + (group.controlCases ?? 0),
        0
      ),
      59
    );
    for (const group of inventory.nativeCaseGroups)
      for (const id of group.routes) assert(inventory.rows.some((row: { id: string }) => row.id === id));
  });

  for (const row of inventory.rows) {
    it(`${row.id} ${row.method.toUpperCase()} ${row.path}: documented input disposition and acceptance cells`, () => {
      assert(row.current.file && row.current.export && row.disposition && row.verification.length);
      assert(
        row.baseline.resolved === !exceptions.includes(row.id),
        'Every controller action must trace to its actual baseline method, including inherited methods'
      );
      const route = routes.get(key(row));
      assert(route, row.id);
      assert.deepEqual([row.controller, row.action, row.current.file, row.current.export],
        [route.controller, route.action, route.declaration, route.exported]);
      assert.deepEqual(row.current.dispatch, route.dispatch);
      assert(Array.isArray(inventory.owners[route.dispatch?.file ?? route.declaration]));
      assert.equal(row.registered, contracts.has(key(row)));
      assert.equal(row.bodyRequired, route.request?.body?.required ?? false);
      const patterns = Object.keys(archived).filter(pattern => coverage(pattern, [row]).length);
      assert.deepEqual(row.patterns, patterns);
      assert.equal(row.baseline.routePattern, patterns[0]);
      if (row.baseline.resolved) {
        const target = archived[patterns[0]];
        const controller = typeof target === 'string' ? target.slice(0, target.lastIndexOf('.'))
          : typeof target === 'object' && target.controller ? target.controller : row.controller;
        const action = typeof target === 'string' ? target.slice(target.lastIndexOf('.') + 1)
          : typeof target === 'object' && target.controller ? target.action : row.action;
        assert.equal(row.baseline.inheritedVia ?? row.baseline.file, 'packages/redbox-core/src/controllers/' + controller + '.ts');
        assert.equal(row.baseline.action, action);
        assert(row.baseline.line > 0 && Array.isArray(row.baseline.inputs) && Array.isArray(row.baseline.helpers));
      }
      const expected = compareSchemas(route, contracts.get(key(row)), helpers, helpers, extractor, extractor);
      assert.deepEqual(row.fields, JSON.parse(JSON.stringify(expected.fields)));
      assert.deepEqual(row.schemaGaps, []);
      assert.deepEqual(expected.schemaGaps, []);
      assert.deepEqual(row.contractCases, expected.contractCases);
      // Enumerate coverage independently of the generator, including every media schema.
      const requiredCells = new Set<string>();
      const requestDefinition = route.request;
      function expectSchema(source: ApiRequestSource, media: string, schema?: ZodType) {
        if (!schema) return;
        const names = Object.keys(helpers.getObjectSchemaShape(schema) ?? {});
        for (const name of names.length ? names : [null]) {
          const add = (mode: string, label: string) => requiredCells.add(JSON.stringify(
            [media, JSON.stringify([source, name, mode, label])]
          ));
          for (const label of Object.keys(samples)) add(name === null ? 'schema' : 'field', label);
          if (name !== null) {
            add('extraction', 'primary-precedence');
            for (const fallback of requestDefinition?.legacyParamFallbacks?.[name] ?? [])
              if (fallback !== source) add('extraction', 'fallback-' + fallback);
          } else if (row.path.endsWith('/api/reporting/query')) {
            for (const operation of ['count', 'group', 'time_series', 'records', 'search', 'get_record'])
              add('schema', operation);
          }
        }
      }
      for (const source of ['params', 'query', 'headers'] as const) expectSchema(source, '', requestDefinition?.[source]);
      for (const [media, content] of Object.entries(requestDefinition?.body?.content ?? {}))
        expectSchema('body', media, content.schema);
      const seen = new Set<string>();
      for (const cell of row.contractCases) {
        const id = JSON.stringify([cell.media, cellKey(cell)]);
        assert(!seen.has(id), id);
        seen.add(id);
        assert.equal(cell.disposition, cell.compared ? 'equivalent' : 'current-snapshot', id);
        if (cell.compared) assert.deepEqual(cell.before, cell.after, id);
        else assert.equal(cell.before, null);
        assert(route.request, 'Schema-bearing route disappeared from the native declarations');
        const source = cell.source as ApiRequestSource;
        const schema: ZodType | undefined =
          source === 'body' ? route.request.body?.content[cell.media]?.schema : route.request[source];
        assert(schema);
        if (cell.mode === 'schema') {
          assert.equal(cell.name, null);
          if (row.path.endsWith('/api/reporting/query') && !Object.hasOwn(samples, cell.case))
            assert.equal(cell.after.accepted, true, cell.case);
          continue;
        }
        const field: ZodType | undefined = helpers.getObjectSchemaShape(schema)?.[cell.name];
        assert(field, 'Missing ' + source + '.' + cell.name);
        const request: Record<string, Record<string, unknown>> = { params: {}, query: {}, headers: {}, body: {} };
        if (cell.media) request.headers['content-type'] = cell.media;
        if (cell.case === 'primary-precedence') {
          for (const [i, location] of ['params', 'query', 'headers', 'body'].entries())
            request[location][cell.name] = String(31 + i);
        } else if (cell.case.startsWith('fallback-')) {
          request[cell.case.slice('fallback-'.length)][cell.name] = '12';
        } else {
          assert(Object.hasOwn(samples, cell.case), 'Unknown case ' + cell.case);
          if (samples[cell.case] !== undefined) request[source][cell.name] = samples[cell.case];
        }
        const value: unknown = (
          extractor.buildRequestSourceInput(request, route.request, source, schema) as Record<string, unknown> | undefined
        )?.[cell.name];
        const label = `${source}.${cell.name} ${cell.case}`;
        assert.equal(field.safeParse(value).success, cell.after.accepted, label);
        assert.equal(JSON.stringify(value, (_key, v) => {
          if (v === undefined) return { $undefined: true };
          if (typeof v === 'number' && !Number.isFinite(v)) return { $number: String(v) };
          return v;
        }), cell.after.extracted, label);
      }
      assert.deepEqual(seen, requiredCells, row.id);
    });
  }
});
