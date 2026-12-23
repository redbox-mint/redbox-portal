import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { audit } from '../../src/commands/migrate-audit';

describe('migrate-audit', function () {
  this.timeout(20000);
  let root: string;
  function write(file: string, source: string) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const sentinel = "require('fs').writeFileSync('PrivateMarker', 'executed'); throw Error('PrivateException');";
    fs.writeFileSync(dest, /\.[jt]s$/.test(file) ? sentinel + '\n' + source : source);
  }
  function cli(...args: string[]) {
    return rawCli('migrate-audit', '--redact', ...args);
  }
  function rawCli(...args: string[]) {
    return spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'),
      path.resolve(__dirname, '../../src/cli.ts'), ...args], {
      cwd: root, encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true',
        TS_NODE_PROJECT: path.resolve(__dirname, '../../tsconfig.json') }
    });
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'PrivateHook-'));
    write('package.json', '{"name":"PrivatePackage","dependencies":{"PrivateDep":"1.0.0"}}');
    write('index.js', 'sails.config.PrivateName = _.cloneDeep({});');
    write('config/form.js', `const a = require('../form-config/PrivateForm');
      module.exports.form = {forms: {PrivateA: a, PrivateB: _.cloneDeep(require('../form-config/b'))}};`);
    write('form-config/PrivateForm.js', "module.exports = require('./shared');");
    write('form-config/b.ts', "const b: unknown = require('./shared');");
    write('form-config/shared.js', `require('./PrivateForm');
      // action: 'setVisibility'
      module.exports = {name:'PrivateField', recordType:'PrivateRecord', vocabId:'PrivateVocab',
        class:'PrivateClass', compClass:'PrivateComponent', definition: {
        disabledExpression:'PrivateCode', visibilityCriteria:undefined,
        publish:{onValueLoaded:{fields:[{PrivateTarget:'PrivateSource'}]}},
        subscribe:{PrivateSource:{PrivateEvent:[
          {action:'PrivateService.PrivateAction'}, {action:'setVisibility'},
          {action:'utilityService.runTemplate'}, {action:'setRequiredAndClearValueOnFalse'}
        ]}}}};`);
    write('views/PrivateView.ejs', '<% PrivateTemplate %> ${PrivateCode}');
    write('assets/demo.scss', '');
    write('api/controllers/PrivateController.js', '');
    write('api/services/PrivateService.ts', '');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('deduplicates bytes across roots and expands each dependency once per registration despite cycles', () => {
    const copy = root + '-copy';
    fs.cpSync(root, copy, { recursive: true });
    try {
      const r = audit([root, copy, root]);
      assert.deepEqual(r, audit([copy, root]));
      assert.equal(r.inventory.hooks, 2);
      assert.equal(r.inventory.registeredFormModules, 4);
      assert.equal(r.inventory.sharedFragments, 2);
      assert.equal(r.inventory.uniqueFiles, 3);
      assert.equal(r.inventory.duplicateFiles, 3);
      for (const key of ['action.setVisibility', 'disabledExpression', 'visibilityCriteria', 'publish.fields',
        'setRequired*', 'runTemplate', 'unmapped.PrivateClass', 'service.PrivateService']) {
        assert.equal(r.unique[key], 1, key);
        assert.equal(r.expanded[key], 4, key);
      }
      for (const key of ['controllers', 'services', 'views', 'scss', 'templates.<%', 'templates.${',
        'legacyConfig', 'dependencies', 'indexAssignments']) assert.equal(r.inventory[key], 2, key);
    } finally { fs.rmSync(copy, { recursive: true, force: true }); }
  });

  it('separates inline registrations, missing class mappings and unused fragments', () => {
    write('form-config/inline.js', `module.exports.form = { forms: { PrivateKey: { fields: [
      {class:'HiddenValue'}, {class:'HiddenValue', compClass:'HiddenValueComponent'},
      {class:'RelatedObjectDataField', compClass:'RelatedObjectDataComponent'},
      {publish:{fields:[]}, subscribe:{src:{onValueLoaded:[{action:'setProp'}, {action:'updateVisibility'}]}}}
    ] } } };`);
    write('form-config/unused.js', "module.exports = {disabledExpression:'Private'}");
    write('package.json', '{PrivateInvalid');
    const r = audit([root, path.join(root, 'PrivateMissing')], true);
    assert.equal(r.inventory.registeredFormModules, 3);
    assert.equal(r.inventory.unreferenced, 1);
    assert.equal(r.unique.disabledExpression, 2);
    assert.equal(r.expanded.disabledExpression, 2);
    assert.equal(r.unique['unmapped.HiddenValue'], undefined);
    assert.equal(r.unique['unmapped.RelatedObjectDataField'], undefined);
    assert.equal(r.unique['publish.fields'], 2);
    assert.equal(r.unique['action.setProp'], 1);
    assert.equal(r.unique['action.updateVisibility'], 1);
    assert.equal(r.errors.packageParse, 1);
    assert.equal(r.errors.load, 1);
    assert.doesNotMatch(JSON.stringify(r), /Private/);
  });

  function snapshot() {
    return fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).sort().map(file => {
      const absolute = path.join(root, file);
      return [file, fs.statSync(absolute).isFile() ? fs.readFileSync(absolute) : null];
    });
  }

  it('registers the source of a forwarded form property once', () => {
    write('config/form.js', "module.exports.form = require('../form-config/all').form;");
    write('form-config/all.js', "module.exports.form = {forms: {a: {action:'setVisibility'}}};");
    const r = audit([root]);
    assert.equal(r.inventory.registeredFormModules, 1);
    assert.equal(r.expanded['action.setVisibility'], 1);
  });

  it('registers the source of a forwarded aliased form property once', () => {
    write('config/form.js', "const all = require('../form-config/all'); module.exports.form = all.form;");
    write('form-config/all.js', "module.exports.form = {forms: {a: {action:'setVisibility'}}};");
    const r = audit([root]);
    assert.equal(r.inventory.registeredFormModules, 1);
    assert.equal(r.expanded['action.setVisibility'], 1);
  });

  it('keeps both inline and mutation uses of the same import', () => {
    write('config/form.js', '');
    write('index.js', `const tab = require('./form-config/tab');
      cfg.forms.a = {fields: [tab]};
      cfg.forms.b = require('./form-config/b');
      cfg.forms.b.fields.push(tab);`);
    write('form-config/tab.js', "module.exports = {action:'setProp'};");
    assert.equal(audit([root]).expanded['action.setProp'], 2);
  });

  it('resolves shorthand references but ignores property names in mutations', () => {
    write('form-config/b.ts', 'module.exports = {fields: []};');
    write('form-config/tab.js', "module.exports = {action:'setProp'};");
    write('index.js', `const fields = require('./form-config/tab');
      cfg.forms.PrivateA.fields.push(fields);
      cfg.forms.PrivateB.fields.push({definition: {fields: []}});`);
    assert.equal(audit([root]).expanded['action.setProp'], 1);
    write('index.js', `const fields = require('./form-config/tab');
      cfg.forms.PrivateA.fields.push(fields);
      cfg.forms.PrivateB.fields.push({definition: {fields}});`);
    assert.equal(audit([root]).expanded['action.setProp'], 2);
  });

  it('resolves directory imports with a trailing slash', () => {
    write('config/form.js', "module.exports.forms = {a: require('../form-config/tab/')};");
    write('form-config/tab/index.js', "module.exports = {action:'setProp'};");
    const r = audit([root]);
    assert.equal(r.errors.unresolved, undefined);
    assert.equal(r.expanded['action.setProp'], 1);
  });

  it('keeps imported registrations separate from inline dependencies', () => {
    write('config/form.js', "module.exports = {forms: {a: {fields: []}, b: require('../form-config/b')}};");
    write('form-config/b.ts', "module.exports = {disabledExpression: 'once'};");
    const r = audit([root]);
    assert.equal(r.inventory.registeredFormModules, 2);
    assert.equal(r.expanded.disabledExpression, 1);
  });

  it('deduplicates nested assignments and array mutations and reports computed targets', () => {
    write('index.js', `const tab = require('./form-config/tab');
      const footer = require('./form-config/footer');
      cfg.forms.PrivateA.fields[0] = tab[0];
      cfg.forms['PrivateA'].fields.push(tab[1]);
      cfg.forms.PrivateB.fields.unshift(tab[0]);
      cfg.forms[key].fields[i].definition.fields[0] = footer[0];
      cfg.forms[key].fields.push(footer[1]);`);
    write('form-config/tab.js', "module.exports = [{action:'setProp'}];");
    write('form-config/footer.js', "module.exports = [{action:'updateVisibility'}];");
    const r = audit([root], true);
    assert.equal(r.inventory.unreferenced, undefined);
    assert.equal(r.expanded['action.setProp'], 2);
    assert.equal(r.expanded['action.updateVisibility'], 1);
    assert.equal(r.errors.dynamicMutationTarget, 2);
    assert.doesNotMatch(JSON.stringify(r), /Private/);
  });

  for (const flag of ['', '--dry-run', '--redact']) {
    it(`handles a closed stdout pipe in ${flag || 'default'} mode`, () => {
      const result = spawnSync('bash', ['-o', 'pipefail', '-c', '"$@" | true', 'audit',
        process.execPath, '-r', require.resolve('ts-node/register'), path.resolve(__dirname, '../../src/cli.ts'),
        'migrate-audit', ...(flag ? [flag] : []), './PrivateMissing'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true',
          TS_NODE_PROJECT: path.resolve(__dirname, '../../tsconfig.json') }
      });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
    });
  }

  it('counts local fragments inserted through iterator aliases once per hook', () => {
    write('index.js', `function initialize() {
      const tab = _.cloneDeep(require('./form-config/tab'));
      Object.values(cfg.forms).forEach(form => {
        form.fields.splice(0, 0, tab);
        form.definition.fields.push(tab);
        form.fields[1] = tab;
      });
    }`);
    write('form-config/tab.js', "module.exports = {action:'setProp'};");
    const r = audit([root]);
    assert.equal(r.errors.dynamicMutationTarget, 3);
    assert.equal(r.inventory.unreferenced, undefined);
    assert.equal(r.expanded['action.setProp'], 1);
  });

  it('keeps inline and repeated imported keys as mutation targets', () => {
    write('config/form.js', `const b = require('../form-config/b');
      module.exports = {forms: {a: {fields: []}, b, alias: b}};`);
    write('form-config/b.ts', "module.exports = require('./tab');");
    write('form-config/tab.js', "module.exports = {action:'setProp'};");
    write('index.js', `cfg.forms.a.fields.push(require('./form-config/tab'));
      cfg.forms.b.fields.push({action:'updateVisibility'});
      cfg.forms.alias.fields.push({action:'updateVisibility'});`);
    const r = audit([root]);
    assert.equal(r.expanded['action.setProp'], 2);
    assert.equal(r.expanded['action.updateVisibility'], 2);
  });

  it('counts only mutation literals on known targets from index code', () => {
    write('index.js', `cfg.forms.PrivateA.fields.push({action:'setVisibility'});
      cfg.forms.unknown.fields.push({action:'setVisibility'});
      const other = {action:'setVisibility'};`);
    const r = audit([root]);
    assert.equal(r.unique['action.setVisibility'], 2);
    assert.equal(r.expanded['action.setVisibility'], 3);
  });

  it('recognises inline forms in other legacy config exports', () => {
    write('config/client.js', "module.exports = {forms: {a: {fields: [{action:'setProp'}]}}};");
    const r = audit([root]);
    assert.equal(r.inventory.registeredFormModules, 3);
    assert.equal(r.expanded['action.setProp'], 1);
    write('config/client.js', "module.exports.forms = {a: {fields: [{action:'setProp'}]}};");
    assert.equal(audit([root]).expanded['action.setProp'], 1);
  });

  it('protects explicit file roots even when traversal fails', () => {
    const source = path.join(root, 'index.js');
    const original = fs.readFileSync(source);
    const result = cli('config', 'index.js', '--output-json', 'index.js');
    assert.equal(result.status, 1);
    assert.deepEqual(fs.readFileSync(source), original);
  });

  it('checks all report destinations before replacing any file', () => {
    const source = path.join(root, 'index.js');
    const original = fs.readFileSync(source);
    fs.linkSync(source, path.join(root, '.hardlink'));
    fs.symlinkSync(root, path.join(root, '.alias'), 'dir');
    fs.symlinkSync('missing', path.join(root, '.link'));
    for (const output of ['index.js', '.hardlink', '.link', 'report', '.alias/report']) {
      const result = cli('--output-json', 'report', '--output-md', output);
      assert.equal(result.status, 1, output);
      assert.equal(fs.existsSync(path.join(root, 'report')), false);
      assert.deepEqual(fs.readFileSync(source), original);
      assert.equal(fs.existsSync(path.join(root, 'missing')), false);
      assert.equal(fs.readlinkSync(path.join(root, '.link')), 'missing');
    }
  });

  it('limits redacted argument diagnostics to the audit command', () => {
    const form = rawCli('migrate-form-config', '--redact');
    assert.equal(form.status, 1);
    assert.match(form.stderr, /required option .*--input/);
    const audit = cli('--PrivateOption');
    assert.equal(audit.status, 1);
    assert.equal(audit.stderr.trim(), 'Invalid migration audit arguments.');
  });

  it('fails closed for swallowed flags and parent parser errors', () => {
    const before = snapshot();
    for (const args of [
      ['migrate-audit', '--root', '--redact', './PrivateMissing'],
      ['migrate-audit', '--output-json', '--redact'],
      ['migrate-audit', '--output-json', '--redact', '--output-json', 'PrivateReport.json'],
      ['migrate-audit', '--output-md', '--PrivatePath', '--redact'],
      ['migrate-form-config', '--PrivateOption', 'migrate-audit', '--redact'],
      ['--PrivateOption=/clients/Acme', 'PrivateValue', 'migrate-audit', '--redact'],
      ['--PrivateOption', 'migrate-audit', '--redact'],
      ['migrate-audit', '--redact', '--root=--PrivatePath']
    ]) {
      const result = rawCli(...args);
      assert.equal(result.status, 1, args.join(' '));
      assert.equal(result.stdout, '');
      assert.equal(result.stderr.trim(), 'Invalid migration audit arguments.');
    }
    assert.deepEqual(snapshot(), before);
  });

  it('prints either requested format without writing during dry-run', () => {
    const before = snapshot();
    const json = cli('--dry-run', '--output-json', 'PrivateReport.json');
    const md = cli('--dry-run', '--output-md', 'PrivateReport.md');
    assert.equal(json.status, 0, json.stderr);
    assert.equal(md.status, 0, md.stderr);
    assert.equal(JSON.parse(json.stdout).inventory.hooks, 1);
    assert.match(md.stdout, /^# ReDBox migration audit/);
    assert.deepEqual(snapshot(), before);
  });

  it('makes no filesystem writes during a default audit', () => {
    const native: typeof fs = require('node:fs');
    const writes: string[] = [];
    const restore: (() => void)[] = [];
    const before = snapshot();
    try {
      for (const name of ['writeFileSync', 'appendFileSync', 'writeSync', 'mkdirSync',
        'renameSync', 'unlinkSync', 'rmSync', 'truncateSync', 'createWriteStream', 'writeFile'] as const) {
        const original = native[name];
        restore.push(() => Object.assign(native, { [name]: original }));
        Object.assign(native, { [name]: () => { writes.push(name); throw Error(name); } });
      }
      audit([root]);
    } finally { restore.forEach(fn => fn()); }
    assert.deepEqual(writes, []);
    assert.deepEqual(snapshot(), before);
  });

  it('keeps stdout read-only and redacts both reports, diagnostics and failures', () => {
    write('form-config/PrivateBroken.ts', 'const PrivateParse = ;');
    write('config/PrivateBad.js', "require('./PrivateMissing'); require(PrivateDynamic);");
    const before = snapshot();
    const stdout = cli();
    assert.equal(stdout.status, 0, stdout.stderr);
    assert.equal(stdout.stderr, '');
    assert.deepEqual(snapshot(), before);
    const files = cli('--output-json', 'PrivateReport.json', '--output-md', 'PrivateReport.md');
    assert.equal(files.status, 0, files.stderr);
    assert.equal(files.stdout, '');
    const md = fs.readFileSync(path.join(root, 'PrivateReport.md'), 'utf8');
    const json = fs.readFileSync(path.join(root, 'PrivateReport.json'), 'utf8');
    assert.equal(md, stdout.stdout);
    assert.deepEqual(JSON.parse(json).errors, { dynamicRequire: 1, parse: 1, unresolved: 1 });
    for (const kind of ['class', 'action', 'event', 'service']) assert.ok(md.includes('custom_' + kind + '_#1'));
    assert.match(md, /action.setVisibility/);
    for (const failure of [cli('--output-md', 'PrivateMissing/report'), cli('--PrivateOption')]) {
      assert.notEqual(failure.status, 0);
      assert.doesNotMatch(md + json + files.stderr + failure.stdout + failure.stderr, /Private|ENOENT|Error:|\.js\b|\.ts\b/);
    }
  });
});
