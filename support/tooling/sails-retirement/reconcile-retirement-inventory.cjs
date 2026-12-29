'use strict';
// Usage: node .../reconcile-retirement-inventory.cjs <SR-001-rerun.json> <AST-closure.json> <expected-full-commit-oid>
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const bytes = fs.readFileSync(path.join(__dirname, 'source-inventory.json'));
const identity = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
assert.equal(identity, 'c79fc3265e10d0a89b5acb7464f20cc881b5f4a1', 'Wrong baseline blob');
const baseline = JSON.parse(bytes);
assert.equal(baseline.sourceCommit, 'a49366803164429f9d8bdd249dadcdf856c9d13e');
assert.equal(baseline.entries.length, 1261);
assert.equal(new Set(baseline.entries.map(entry => entry.file)).size, 1261);
assert.equal(process.argv.length, 5);
const expected = process.argv[4];
assert.match(expected, /^[0-9a-f]{40}$/);
const options = { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 };
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], options);
assert.equal(git('cat-file', '-t', expected), 'commit\n');
const current = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const closure = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
assert.equal(current.sourceCommit, expected);
assert.equal(closure.commit, expected);
assert.equal(closure.tree, null);
const tracked = new Set(git('ls-tree', '-rz', '--name-only', expected).split('\0').filter(Boolean));
assert.equal(current.method.trackedFiles, tracked.size);
assert.equal(current.matchedFiles, current.entries.length);
assert.equal(new Set(current.entries.map(entry => entry.file)).size, current.entries.length);
for (const entry of current.entries) assert.ok(tracked.has(entry.file), 'Untracked candidate');
for (const item of closure.classified) {
  assert.ok(tracked.has(item.file), 'Untracked classification');
  assert.ok(typeof item.reason === 'string' && item.reason.trim(), 'Missing classification reason');
}
assert.deepEqual(closure.violations, []);
assert.deepEqual(closure.dependencies, []);
assert.equal(closure.executableViolations, 0);
assert.equal(closure.forbiddenDependencyEntries, 0);
assert.deepEqual(current.unclassified, []);
// Reproduce every field, including omitted paths, line arrays, reasons and counts.
// Both tools must exit successfully. Repeated AST findings per file are valid.
function verify(tool, supplied) {
  const output = execFileSync(process.execPath, [path.join(__dirname, tool), expected], options);
  assert.deepEqual(supplied, JSON.parse(output), 'Report differs from ' + tool);
}
verify('inventory.cjs', current);
verify('retirement-closure.cjs', closure);
const candidates = new Map(current.entries.map(entry => [entry.file, entry]));
const classifications = new Map();
for (const item of closure.classified) {
  const reasons = classifications.get(item.file) || new Set();
  reasons.add(item.reason);
  classifications.set(item.file, reasons);
}
function classify(file) {
  if (!tracked.has(file))
    return { outcome: 'removed', reason: 'Old source/output retired; migration owner retained from SR-001.' };
  if (!candidates.has(file))
    return {
      outcome: 'retained-without-candidates',
      reason: 'Committed file retained; original SR-001 signals no longer present.',
    };
  if (/package(?:-lock)?\.json$/.test(file))
    return {
      outcome: 'dependency-metadata-checked',
      reason: 'Structural manifest/lock scan: no forbidden runtime dependencies; exact owned pins.',
    };
  const reasons = classifications.get(file);
  assert.ok(reasons?.size, 'Unreconciled current candidate: ' + file);
  return { outcome: 'remaining-classified', reasons: [...reasons].sort(), lines: candidates.get(file).lines };
}
const entries = baseline.entries.map(entry => ({
  file: entry.file,
  originalClassification: entry.classification,
  migrationOwner: entry.migrationOwner,
  ...classify(entry.file),
}));
assert.equal(entries.length, 1261);
const counts = {};
for (const entry of entries) counts[entry.outcome] = (counts[entry.outcome] || 0) + 1;
const oldFiles = new Set(baseline.entries.map(entry => entry.file));
const newCandidates = current.entries
  .filter(entry => !oldFiles.has(entry.file))
  .map(entry => ({ file: entry.file, ...classify(entry.file) }));
console.log(
  JSON.stringify(
    {
      baseline: baseline.sourceCommit,
      sourceCommit: current.sourceCommit,
      method:
        'Rerun original SR-001 method; reconcile every baseline file against committed paths/candidates and successful AST/dependency closure. Removed/renamed source retains original migration owner. Historical names, finite conversions and explicit neutral parameter inputs are classified.',
      baselineFiles: entries.length,
      currentMatchedFiles: current.matchedFiles,
      executableViolations: closure.executableViolations,
      forbiddenDependencyEntries: closure.forbiddenDependencyEntries,
      counts,
      entries,
      newCandidates,
    },
    null,
    2
  )
);
