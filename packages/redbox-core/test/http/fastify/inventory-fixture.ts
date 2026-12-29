import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { apiRouteRegistrations, type RouteRegistration } from '../../../dist/http/fastify/routes';
import type { ApiRouteDefinition } from '../../../dist/api-routes/types';

const root = path.resolve(__dirname, '../../../../..');
export interface InventoryRoute {
  name: string;
  kind: string;
  apiDeclaration: unknown;
  method: RouteRegistration['declaration']['method'];
  path: string;
  original: { method: string; path: string; controller?: string; action?: string; csrf?: boolean; access?: string };
  source: { file: string; export: string; index?: number };
  implementation: { file: string };
  controller: string | null;
  action: string | null;
  access: { effectivePolicies: (string | false)[]; declaredAccess: string | null };
  csrf: { effective: string };
  head: { behavior: string; explicitTarget?: string | null };
}
export const inventory: { routes: InventoryRoute[] } = JSON.parse(
  readFileSync(path.join(root, 'support/specs/fastify-migration/evidence/FM-002.inventory.json'), 'utf8')
);
const registrations = apiRouteRegistrations();
const api = new Map(registrations.map(route => [route.declaration.name, route]));
assert.equal(api.size, registrations.length, 'Duplicate registered API identity');

function compiledDeclaration(row: InventoryRoute) {
  const source = require(path.join(root, row.source.file.replace('/src/', '/dist/').replace(/\.ts$/, '.js')))[
    row.source.export
  ];
  assert.equal(Array.isArray(source), row.source.index !== undefined, row.name);
  return Array.isArray(source) ? source[row.source.index!] : source;
}

/** Actual executable validation objects; policies/CSRF are the retained FM-002
 * mount metadata, whose generator/source-hash drift check runs in routes.test.
 */
export function inventoryRegistration(row: InventoryRoute): RouteRegistration {
  const declaration = compiledDeclaration(row);
  assert(declaration, 'Missing compiled source for ' + row.name);
  assert.equal(declaration.path, row.original.path);
  assert.equal(declaration.controller ?? null, row.controller, row.name);
  assert.equal(declaration.action ?? null, row.action, row.name);
  assert.equal(declaration.csrf, row.original.csrf, row.name);
  assert.equal(declaration.method, row.method);
  const effectiveCsrf =
    row.csrf.effective === 'protect except GET/HEAD/OPTIONS' && ['get', 'head', 'options'].includes(row.method)
      ? 'none'
      : row.csrf.effective.replace(' on ALL methods, including HEAD/OPTIONS', '');
  const registered = api.get(row.name);
  assert.equal(Boolean(registered), row.kind === 'api', row.name);
  assert.equal(Boolean(registered), Boolean(row.apiDeclaration), row.name);
  if (registered) {
    assert.equal(registered.declaration.api, declaration, row.name);
    assert.deepEqual(registered.effectivePolicies, row.access.effectivePolicies, 'API policy drift: ' + row.name);
    assert.equal(registered.declaration.head?.kind === 'deny', row.head.behavior === 'explicit-405',
      'API HEAD drift: ' + row.name);
    if (registered.effectiveCsrf !== undefined) assert.equal(registered.effectiveCsrf, effectiveCsrf, row.name);
    return { ...registered, effectiveCsrf };
  }
  const effective = row.access.effectivePolicies;
  return {
    provider: '@researchdatabox/redbox-core',
    effectivePolicies: effective,
    effectiveCsrf,
    declaration: {
      name: row.name,
      method: row.method,
      path: declaration.path,
      controller: row.controller ?? 'Portal',
      action: row.action ?? row.source.export,
      csrf: declaration.csrf,
      validation: declaration.request as ApiRouteDefinition['request'],
      access:
        row.access.declaredAccess === 'public'
          ? { kind: 'public' }
          : effective.includes(false)
            ? { kind: 'deny' }
            : effective.length
              ? { kind: 'policies', names: effective as [string, ...string[]] }
              : { kind: 'public' },
      ...(row.method === 'get' && row.head.behavior === 'explicit-405'
        ? { head: { kind: 'deny', allow: 'GET' } as const }
        : {}),
    },
  };
}

/**
 * Individual source probes retain every replacement reservation. When the
 * download and its TUS continuation coexist, use their executable metadata
 * so only the ALL handler has a concrete HEAD binding.
 */
export function inventoryDispatchRegistrations(rows: readonly InventoryRoute[]): RouteRegistration[] {
  const names = new Set(rows.map(row => row.name));
  const paired = new Set<string>();
  for (const row of rows) {
    const target = row.head.explicitTarget;
    if (row.source.export !== 'datastreamReadRoutes' || row.action !== 'doAttachment' || !target || !names.has(target))
      continue;
    paired.add(row.name);
    paired.add(target);
  }
  return rows.map(row => {
    const original = inventoryRegistration(row);
    if (!paired.has(row.name)) return original;
    const source = compiledDeclaration(row);
    const [registration] = apiRouteRegistrations({ declarations: [source] });
    assert(registration);
    assert.equal(registration.declaration.name, row.name);
    assert.deepEqual(registration.effectivePolicies, original.effectivePolicies, row.name);
    assert.equal(registration.effectiveCsrf, original.effectiveCsrf, row.name);
    if (row.method === 'get') {
      assert.equal(row.source.export, 'datastreamReadRoutes');
      assert.equal(row.head.explicitTarget, row.name.replace('-get-', '-all-'));
      assert.equal(registration.declaration.head?.kind, 'none', row.name);
    } else {
      assert.equal(row.source.export, 'resumableUploadRoutes');
      assert.equal(registration.effectiveCsrf, 'apiProtect', row.name);
    }
    return registration;
  });
}

