'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const auditor = path.resolve(__dirname, '../../support/tooling/sails-retirement/retirement-closure.cjs');

for (const [label, source, count] of [
  ['complete comment', '<!-- sails.lift(); -->', 0],
  ['overlapping delimiters', '<!<!-- ignored -->-- sails.lift(); -->', 0],
  ['unterminated trailing comment', '<!-- sails.lift();', 0],
  ['overlap creating an unterminated comment', '<!<!-- ignored -->-- sails.lift();', 0],
  ['live code after overlapping comments', '<!<!-- ignored -->-- sails.lift(); -->\nsails.lower();', 1],
  ['live code before an unterminated comment', 'sails.lift(); <!-- unfinished', 1],
  ['first close ends a nested HTML comment', '<!-- outer <!-- nested --> sails.lift(); -->', 1],
]) {
  test(`retirement audit strips HTML ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-html-'));
    try {
      fs.writeFileSync(path.join(directory, 'fixture.ejs'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      assert.equal(result.error, undefined);
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  ['exact rejected EJS fixture', "fs.writeFileSync(file, '<%= sails.config.appUrl %>');", 0],
  ['evaluated legacy path', "eval('sails.config.appUrl');", 1],
  ['live access beside the fixture', "fs.writeFileSync(file, '<%= sails.config.appUrl %>'); sails.lift();", 1],
]) {
  test(`retirement audit checks CLI ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-view-audit-'));
    try {
      const fixture = path.join(directory, 'packages/redbox-dev-tools/test');
      fs.mkdirSync(fixture, { recursive: true });
      fs.writeFileSync(path.join(fixture, 'cli.test.ts'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      assert.equal(result.error, undefined);
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  ['forbidden package table', "const rejected = ['sails','sails.io.js','skipper','waterline'].includes(leaf);", 0],
  ['actual forbidden package import', "require('sails.io.js');", 1],
  [
    'unrelated runtime path',
    "const rejected = ['sails','sails.config.synthetic','skipper','waterline'].includes(leaf);",
    1,
  ],
]) {
  test(`retirement audit distinguishes ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-graph-audit-'));
    try {
      const fixture = path.join(directory, 'packages/redbox-core/test/qualification');
      fs.mkdirSync(fixture, { recursive: true });
      fs.writeFileSync(path.join(fixture, 'installed-dependency-graph.cjs'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  [
    'known finite conversion',
    "const names = {'sails.services.planattachmentservice.preserveIds':'wsu.plan.preserveIds'};",
    0,
  ],
  [
    'wrong target for a known conversion',
    "const names = {'sails.services.planattachmentservice.preserveIds':'wsu.unknown'};",
    1,
  ],
  ['evaluated conversion string', "resolve('sails.services.planattachmentservice.preserveIds');", 1],
  ['unknown conversion', "const names = {'sails.services.unknown.run':'wsu.unknown'};", 1],
  ['live access', 'sails.services.planattachmentservice.preserveIds();', 1],
]) {
  test(`retirement audit checks WSU ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-wsu-audit-'));
    try {
      const fixture = path.join(directory, 'node_modules/redbox-hook-wsu/dist');
      fs.mkdirSync(fixture, { recursive: true });
      fs.writeFileSync(
        path.join(directory, 'node_modules/redbox-hook-wsu/package.json'),
        JSON.stringify({ name: 'redbox-hook-wsu' })
      );
      fs.writeFileSync(path.join(fixture, 'migration-data.js'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  [
    'offline manifest rejection',
    "if (pkg.sails != null) findings.push('sails: remove legacy hook discovery metadata');",
    0,
  ],
  ['loading the legacy manifest value', 'load(pkg.sails);', 1],
  [
    'live runtime access beside the rejection check',
    "if (pkg.sails != null) findings.push('sails: remove legacy hook discovery metadata'); sails.lift();",
    1,
  ],
]) {
  test(`retirement audit checks CLI ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-cli-audit-'));
    try {
      const fixture = path.join(directory, 'packages/redbox-dev-tools/src');
      fs.mkdirSync(fixture, { recursive: true });
      fs.writeFileSync(path.join(fixture, 'cli.ts'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [name, declaration, violations] of [
  ['exported module API', 'export declare const liveOniTemplatingService: unknown;', 0],
  ['ambient global', 'declare const SyntheticService: unknown;', 1],
  ['implicit runtime global in a module', 'export {}; declare const SyntheticService: unknown;', 1],
  ['global augmentation', 'export {}; declare global { const SyntheticService: unknown; }', 1],
  ['global augmentation with export', 'export {}; declare global { export const SyntheticService: unknown; }', 1],
]) {
  test(`retirement audit distinguishes ${name}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-audit-'));
    try {
      fs.writeFileSync(path.join(directory, 'fixture.d.ts'), declaration);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      assert.equal(result.error, undefined);
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, violations, result.stdout + result.stderr);
      assert.equal(audit.forbiddenDependencyEntries, 0);
      assert.equal(result.status, violations ? 1 : 0);
      if (!violations)
        assert(
          audit.classified.some(entry => entry.reason === 'Explicit module export declaration; no ambient global')
        );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  ['queued legacy data', "const data = { function: 'sails.services.pdfservice.createPDF' };", 0],
  ['live queue service access', 'sails.services.pdfservice.createPDF();', 1],
]) {
  test(`retirement audit classifies ${label} without exempting executable identifiers`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-queue-audit-'));
    try {
      const fixture = path.join(directory, 'packages/redbox-core/test/queues');
      fs.mkdirSync(fixture, { recursive: true });
      fs.writeFileSync(path.join(fixture, 'QueueMongo.test.ts'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  ['retained configuration data', "export const data = [{ function: 'sails.services.pdfservice.createPDF' }];", 0],
  ['live service access in the literal table', 'sails.services.pdfservice.createPDF();', 1],
  ['unrelated retired path in the literal table', "const path = 'sails.config.synthetic';", 1],
]) {
  test(`retirement audit checks ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-config-audit-'));
    try {
      const fixture = path.join(directory, 'packages/redbox-core/test/configuration');
      fs.mkdirSync(fixture, { recursive: true });
      fs.writeFileSync(path.join(fixture, 'legacyInventoryTypes.ts'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, suffix, count] of [
  ['auditor alone', '', 0],
  ['live code beside auditor constants', '\nsails.lift();\n', 1],
  ['evaluated code beside auditor constants', "\neval('sails.config.appUrl');\n", 1],
]) {
  test(`retirement audit inspects its own executable ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-self-'));
    try {
      const file = path.join(directory, 'support/tooling/sails-retirement/retirement-closure.cjs');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, fs.readFileSync(auditor, 'utf8') + suffix);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}
for (const [label, filename, source, count] of [
  ['historical JSON', 'configuration-inventory.json', JSON.stringify({ baseline: 'sails.config.appUrl' }), 0],
  ['invalid JSON', 'configuration-inventory.json', 'sails.lift();', 1],
  ['adjacent executable', 'fixture.cjs', 'sails.lift();', 1],
]) {
  test(`retirement audit checks permanent fixture ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-data-'));
    try {
      const file = path.join(directory, 'test/fixtures/sails-retirement', filename);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  ['metadata snapshot', 'const snapshot = { sails: pkg.sails ?? null };', 0],
  ['executed metadata', 'load(pkg.sails);', 1],
  ['live access beside snapshot', 'const snapshot = { sails: pkg.sails ?? null }; sails.lift();', 1],
]) {
  test(`retirement audit checks offline inventory ${label}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-inventory-'));
    try {
      const file = path.join(directory, 'support/tooling/sails-retirement/inventory.cjs');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [label, source, count] of [
  ['aliased require', "const legacy = require('sails'); legacy.lift();", 1],
  ['default import alias', "import framework from 'sails'; framework.lift();", 1],
  ['namespace import alias', "import * as framework from 'sails';", 1],
  ['dynamic import', "const framework = await import('sails');", 1],
  ['import equals alias', "import framework = require('sails');", 1],
  ['package subpath', "const framework = require('sails/lib/app');", 1],
  ['re-export', "export { lift as start } from 'sails';", 1],
  ['retired persistence package', "const legacy = require('waterline');", 1],
  ['historical neutral package', "const common = require('@researchdatabox/sails-ng-common');", 0],
  ['inert package name', "const framework = 'sails';", 0],
]) {
  test(`retirement audit checks ${label} by module specifier`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-import-'));
    try {
      fs.writeFileSync(path.join(directory, 'fixture.ts'), source);
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

for (const [name, redbox, count] of [
  ['@institution/customization', { extension: '.' }, 1],
  ['@other/vendor-library', undefined, 0],
  ['redbox-hook-institution', undefined, 1],
]) {
  test(`retirement audit detects installed extension source in ${name}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-retirement-scoped-'));
    try {
      const extension = path.join(directory, 'node_modules', name);
      fs.mkdirSync(path.join(extension, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(extension, 'package.json'), JSON.stringify({ name, version: '1.0.0', redbox }));
      fs.writeFileSync(path.join(extension, 'dist/index.js'), "const legacy = require('sails'); legacy.lift();");
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      const audit = JSON.parse(result.stdout);
      assert.equal(audit.executableViolations, count, result.stdout + result.stderr);
      assert.equal(result.status, count ? 1 : 0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('installed links retain internal packages and terminate cycles, escape fails closed', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'retirement-links-'));
  try {
    const root = path.join(temp, 'root');
    const modules = path.join(root, 'node_modules');
    const pkg = path.join(modules, '.store', 'example');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'sails', redbox: true }));
    fs.writeFileSync(path.join(pkg, 'source.js'), 'sails.lift();');
    fs.symlinkSync(pkg, path.join(modules, 'alias'), 'dir');
    fs.symlinkSync(modules, path.join(pkg, 'node_modules'), 'dir');
    const run = () => spawnSync(process.execPath, [auditor, '--tree', root], { encoding: 'utf8', timeout: 15000 });
    const result = run();
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.forbiddenDependencyEntries, 1);
    assert.ok(report.executableViolations > 0);
    for (const target of [path.join(modules, 'external'), path.join(pkg, 'package.json')]) {
      if (target.endsWith('.json')) fs.unlinkSync(target);
      fs.symlinkSync(temp, target, 'dir');
      const rejected = run();
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr, /Artifact link escapes root/);
      fs.unlinkSync(target);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('reconciliation binds exact reports, commit and historical inventory', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'retirement-reports-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull });
    const options = { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 };
    const git = (...args) => require('node:child_process').execFileSync('git', args, options).trim();
    git('init', '-q', '--object-format=sha1');
    fs.writeFileSync(path.join(cwd, 'synthetic-5078.md'), 'Sails\n');
    git('add', 'synthetic-5078.md');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    const id = git('rev-parse', 'HEAD');
    const tool = name => path.join(path.dirname(auditor), name + '.cjs');
    const run = (...args) => spawnSync(process.execPath, args, options);
    const inventory = JSON.parse(run(tool('inventory'), id).stdout);
    const closure = JSON.parse(run(auditor, id).stdout);
    const reconcile = tool('reconcile-retirement-inventory');
    function check(change, expected = id, script = reconcile) {
      const a = structuredClone(inventory);
      const b = structuredClone(closure);
      change(a, b);
      fs.writeFileSync(path.join(cwd, 'a'), JSON.stringify(a));
      fs.writeFileSync(path.join(cwd, 'b'), JSON.stringify(b));
      return run(script, 'a', 'b', expected);
    }
    const ok = check(() => {});
    assert.equal(ok.status, 0, ok.stderr);
    const result = JSON.parse(ok.stdout);
    assert.equal(result.baselineFiles, 1261);
    assert.equal(result.newCandidates[0].file, 'synthetic-5078.md');
    for (const mutate of [
      a => { a.entries.push(a.entries[0]); a.matchedFiles++; },
      a => { a.entries[0].file = 'absent.md'; },
      a => { a.matchedLines++; },
      a => { a.counts = {}; },
      a => { a.entries = []; a.matchedFiles = 0; },
      (a, b) => { a.sourceCommit = b.commit = null; },
      (a, b) => { b.commit = '0'.repeat(40); },
      (a, b) => { b.tree = cwd; },
      (a, b) => { b.scannedFiles++; },
      (a, b) => { b.classified.push(b.classified[0]); },
      (a, b) => { b.classified[0].reason = 'invented'; },
      (a, b) => { b.classified[0].file = 'absent.md'; },
      (a, b) => { b.violations.push({}); },
      (a, b) => { b.dependencies.push({}); },
      (a, b) => { b.executableViolations++; },
      (a, b) => { b.forbiddenDependencyEntries++; },
    ]) assert.equal(check(mutate).status, 1);
    for (const bad of ['HEAD', git('rev-parse', 'HEAD^{tree}')]) {
      assert.equal(check((a, b) => { a.sourceCommit = b.commit = bad; }, bad).status, 1);
      assert.equal(run(auditor, bad).status, 1);
      assert.equal(run(tool('inventory'), bad).status, 1);
    }
    const copy = path.join(cwd, 'reconcile.cjs');
    fs.copyFileSync(reconcile, copy);
    fs.writeFileSync(path.join(cwd, 'source-inventory.json'), '{}');
    assert.match(check(() => {}, id, copy).stderr, /Wrong baseline blob/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('committed and extracted single-signal scripts receive the same AST checks', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'retirement-script-paths-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull });
    const options = { cwd, env, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 };
    const git = (...args) => require('node:child_process').execFileSync('git', args, options).trim();
    function put(name, data) {
      const dest = path.join(cwd, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }
    const bad = {
      'z-owned/request.js': "req [ 'param' ] ('id');",
      'z-owned/response.ts': 'res ?. view ();',
      'z-owned/socket.js': "io['socket'];",
      'z-owned/optional.ts': "req\n ?. [ 'validate' ]?.();",
      'z-owned/space.js': 'res /* gap */ . badRequest();',
      'z-owned/cast.ts': "(io as any)?.['socket'];",
      'skills/live.js': 'res?.ok();',
      'support/docs/actual.js': 'req . file();',
      'support/wiki/import.mts': "import legacy from 'sails';",
      'support/specs/import.cts': "import legacy = require('waterline');",
      'packages/redbox-core/src/forms/ContextVariables.ts': "req['param']('id');",
    };
    for (const [name, source] of Object.entries(bad)) put(name, source);
    put('packages/redbox-core/src/queries/Reports.ts', "req.param('id');");
    put('safe.ts', "const samples = [\"req['param']()\", 'res?.view()', 'io.socket']; req.params; res.status(200);");
    put('support/docs/guide.md', 'sails.lift();');
    put('test/tooling/retirement-closure.test.cjs', fs.readFileSync(__filename));
    for (const file of ['inventory.cjs', 'retirement-closure.cjs', 'reconcile-retirement-inventory.cjs'])
      put('support/tooling/sails-retirement/' + file, fs.readFileSync(path.join(path.dirname(auditor), file)));
    git('init', '-q', '--object-format=sha1');
    git('add', '.');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'scripts');
    function inspect(...args) {
      const run = spawnSync(process.execPath, [auditor, ...args], options);
      assert.equal(run.status, 1, run.stderr);
      const audit = JSON.parse(run.stdout);
      assert.deepEqual(audit.violations.map(item => item.file).sort(), Object.keys(bad).sort(), run.stdout);
      assert.equal(audit.executableViolations, Object.keys(bad).length);
      assert.ok(audit.classified.some(item => item.file.endsWith('/Reports.ts') &&
        item.reason.startsWith('Explicit finite parameter')));
      return audit;
    }
    inspect(git('rev-parse', 'HEAD'));
    const original = inspect('--tree', cwd);
    for (const alias of ['skills/first', 'support/docs/before', 'zz-last'])
      fs.symlinkSync(path.join(cwd, 'z-owned'), path.join(cwd, alias), 'dir');
    fs.symlinkSync(cwd, path.join(cwd, 'z-owned', 'cycle'), 'dir');
    fs.symlinkSync(path.join(cwd, 'z-owned/request.js'), path.join(cwd, 'support/docs/alias.js'));
    assert.deepEqual(inspect('--tree', cwd), original);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('closure pins promotion scripts and only the historical HTTP input excerpts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-evidence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixture = 'test/fixtures/sails-retirement/http-acceptance.current.json';
  const runners = ['p8-v', 'p9-b'].map(stage =>
    'support/specs/waterline-retirement/evidence/' + stage + '/runners/run-promotion.sh');
  const original = file => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
  function put(file, text) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  function inspect(expected) {
    const result = spawnSync(process.execPath, [auditor, '--tree', dir], { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, expected.length ? 1 : 0, result.stderr);
    const audit = JSON.parse(result.stdout);
    assert.deepEqual(audit.violations.map(item => item.file).sort(), [...expected].sort());
    return audit;
  }
  for (const file of [fixture, ...runners]) put(file, original(file));
  const clean = inspect([]);
  assert.equal(clean.classified.find(item => item.file === fixture).excerpts, 113);
  for (const file of [fixture, ...runners]) assert.ok(clean.classified.some(item => item.file === file));
  for (const file of runners) {
    put(file, original(file).replace(/^unset .*$/m, 'echo changed'));
    inspect([file]);
    put(file, original(file) + '\necho changed\n');
    inspect([file]);
    put(file, original(file));
  }
  const data = JSON.parse(original(fixture));
  const row = data.rows.find(item => item.baseline.inputs?.some(input => /\bsails\./.test(input.context)));
  const input = row.baseline.inputs.find(item => /\bsails\./.test(item.context));
  const frozen = input.context;
  const save = () => put(fixture, JSON.stringify(data, null, 2) + '\n');
  input.context += ' ';
  save();
  inspect([fixture]);
  input.context = frozen;
  input.line++;
  save();
  inspect([fixture]);
  input.line--;
  const id = row.id;
  row.id = 'HTTP-renamed';
  save();
  inspect([fixture]);
  row.id = id;
  row.current.context = frozen;
  save();
  inspect([fixture]);
  delete row.current.context;
  row.current['<!-- ' + frozen + ' -->'] = true;
  save();
  inspect([fixture]);
  delete row.current['<!-- ' + frozen + ' -->'];
  row.current.note = 'ordinary candidate metadata';
  save();
  inspect([]);
  put(fixture, '{"rows":[],' + original(fixture).slice(1));
  inspect([fixture]);
  put(fixture, original(fixture));
  put('copy.json', original(fixture));
  inspect(['copy.json']);
});

test('retirement audit limits the Sass alias to the two owned pins and authentic lock records', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-alias-'));
  try {
    const write = (file, value) => {
      const target = path.join(directory, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(value));
    };
    const audit = expected => {
      const result = spawnSync(process.execPath, [auditor, '--tree', directory], { encoding: 'utf8' });
      assert.equal(result.status, expected.length ? 1 : 0, result.stdout + result.stderr);
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.violations.map(item => item.file).sort(), expected.sort());
      assert.equal(report.forbiddenDependencyEntries, 0);
    };
    const pin = 'npm:sass@2.2.0';
    const portal = { name: 'redbox-portal', devDependencies: { 'redbox-sass': pin } };
    const core = { name: '@researchdatabox/redbox-core', dependencies: { 'redbox-sass': pin } };
    const compiler = require('../../package-lock.json').packages['node_modules/redbox-sass'];
    const lock = (owner, changes = {}) => ({
      packages: { '': owner, 'node_modules/redbox-sass': { ...compiler, ...changes } },
    });
    const corePath = 'packages/redbox-core/';
    write('package.json', portal);
    write(corePath + 'package.json', core);
    write('package-lock.json', lock(portal));
    write(corePath + 'package-lock.json', lock(core));
    audit([]);

    write('package.json', { ...portal, devDependencies: { 'redbox-sass': 'npm:sass@^2.2.0', other: pin } });
    write(corePath + 'package.json', { ...core, dependencies: { 'redbox-sass': 'npm:other@2.2.0' } });
    write('other/package.json', core);
    write('package-lock.json', lock(portal, { integrity: 'sha512-invalid' }));
    write(corePath + 'package-lock.json', lock(core, { version: '2.2.1' }));
    audit(['package.json', 'package.json', corePath + 'package.json', 'other/package.json',
      'package-lock.json', corePath + 'package-lock.json']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
