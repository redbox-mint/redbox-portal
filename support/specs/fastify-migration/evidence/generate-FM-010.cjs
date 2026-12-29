'use strict';

// Offline only. stdout is JSON. No source or evidence file is modified.
// --inspect historical.json | --emit historical.json decisions.json | --check
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../..');
const core = path.join(root, 'packages/redbox-core');
const fromCore = createRequire(path.join(core, 'package.json'));
fromCore('ts-node').register({ project: path.join(core, 'test/tsconfig.json'), transpileOnly: true });
const { match } = fromCore('path-to-regexp');
const { composeRoutes, coreRoutePrecedence, expressRuntimePath } = fromCore('./dist/http/fastify/routes.js');
const { productionInventoryOrder, inventoryRegistration, inventoryDispatchRegistrations } = fromCore('./test/http/fastify/inventory-fixture.ts');
const historicalHash = 'c00c8a6239a8ee7c3a63003011c31579603d4d3ed8f20c49e8eb359f2b052ca7';
const splitReason = 'FM-034 must split GET downloads and TUS ALL while retaining the GET-to-TUS HEAD guard fallthrough; duplicate native ownership is deliberately unsupported.';
const pair = (a, b) => JSON.stringify([a, b].sort());
const key = row => pair(row.winner, row.over);
// Keep the historical dispositions and reasons intact. The production prefix
// records the later decision for exactly these two directional pairs.
const promotions = ['394ddcf5e5780223', '2f0b097b7c4390c0'].map(id => {
  const winner = 'core-http-get-' + id;
  const over = 'core-http-all-' + id;
  return {
    name: 'legacy.' + winner + '.over.' + over, winner, over,
    reason: 'Retained attachment GET handles downloads before TUS ALL; HEAD explicitly continues to TUS after the download guards.',
  };
});
const splits = new Set(promotions.map(key));
const intent = ({ name, reason, winner, over }) => ({ name, reason, winner, over });
const print = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
function index(rows) {
  assert(Array.isArray(rows));
  const result = new Map(rows.map(row => [key(row), row]));
  assert.equal(result.size, rows.length, 'Duplicate pair');
  return result;
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  assert(['--inspect', '--emit', '--check'].includes(mode), 'Expected --inspect, --emit or --check');
  assert.equal(args.length, { '--inspect': 1, '--emit': 2, '--check': 0 }[mode]);
  const previous = new Map();
  if (mode !== '--check') {
    const raw = readFileSync(args[0]);
    assert.equal(createHash('sha256').update(raw).digest('hex'), historicalHash, 'Expected bd33f66c4 report');
    for (const [id, row] of index(JSON.parse(raw.toString('utf8')))) previous.set(id, row);
    assert.equal(previous.size, 210);
  }
  const compiled = index(coreRoutePrecedence);
  assert.equal(compiled.size, 250);
  assert.deepEqual(coreRoutePrecedence.slice(0, promotions.length), promotions, 'FM-034 promotion drift');
  const rows = productionInventoryOrder();
  assert.equal(rows.length, 450);
  const positions = new Map(rows.map((row, i) => [row.name, i]));
  assert.equal(positions.size, rows.length);
  const registrations = rows.map(inventoryRegistration);
  const policyNames = [...new Set(registrations.flatMap(r => r.effectivePolicies ?? []).filter(n => n !== false))];
  // No caller precedence. checkOverlaps reports the full unresolved source set
  // before native installation. Never accept unrelated or partial failures.
  async function unresolved(precedence) {
    try {
      await composeRoutes(registrations, { policyNames, legacyOrder: true, rootContext: '', precedence });
    } catch (error) {
      if (error.name !== 'ExtensionError' || error.provider !== 'host' ||
          !error.message.startsWith('Extension host: route overlap at ')) throw error;
      return error.message.slice('Extension host: '.length).split('\n').map(line => {
        const parts = /^route overlap at (\S+): (\S+) \/ (\S+) requires named precedence with a reason$/.exec(line);
        assert(parts, 'Unexpected composer diagnostic: ' + line);
        const [, witness, a, b] = parts;
        assert(positions.has(a) && positions.has(b) && a !== b, line);
        return { witness, a, b };
      });
    }
    assert.fail('Missing unresolved source pairs');
  }
  const discovered = new Map();
  const detail = row => ({
    name: row.name, index: positions.get(row.name), collection: row.source.export,
    controller: row.controller, action: row.action, access: row.access.effectivePolicies,
    csrf: row.csrf.effective, head: row.head.behavior,
  });
  const diagnostics = [];
  const allPairs = await unresolved([]);
  for (const { witness, a, b } of allPairs) {
    // The native expander bubbles explicit HEAD declarations to the front.
    // Source order comes from Express, never the order in the diagnostic.
    const [first, second] = [positions.get(a), positions.get(b)].sort((x, y) => x - y).map(i => rows[i]);
    for (const row of [first, second]) {
      assert.equal(expressRuntimePath(row.original.path), row.path);
      assert(match(row.path)(witness), 'Witness misses Express pattern ' + row.name + ': ' + witness);
    }
    const winner = first.name;
    const over = second.name;
    const id = pair(a, b);
    assert(!discovered.has(id), 'Duplicate native pair ' + id);
    const split = splits.has(id);
    if (split) {
      assert.equal(first.method, 'get');
      assert.equal(first.action, 'doAttachment');
      assert.equal(first.source.export, 'datastreamReadRoutes');
      assert.equal(first.original.headBehavior, 'fallthrough');
      assert.equal(first.path, second.path);
      assert.equal(second.action, 'doAttachment');
      assert.equal(compiled.get(id).winner, winner);
      assert.equal(compiled.get(id).over, over);
      assert.equal(first.head.explicitTarget, over);
      assert.equal(second.method, 'all');
      assert.equal(second.source.export, 'resumableUploadRoutes');
    }
    const row = {
      name: 'legacy.' + winner + '.over.' + over, winner, over,
      reason: split ? splitReason : null, disposition: split ? 'FM-034' : 'declared',
      firstPath: first.original.path, secondPath: second.original.path,
      firstMethod: first.method, secondMethod: second.method, witness,
    };
    const prior = previous.get(id);
    if (mode !== '--check') {
      const changes = prior ? Object.keys(row).filter(k => k !== 'reason' && prior[k] !== row[k]) : ['new'];
      if (prior && prior.reason.startsWith('Preserve ')) {
        for (const item of [first, second]) {
          if (!prior.reason.includes(item.controller + '.' + item.action)) changes.push('review label ' + item.name);
        }
      }
      if (split) assert(prior && prior.reason === splitReason && !changes.length, 'Review changed FM-034 pair');
      if (!changes.length) row.reason = prior.reason;
      else diagnostics.push({ changes, candidate: row, first: detail(first), second: detail(second), prior });
    }
    discovered.set(id, row);
  }
  for (const id of splits) assert(discovered.has(id), 'Missing FM-034 pair ' + id);
  const missing = [...previous.values()].filter(row => !discovered.has(key(row)));
  const report = [...discovered.values()];
  if (mode === '--inspect') {
    print({ total: report.length, retained: report.length - diagnostics.length, missing, review: diagnostics, report });
    return;
  }
  if (mode === '--emit') {
    const decisions = JSON.parse(readFileSync(args[1], 'utf8'));
    const reviewed = index(decisions.review);
    const retired = index(decisions.missing);
    assert.equal(reviewed.size, diagnostics.length, 'Review exactly the new or changed pairs');
    assert.equal(retired.size, missing.length, 'Account for every missing pair');
    for (const prior of missing) {
      const decision = retired.get(key(prior));
      assert(decision && decision.winner === prior.winner && decision.over === prior.over);
      assert(typeof decision.reason === 'string' && decision.reason.trim(), 'Explain missing pair ' + prior.name);
    }
    for (const { candidate } of diagnostics) {
      const decision = reviewed.get(key(candidate));
      assert(decision && typeof decision.reason === 'string' && decision.reason.trim(), candidate.name);
      assert.deepEqual(decision, { ...candidate, reason: decision.reason }, 'Review exact direction and witness');
      candidate.reason = decision.reason;
    }
  } else {
    for (const row of report) {
      if (row.disposition === 'FM-034') continue;
      const declared = compiled.get(key(row));
      assert(declared && typeof declared.reason === 'string' && declared.reason.trim(), row.name);
      row.reason = declared.reason;
    }
  }
  const precedence = report.filter(row => row.disposition === 'declared').map(intent);
  assert.equal(precedence.length, report.length - 2);
  assert.equal(new Set(precedence.map(row => row.name)).size, precedence.length);
  const pending = await unresolved(precedence);
  assert.deepEqual(pending, allPairs.filter(({ a, b }) => splits.has(pair(a, b))),
    'Reviewed declarations must leave exactly the two historical GET/TUS witnesses');
  if (mode === '--check') {
    assert.equal(precedence.length, 248);
    assert.deepEqual(precedence, coreRoutePrecedence.slice(promotions.length));
    assert.deepEqual(report, JSON.parse(readFileSync(path.join(__dirname, 'FM-010.overlaps.json'), 'utf8')));
    const plan = await composeRoutes(inventoryDispatchRegistrations(rows), {
      policyNames, legacyOrder: true, rootContext: '', precedence: coreRoutePrecedence,
    });
    assert.equal(plan.routes.length, 450);
    for (const { winner, over } of promotions) {
      const bindings = plan.bindings.filter(item => [winner, over].includes(item.route.declaration.name));
      for (const method of require('node:http').METHODS)
        assert.deepEqual(bindings.filter(item => item.method === method).map(item => [item.route.declaration.name, item.kind]),
          [[method === 'GET' ? winner : over, 'action']], winner + ' ' + method);
    }
    print({ verified: report.length, declared: compiled.size, historical: precedence.length, promoted: promotions.length, deferred: 0 });
  } else {
    print({ report, precedence, additions: diagnostics.map(({ candidate }) => intent(candidate)),
      remove: [...missing, ...diagnostics.flatMap(item => item.prior ? [item.prior] : [])].map(intent) });
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