/** Mount order comes from the production composition and each owning adapter,
 * rather than the inventory generator's import order. No controllers are run.
 */
export function productionInventoryOrder(): InventoryRoute[] {
  const file = 'packages/redbox-core/src/application/portal/http.ts';
  const application = ts.createSourceFile(file, readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const portal = application.statements.find(
    (node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'PortalHttp'
  );
  const prepare = portal?.members.find(
    (node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && node.name.getText(application) === 'prepare'
  );
  assert(prepare?.body, 'Missing PortalHttp.prepare');
  const calls = new Map<string, { target: string; line: number; position: number }>();
  function collect(node: ts.Node): void {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      const target = node.expression.getText(application);
      const match = /^(?:http\.)?(mount\w+)$/.exec(target);
      if (match) {
        const position = node.getStart(application);
        const line = application.getLineAndCharacterOfPosition(position).line + 1;
        assert(!calls.has(match[1]), 'Repeated portal mount ' + target);
        calls.set(match[1], { target, line, position });
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(prepare.body);
  const ordering: {
    routes: { name: string; collection: string; productionStage: number }[];
    productionStages: { target: string; line: number; file: string }[];
  } = JSON.parse(readFileSync(path.join(root, 'support/specs/fastify-migration/evidence/FM-004.ordering.json'), 'utf8'));
  const stages = new Map(ordering.routes.map(row => [row.name, row]));
  assert.equal(stages.size, ordering.routes.length);
  assert.equal(stages.size, inventory.routes.length);
  assert.equal(new Set(inventory.routes.map(row => row.name)).size, stages.size);
  const authentication = new Map<string, number>();
  const positions = new Map<string, number>();
  const owners = new Map<string, string>();
  for (const row of inventory.routes) {
    const key = row.source.file + '#' + row.source.export;
    if (owners.has(key)) continue;
    const source = ts.createSourceFile(
      row.source.file,
      readFileSync(path.join(root, row.source.file), 'utf8'),
      ts.ScriptTarget.Latest,
      true
    );
    const isMount = (node: ts.Node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && !!node.name?.text.startsWith('mount');
    const mounts = source.statements.filter(isMount);
    if (!mounts.length) {
      const implementation = ts.createSourceFile(
        row.implementation.file,
        readFileSync(path.join(root, row.implementation.file), 'utf8'),
        ts.ScriptTarget.Latest,
        true
      );
      mounts.push(...implementation.statements.filter(isMount));
    }
    const referencing = mounts.filter(node => {
      let found = false;
      const visit = (child: ts.Node) => {
        if (ts.isIdentifier(child) && child.text === row.source.export) found = true;
        ts.forEachChild(child, visit);
      };
      if (node.body) visit(node.body);
      return found;
    });
    const candidates = referencing.length ? referencing : mounts;
    assert.equal(candidates.length, 1, 'Unambiguous production mount for ' + key);
    const owner = candidates[0].name!.text;
    const call = calls.get(owner);
    assert(call, 'Production composition calls ' + owner);
    const position = call.position;
    owners.set(key, owner);
    // Shared mounts may register several collections (e.g. forms before the
    // configuration loop, font delivery after branding). Keep their body order.
    const body = candidates[0].body;
    assert(body, 'Missing mount body for ' + key);
    let reference = body.end;
    const locate = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node.text === row.source.export) reference = Math.min(reference, node.pos);
      ts.forEachChild(node, locate);
    };
    locate(body);
    if (owner === 'mountRecordReadRoutes') {
      const schema = body.statements.find(statement =>
        ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) &&
        statement.expression.expression.getText() === 'mountRecordSchemaReadRoutes'
      );
      assert(schema && schema.pos < reference, 'Expected schema adapter before ordinary record reads');
    }
    // Login metadata lists GET before HEAD and logout POST before GET. Read the
    // concrete registrations instead of using a non-transitive pairwise override.
    if (owner === 'mountAuthenticationRoutes') {
      for (const statement of body.statements) {
        if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
        const call = statement.expression;
        const method = /^router\.(get|post|head)$/.exec(call.expression.getText());
        if (!method) continue;
        const url = call.arguments[0];
        assert(url && ts.isStringLiteral(url));
        const name = method[1] + ' ' + url.text;
        assert(!authentication.has(name), name);
        authentication.set(name, statement.pos);
      }
    }
    positions.set(key, position + (reference - body.pos) / (body.end - body.pos + 1));
  }
  const keyOf = (row: InventoryRoute) => row.source.file + '#' + row.source.export;
  const localOrder = (row: InventoryRoute) => {
    if (row.source.export === 'authenticationRoutes') {
      const position = authentication.get(row.method + ' ' + row.path);
      assert(position !== undefined, row.name);
      return position;
    }
    return row.source.index ?? 0;
  };
  assert.equal(authentication.size, inventory.routes.filter(row => row.source.export === 'authenticationRoutes').length);
  for (const row of inventory.routes) {
    const entry = stages.get(row.name);
    assert(entry && entry.collection === row.source.export, row.name);
    const stage = ordering.productionStages[entry.productionStage];
    const call = calls.get(owners.get(keyOf(row))!)!;
    assert.equal(stage.file, file, row.name);
    assert.equal(stage.target, call.target, row.name);
    assert.equal(stage.line, call.line, row.name);
    localOrder(row);
  }
  // mountRecordReadRoutes invokes the schema adapter before its filtered loop.
  const schemaFirst = (row: InventoryRoute) => Number(!row.implementation.file.endsWith('/recordSchemaReads.ts'));
  return [...inventory.routes].sort((a, b) =>
    positions.get(keyOf(a))! - positions.get(keyOf(b))! || schemaFirst(a) - schemaFirst(b) || localOrder(a) - localOrder(b)
  );
}
