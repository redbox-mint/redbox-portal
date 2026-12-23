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
    fs.writeFileSync(dest, source);
  }
  function cli(...args: string[]) {
    return spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'),
      path.resolve(__dirname, '../../src/cli.ts'), 'migrate-audit', '--redact', ...args], {
      cwd: root, encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true',
        TS_NODE_PROJECT: path.resolve(__dirname, '../../tsconfig.json') }
    });
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'PrivateHook-'));
    write('package.json', '{"name":"PrivatePackage","dependencies":{"PrivateDep":"1.0.0"}}');
    write('index.js', `require('fs').writeFileSync('PrivateMarker','');
      sails.config.PrivateName = _.cloneDeep({}); throw Error('PrivateException');`);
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
    assert.equal(r.unique['unmapped.HiddenValue'], 1);
    assert.equal(r.unique['unmapped.RelatedObjectDataField'], undefined);
    assert.equal(r.unique['publish.fields'], 2);
    assert.equal(r.unique['action.setProp'], 1);
    assert.equal(r.unique['action.updateVisibility'], 1);
    assert.equal(r.errors.packageParse, 1);
    assert.equal(r.errors.load, 1);
    assert.doesNotMatch(JSON.stringify(r), /Private/);
  });

  it('keeps stdout read-only and redacts both reports, diagnostics and failures', () => {
    write('form-config/PrivateBroken.ts', 'const PrivateParse = ;');
    write('config/PrivateBad.js', "require('./PrivateMissing'); require(PrivateDynamic);");
    const before = fs.readdirSync(root, { recursive: true });
    const stdout = cli();
    assert.equal(stdout.status, 0, stdout.stderr);
    assert.equal(stdout.stderr, '');
    assert.deepEqual(fs.readdirSync(root, { recursive: true }), before);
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
