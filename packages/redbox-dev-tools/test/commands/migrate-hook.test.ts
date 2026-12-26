import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { planMigration } from '../../src/hook-migration/plan';
import { discover } from '../../src/hook-migration/discovery';
import { comparison } from '../../src/hook-migration/static-config';
import { generateHookArchetype } from '../../src/templates/hook-archetype';
import { inventory, publish } from '../../src/hook-migration/files';

describe('migrate-hook plan', function () {
  this.timeout(30000);
  let root: string;
  const file = (name: string) => path.join(root, name);
  function write(name: string, source: string) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), source);
  }
  function cli(...args: string[]) {
    return spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'), path.resolve(__dirname, '../../src/cli.ts'), ...args],
      { cwd: root, encoding: 'utf8', timeout: 20000, env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true',
        TS_NODE_PROJECT: path.resolve(__dirname, '../../tsconfig.json') } });
  }
  const options = () => ({ from: file('old'), to: file('new'), out: file('review'), v4Base: file('base'), envNames: file('names') });
  const args = ['migrate-hook', 'plan', '--from', 'old', '--to', 'new', '--out', 'review', '--json'];
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-plan-'));
    write('old/package.json', '{"name":"@org/client","sails":{"isHook":true,"hookName":"client"},"dependencies":{"request":"^1.0.0"}}');
    write('old/index.js', "require('fs').writeFileSync('executed',''); throw Error('private');\n" +
      'module.exports = { initialize() { sails.config.form.forms[id].fields.push(extra); } };');
    write('old/Dockerfile', 'FROM example/redbox-portal:4.6.1');
    write('old/config/rdmp-recordtype.js', "exports.recordtype = { rdmp: { recordValidation: {mode:'enforce'}, hooks:[{triggerConfiguration:{function:'VocabService.removed'}}] } };");
    write('old/config/rdmp-workflow.js', "exports.workflow = { rdmp: [{name:'draft',form:'draft',transitionRoles:['researcher']},{name:'review',form:'review'}] };");
    write('old/config/form.js', "const draft = require('../legacy-form-config/draft'); exports.form = { forms: {draft, review:require('../legacy-form-config/review')} };");
    for (const id of ['draft', 'review']) write('old/legacy-form-config/' + id + '.js', "module.exports = { fields:[require('./shared')] };");
    write('old/legacy-form-config/shared.js', "module.exports = {class:'TextField',definition:{name:'title',validators:{required:true}}};");
    write('old/config/settings.js', "exports.appmode = {_delete:['obsolete'],_dontMerge:['rules'],refreshConfiguredDefinitions:true,nested:{rules:['new']}}; exports.customer={enabled:true,APIToken:'privateToken'};");
    write('old/test/test.js', "require('missing');");
    write('old/assets/logo.png', 'asset');
    write('old/.env', 'privateToken');
    write('old/node_modules/lib/index.js', 'throw Error()');
    write('names', 'sails_appmode__refreshConfiguredDefinitions');
    write('base/package.json', '{"version":"4.6.1"}');
    write('base/config/defaults.js', "exports.appmode = {obsolete:true,nested:{rules:['old','extra']}}; exports.form = {forms:{draft:{fields:[{},{}]}}};");
    generateHookArchetype({ cwd: file('new'), packageName: '@org/client', hookName: 'client', coreVersion: '5.1.2', recordStarter: true });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('binds live inventory without copying it or replacing a locally edited script', () => {
    const input = { version: 1, server: '9.0.4', sourceVersion: '4.6.1', capturedAt: '2025-01-01T00:00:00.000Z',
      brands: ['privateBrand'], collections: [], rules: [], records: [], jobs: [], missing: ['storage.record'],
      attachments: { store: 'fs', count: 0, bytes: 0 } };
    write('review/live.json', JSON.stringify(input));
    const opts = { ...options(), liveInventory: file('review/live.json') };
    const result = planMigration(opts);
    assert(result.plan.live?.issues.includes('MISSING_STORE'));
    assert(result.plan.live?.issues.includes('STALE_INVENTORY'));
    assert(!JSON.stringify(result.reports).includes('privateBrand'));
    publish(file('review'), result.reports);
    write('review/live.json', JSON.stringify({ ...input, jobs: ['job'] }));
    const recaptured = planMigration(opts).plan;
    assert.notEqual(recaptured.fingerprint, result.plan.fingerprint);
    assert(recaptured.live?.portal.blockers.includes('PENDING_JOB_REVIEW'));
    assert(recaptured.live?.portal.blockers.includes('RESTORED_ACCESS_CHECK_REQUIRED'));
    write('review/live.json', JSON.stringify({ ...input, server: '4.2.24' }));
    assert(planMigration(opts).plan.live?.portal.blockers.includes('MONGODB_BELOW_4_4'));
    write('review/live-inventory.js', '// retained');
    assert.throws(() => publish(file('review'), result.reports), /Edited inventory/);
    assert.equal(fs.readFileSync(file('review/live-inventory.js'), 'utf8'), '// retained');
  });

  it('limits stock v4.6.1 secret findings to populated credential settings', function () {
    const archive = spawnSync('git', ['archive', 'v4.6.1', 'config'], { cwd: path.resolve(__dirname, '../../../..'), maxBuffer: 8*1024*1024 });
    if (archive.status !== 0) return this.skip(); // Shallow checkout without release tags.
    fs.mkdirSync(file('stock'));
    assert.equal(spawnSync('tar', ['-x', '-C', file('stock')], { input: archive.stdout }).status, 0);
    const findings = new Set<string>();
    const stock = discover(file('stock'), inventory(file('stock')), (name, code, line) => {
      if (name === 'config/vocab.js') assert(!code.startsWith('DYNAMIC_'), code);
      if (code === 'SECRET_REVIEW') findings.add(name.slice(7) + ':' + (line ?? 1));
    }, true);
    const countries = (stock.config.vocab as any).external.geonamesCountries.url;
    assert.equal(countries, 'https://geonames.redboxresearchdata.com.au/select?q=basic_name%3A${query}*&timeAllowed=1000&rows=7&fq=feature_class%3AA+AND+feature_code%3ACOUNTRY');
    // Real literal credentials remain review items, even in the stock distribution.
    assert.deepEqual([...findings].sort(), [
      'auth.js:1','auth.js:213','datacite.js:1','datacite.js:3','emailnotification.js:1','emailnotification.js:15','env/acceptance.js:40','env/acceptance.js:50',
      'env/development.js:49','env/development.js:65','env/development.js:68','env/docker.js:41','env/docker.js:44',
      'env/docker.js:66','env/integrationtest.js:43','env/integrationtest.js:46','env/integrationtest.js:67',
      'env/integrationtest.js:97','env/test.js:42','env/test.js:53','redboxSession.js:25','redboxToCKAN.js:1','redboxToCKAN.js:5'
    ]);
  });

  it('walks explicitly selected config directories and handles independent first directives', () => {
    write('old/index.js', "ConfigService.mergeHookConfig('client', sails.config, ['extras', 'overrides']);");
    write('old/extras/nested/first.js', "exports.appmode={obsolete:true}; exports.workflow={nested:{rules:['one','two']}};");
    write('old/overrides/last.js', "exports.appmode={_delete:['obsolete']}; exports.workflow={_dontMerge:['rules'],nested:{rules:['only']}};");
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    assert.deepEqual(plan.mergeOrder, ['extras/nested/first.js', 'overrides/last.js']);
    assert.deepEqual(plan.knownConfig, comparison({ workflow: { nested: { rules: ['only'] } } }));
  });

  // Static subset captured with the v4.6.1 ConfigService merge and directory walk.
  it('plans without executing hooks and matches the captured static configuration', () => {
    write('new/src/api/services/ExampleService.ts', 'throw Error("privateToken")');
    const before = ['old', 'new'].map(dir => inventory(file(dir)));
    const result = cli(...args, '--v4-base', 'base', '--env-names', 'names');
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    assert.deepEqual(plan.knownConfig, { ...comparison(JSON.parse(fs.readFileSync(path.join(__dirname, '../resources/hook-migration/captured-v4.json'), 'utf8'))) });
    assert.equal(fs.existsSync(file('executed')), false);
    assert.deepEqual(['old', 'new'].map(dir => inventory(file(dir))), before);
    assert.deepEqual(plan.inputs, before[0]);
    for (const input of plan.inputs) assert(input.excluded || plan.contributions.some((c: any) => c.file === input.file));
    for (const code of ['FORM_TARGET_UNKNOWN', 'NON_CORE_KEY', 'MISSING_TRIGGER', 'MODIFIED_STARTER', 'OVERRIDE_FLIPPED', 'SECRET_REVIEW', 'VERSION_REQUIRED']) {
      assert(plan.findings.some((f: any) => f.code === code), code);
    }
    assert.deepEqual(plan.fields.map((f: any) => [f.form, f.path, f.shape]), [['draft','title','string'],['review','title','string']]);
    assert.equal(plan.registrations.length, 2);
    for (const registration of plan.registrations) {
      assert(registration.dependencies.includes('legacy-form-config/shared.js'));
      assert.equal(registration.steps.length, 1);
    }
    for (const name of fs.readdirSync(file('review'))) {
      const report = file('review/' + name);
      assert.equal(fs.statSync(report).mode & 0o777, 0o600);
      assert(!fs.readFileSync(report, 'utf8').includes('privateToken'));
    }
  });

  it('supports dry runs and flags unresolved inherited forms and mismatched base versions', () => {
    write('old/config/inherited.js', 'exports.dashboardtype = sails.config.dashboardtype.inherited;');
    write('old/config/extra.js', "exports.workflow={other:[{form:'external'}]}");
    write('base/package.json', '{"version":"4.5.0"}');
    const result = cli(...args, '--dry-run', '--v4-base', 'base');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /MISSING_V4_FORM/);
    assert.match(result.stdout, /MISSING_V4_DEPENDENCY/);
    assert.match(result.stdout, /BASE_VERSION_MISMATCH/);
    assert(!fs.existsSync(file('review')));
  });

  it('preserves Git pointers and rejects populated init destinations', () => {
    write('worktree/.git', 'gitdir: ../metadata');
    const init = ['init', 'sails-hook-sample', '--directory', 'worktree', '--core-version', '5.1.2', '--hook-name', 'custom'];
    assert.equal(cli(...init).status, 0);
    assert.equal(fs.readFileSync(file('worktree/.git'), 'utf8'), 'gitdir: ../metadata');
    assert.equal(JSON.parse(fs.readFileSync(file('worktree/package.json'), 'utf8')).sails.hookName, 'custom');
    assert.equal(cli(...init).status, 1);
    assert.equal(cli(...init, '--force').status, 1);
  });

  it('rejects unsafe roots, symlink reports, environment values and unknown decisions', () => {
    assert.throws(() => planMigration({ ...options(), out: file('old/review') }), /overlap/);
    fs.symlinkSync(file('new'), file('alias'));
    assert.throws(() => planMigration({ ...options(), out: file('alias/sub') }), /Symlink/);
    write('review/decisions.json', '{"version":1,"decisions":[]}');
    fs.symlinkSync(file('old/index.js'), file('review/plan.md'));
    assert.throws(() => publish(file('review'), planMigration(options()).reports), /Symlink/);
    write('names', 'sails_password=privateToken');
    assert.throws(() => planMigration(options()), /names only/);
    write('names', '');
    write('review/decisions.json', JSON.stringify({ version: 1, decisions: [{ id: 'unknown', evidence: 'a'.repeat(64), choice: { action: 'exclude', reason: 'obsolete' } }] }));
    assert.throws(() => planMigration(options()), /Unknown/);
  });

  it('checks the rendered starter even if a fingerprint was edited and protects unknown targets', () => {
    const service = 'src/api/services/ExampleService.ts';
    write('new/' + service, '/* hand edited */');
    const starter = JSON.parse(fs.readFileSync(file('new/.redbox-starter.json'), 'utf8'));
    starter.files[service] = inventory(file('new')).find(i => i.file === service)!.hash;
    write('new/.redbox-starter.json', JSON.stringify(starter));
    write('new/src/config/workflow.ts', '/* owned */');
    write('base/config/env/production.js', 'exports.appmode = {refreshConfiguredDefinitions:false};');
    const { plan } = planMigration(options());
    for (const name of [service, 'src/config/workflow.ts']) {
      assert.equal(plan.operations.find(o => o.file === name)?.action, 'conflict');
    }
    assert(plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED' && f.file === 'base/config/env/production.js'));
  });

  it('preserves reviewed choices and invalidates stale evidence', () => {
    const first = planMigration(options());
    const { id, evidence } = first.plan.contributions[0];
    const decisions = JSON.stringify({ version: 1, decisions: [{ id, evidence, choice: { action: 'exclude', reason: 'obsolete' } }] });
    write('review/decisions.json', decisions);
    const second = planMigration(options());
    assert.equal(second.plan.decisions[0].stale, false);
    publish(file('review'), second.reports);
    assert.equal(fs.readFileSync(file('review/decisions.json'), 'utf8'), decisions);
    write('old/assets/logo.png', 'changed');
    assert.equal(planMigration(options()).plan.decisions[0].stale, true);
  });
  it('rejects review output under a source whose POSIX basename ends with a backslash', function () {
    if (path.sep !== '/') this.skip();
    const from = file('old\\');
    fs.renameSync(file('old'), from);
    const out = path.join(from, 'review');
    assert.throws(() => planMigration({ ...options(), from, out }), /overlap/);
    assert(!fs.existsSync(out));
  });

  it('uses a portal release tag or explicit snapshot version independently of the npm version', () => {
    write('base/package.json', '{"version":"2.1.0"}');
    write('base/config/inherited.js', 'exports.dashboardtype={existing:true};');
    const snapshot = planMigration({ ...options(), v4BaseVersion: '4.6.1' }).plan;
    assert(snapshot.knownConfig['dashboardtype.existing']);
    for (const cmd of [['init'], ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'snapshot'], ['tag', 'v4.6.1']]) {
      const git = spawnSync('git', ['-C', file('base'), ...cmd], { encoding: 'utf8' });
      assert.equal(git.status, 0, git.stderr);
    }
    const { plan } = planMigration(options());
    assert.equal(plan.baseVersion, '4.6.1');
    assert(plan.knownConfig['dashboardtype.existing']);
    assert.throws(() => planMigration({ ...options(), v4BaseVersion: '4.5.1' }), /disagrees/);
  });

  it('compares private starters by fingerprint without disclosing credentials', () => {
    assert(!planMigration(options()).plan.findings.some(f => f.code === 'MODIFIED_STARTER'));
    write('new/.npmrc', '//registry.example/:_authToken=doNotPrint');
    const result = planMigration(options());
    assert(result.plan.findings.some(f => f.file === '.npmrc' && f.code === 'MODIFIED_STARTER'));
    assert(!JSON.stringify(result).includes('doNotPrint'));
  });

  for (const location of ['lib/start.js', 'config/form.js', 'legacy-form-config/draft.js']) {
    it('blocks unresolved field mutations in ' + location, () => {
      write('old/package.json', '{"main":"lib/start.js","name":"@org/client","sails":{"isHook":true}}');
      write('old/lib/start.js', "const draft = require('../legacy-form-config/draft');");
      write('old/legacy-form-config/draft.js', 'const draft={fields:[]}; module.exports=draft;');
      fs.appendFileSync(file('old/' + location), 'const list=draft.fields; list.splice(offset,0,extra);');
      const { plan } = planMigration(options());
      assert(plan.findings.some(f => f.code === 'FORM_TARGET_UNKNOWN' && f.file === location));
      const form = plan.contributions.find(c => c.subject === 'form')!;
      assert(form.reasons.includes('FORM_TARGET_UNKNOWN'));
      assert.equal(form.action, 'review');
    });
  }

  it('resolves element access and retains literal dots inside inherited keys', () => {
    write('old/index.js', "const forms=sails.config.form.forms; const id='draft.v4'; forms[id]; forms['missing-v4-form'];");
    write('base/config/existing.js', "exports.form={forms:{'draft.v4':{fields:[]}}};");
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_V4_DEPENDENCY').map(f => f.subject), ['form.forms.missing-v4-form']);
  });

  it('merges JSON in v4 order and checks its references, keys and nested array deletion', () => {
    write('old/index.js', 'module.exports = {};');
    write('old/config/first.json', '{"appmode":{"rules":[{"active":true,"remain":1}]},"customKey":true,"workflow":{"rdmp":[{"form":"absent"}]}}');
    write('old/config/last.js', "exports.appmode={_delete:['rules[0].active']};");
    write('old/config/rdmp-workflow.js', 'exports.workflow={};');
    const { plan } = planMigration(options());
    assert(plan.mergeOrder.includes('config/first.json'));
    assert(plan.findings.some(f => f.code === 'NON_CORE_KEY' && f.subject === 'customKey'));
    assert(plan.findings.some(f => f.code === 'MISSING_V4_FORM' && f.subject === 'absent'));
    assert(!plan.knownConfig['appmode.rules.0.active']);
    assert(plan.knownConfig['appmode.rules.0.remain']);
  });

  it('follows literal directory aliases, refusing to assume default directories for unresolved calls', () => {
    write('old/index.js', "const name='extras'; const dirs=[name]; ConfigService.mergeHookConfig('client',sails.config,dirs);");
    write('old/extras/custom.json', '{"appmode":{"feature":true}}');
    assert.deepEqual(planMigration(options()).plan.mergeOrder, ['extras/custom.json']);
    write('old/index.js', "ConfigService.mergeHookConfig('client',sails.config,findDirs());");
    const { plan } = planMigration(options());
    assert.deepEqual(plan.mergeOrder, []);
    assert(plan.findings.some(f => f.code === 'MERGE_ORDER_UNKNOWN'));
  });

  it('resolves shorthand registration aliases and ignores test-only registration roots', () => {
    write('old/config/form.js', "const forms={draft:require('../legacy-form-config/draft')}; exports.form={forms};");
    write('old/test/test.js', "exports.form={forms:{fake:require('../legacy-form-config/review')}};");
    const { plan } = planMigration(options());
    assert.deepEqual(plan.registrations.map(r => [r.id, r.files]), [['draft', ['legacy-form-config/draft.js']]]);
  });

  it('matches lowercased Sails service identities while checking exported methods', () => {
    write('old/config/rdmp-recordtype.js', "exports.recordtype={rdmp:{hooks:[{function:'sails.services.rdmpservice.assignPermissions'},{function:'sails.services.rdmpservice.absent'}]}};");
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_TRIGGER').map(f => f.subject), ['rdmpservice.absent']);
  });

  it('attaches flipped base overrides to the affected proposal and detects shorthand credentials', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/settings.js', 'exports.appmode={feature:true};');
    write('base/config/env/production.js', 'exports.appmode={feature:false};');
    write('old/config/rdmp-recordtype.js', 'exports.recordtype={rdmp:{}};');
    write('old/config/mail.js', "const password='privateValue'; exports.mail={password};");
    const { plan } = planMigration(options());
    const item = plan.contributions.find(c => c.subject === 'appmode')!;
    assert.equal(item.action, 'review');
    assert(item.reasons.includes('OVERRIDE_FLIPPED'));
    assert(plan.findings.some(f => f.code === 'SECRET_REVIEW' && f.file === 'config/mail.js'));
    assert(!JSON.stringify(plan).includes('privateValue'));
  });

  it('accepts one consistent winner only for actual competing sources', () => {
    const select = () => planMigration(options()).plan.contributions.filter(c => c.subject === 'workflow')
      .map(({ id, evidence, file }) => ({ id, evidence, choice: { action: 'select', source: file } }));
    const save = (decisions: unknown) => write('review/decisions.json', JSON.stringify({ version: 1, decisions }));
    save(select());
    assert.throws(() => planMigration(options()), /collision/);
    save([]);
    write('old/config/other.js', 'exports.workflow={rdmp:[]};');
    const choices = select();
    save(choices);
    assert.throws(() => planMigration(options()), /Contradictory/);
    choices[1].choice.source = choices[0].choice.source;
    save(choices);
    assert.equal(planMigration(options()).plan.decisions.length, 2);
  });

  it('tracks bracket writes, assigned hooks and unresolved conditional writes through aliases', () => {
    write('old/index.js', 'module.exports = {};');
    write('old/legacy-form-config/draft.js', `
      const replacement={class:'TextField', definition:{name:'replacement'}};
      module.exports={fields:[{name:'old'}]};
      module.exports.fields[0] = replacement;`);
    write('old/config/rdmp-recordtype.js', `
      const rdmp={packageType:'rdmp'};
      rdmp.hooks=[{function:'RemovedService.trigger'}];
      exports.recordtype={rdmp};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.fields.filter(f => f.form === 'draft').map(f => f.path), ['replacement']);
    assert(plan.findings.some(f => f.code === 'MISSING_TRIGGER' && f.subject === 'RemovedService.trigger'));
    assert(plan.contributions.find(c => c.subject === 'recordtype')!.reasons.includes('MISSING_TRIGGER'));
    fs.appendFileSync(file('old/legacy-form-config/draft.js'), 'const alias=module.exports; if(active) alias.fields[index]=extra;');
    const item = planMigration(options()).plan.contributions.find(c => c.subject === 'form')!;
    assert.equal(item.action, 'review');
    assert(item.reasons.includes('DYNAMIC_WRITE'));
  });

  it('requires inherited record type and workflow evidence for a searchFilter patch', () => {
    write('old/index.js', 'module.exports = {};');
    write('old/config/rdmp-workflow.js', 'exports.workflow={};');
    write('old/config/rdmp-recordtype.js', 'exports.recordtype={rdmp:{searchFilters:[]}};');
    const record = () => planMigration(options()).plan.contributions.find(c => c.subject === 'recordtype')!;
    const missing = record();
    assert(missing.reasons.includes('MISSING_V4_DEFINITION'));
    assert(missing.reasons.includes('MISSING_V4_WORKFLOW'));
    assert.equal(missing.action, 'review');
    write('base/config/inherited.js', "exports.recordtype={rdmp:{packageType:'rdmp'}}; exports.workflow={rdmp:{draft:{config:{form:'generated-view-only'}}}};");
    assert.equal(record().action, 'propose');
    assert(!planMigration(options()).plan.findings.some(f => f.code === 'MISSING_V4_FORM'));
  });

  it('loads Sails config roots separately from locales, form dependencies and environment directories', () => {
    write('old/index.js', 'module.exports = {};');
    write('old/config/settings.js', 'exports.appmode={bootstrapAlways:true};');
    write('base/config/locales/en.json', '{"Welcome":"Hello","A brand new app.":"test"}');
    write('base/form-config/sample.js', "module.exports={fields:[{class:'TextField',definition:{name:'test'}}]};");
    write('base/config/form.js', "exports.form={forms:{sample:require('../form-config/sample')}};");
    write('base/config/env/production/appmode.js', 'exports.appmode={bootstrapAlways:false};');
    const { plan } = planMigration(options());
    assert(plan.knownConfig['form.forms.sample.fields.0.class']);
    for (const key of ['Welcome', 'A brand new app.', 'fields.0.class']) assert(!plan.knownConfig[key]);
    assert(plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED' && f.file === 'base/config/env/production/appmode.js'));
    assert(plan.contributions.find(c => c.subject === 'appmode')!.reasons.includes('OVERRIDE_FLIPPED'));
  });

  it('isolates unrelated base form mutations from a standalone appmode proposal', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/settings.js', 'exports.appmode={bootstrapAlways:false};');
    write('base/config/form.js', "exports.form={forms:{sample:require('../form-config/sample')}};");
    write('base/form-config/sample.js', 'const form={fields:[]}; form.fields.push(extra); module.exports=form;');
    const { plan } = planMigration(options());
    assert(plan.findings.some(f => f.code === 'FORM_TARGET_UNKNOWN' && f.file.startsWith('base/')));
    assert.equal(plan.contributions.find(c => c.subject === 'appmode')!.action, 'propose');
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:[{form:'sample'}]};");
    const updated = planMigration(options()).plan;
    assert(updated.contributions.find(c => c.subject === 'workflow')!.reasons.includes('FORM_TARGET_UNKNOWN'));
    assert.equal(updated.contributions.find(c => c.subject === 'appmode')!.action, 'propose');
  });

  it('aggregates disjoint registrations and rejects a winner across independent workflow IDs', () => {
    write('old/config/other.js', 'exports.workflow={dataRecord:[]};');
    const { plan } = planMigration(options());
    assert(!plan.findings.some(f => f.code === 'COLLISION_REVIEW'));
    const { id, evidence } = plan.contributions.find(c => c.subject === 'workflow')!;
    write('review/decisions.json', JSON.stringify({ version: 1, decisions: [
      { id, evidence, choice: { action: 'select', source: 'config/other.js' } },
    ] }));
    assert.throws(() => planMigration(options()), /collision/);
  });

  it('recognises the legacy portal ConfigService merge only for the expected service receiver', () => {
    write('old/index.js', `var svc=require('../../api/services/ConfigService');
      svc.mergeHookConfig('client',sails.config); require('../../api/services/OtherService');`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'UNRESOLVED_IMPORT').map(f => f.subject), ['../../api/services/OtherService']);
    write('old/index.js', "const svc=require('../../api/services/ConfigService'); other.mergeHookConfig('client');");
    assert(planMigration(options()).plan.findings.some(f => f.code === 'UNRESOLVED_IMPORT'));
  });

  it('checks only active Dockerfile instructions and rejects conflicting portal images', () => {
    write('old/Dockerfile', '# FROM example/redbox-portal:4.6.1\nFROM example/redbox-portal:4.5.1');
    assert(planMigration(options()).plan.findings.some(f => f.code === 'BASE_VERSION_MISMATCH'));
    write('old/Dockerfile', 'FROM --platform=linux/amd64 example/redbox-portal:4.6.1 AS build\nFROM example/redbox-portal:4.5.1');
    assert(planMigration(options()).plan.findings.some(f => f.code === 'BASE_VERSION_UNKNOWN'));
  });

  it('requires evidence for incomplete keyed definitions and workflow stages', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', "exports.form={forms:{'default-1.0-draft':{skipValidationOnSave:true}}};");
    write('old/config/patches.js', `
      exports.dashboardtype={standard:{formatRules:{filterBy:{filterBase:'record'}}}};
      exports.workspacetype={'existing-locations':{logo:'updated.png'}};
      exports.dashboardview={combined:{titleLabelKey:'patched'}};
      exports.workflow={other:{draft:{config:{authorization:{viewRoles:['User']}}}}};`);
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    for (const key of ['form', 'dashboardtype', 'dashboardview', 'workspacetype', 'workflow']) {
      const item = plan.contributions.find(c => c.subject === key && c.registration)!;
      assert(item.reasons.includes('MISSING_V4_DEFINITION'), key);
      assert.equal(item.action, 'review');
    }
  });

  it('models literal lodash edits and flags unknown functions receiving tracked objects or subpaths', () => {
    write('old/index.js', 'module.exports={};');
    write('old/legacy-form-config/draft.js', `
      const draft={fields:[{name:'keep'},{name:'hidden',viewOnly:true}]};
      _.remove(draft.fields, f => f.viewOnly === true);
      module.exports=draft;`);
    write('old/config/rdmp-recordtype.js', `
      const rdmp={packageType:'rdmp'};
      _.mergeWith(rdmp,{hooks:[{function:'MissingService.removed'}]});
      exports.recordtype={rdmp};`);
    write('old/config/settings.js', 'const settings={nested:{enabled:true}}; mutate(settings.nested); exports.appmode=settings;');
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    assert.deepEqual(plan.fields.filter(f => f.form === 'draft').map(f => f.path), ['keep']);
    assert(plan.findings.some(f => f.code === 'MISSING_TRIGGER' && f.subject === 'MissingService.removed'));
    for (const name of ['form', 'recordtype', 'appmode']) {
      const item = plan.contributions.find(c => c.subject === name && c.registration)!;
      assert(item.reasons.includes('DYNAMIC_WRITE'), name);
      assert.equal(item.action, 'review');
    }
  });

  it('retains unreferenced inherited forms and coordinates registry and placeholder changes', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', 'exports.appmode={bootstrapAlways:false};');
    write('base/config/form.js', "exports.form={forms:{'default-1.0-draft':require('../form-config/draft'),other:{fields:[{name:'unused'}]}}};");
    write('base/form-config/draft.js', "module.exports={fields:[{name:'title'}]};");
    write('base/config/workflow.js', "exports.workflow={rdmp:{draft:{config:{form:'default-1.0-draft'}}}};");
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:{draft:{config:{authorization:{viewRoles:['Admin']}}}}};");
    const { plan } = planMigration(options());
    assert.deepEqual(plan.registrations.map(r => r.id), ['default-1.0-draft','draft','other']);
    assert(plan.findings.some(f => f.code === 'FORM_RETAINED' && f.subject === 'other'));
    assert.deepEqual(plan.registrations[0].files, ['base/form-config/draft.js']);
    assert.deepEqual(plan.registrations[0].steps, ['rdmp.draft.config']);
    assert.deepEqual(plan.fields.filter(f => f.form !== 'draft').map(f => f.path), ['title','unused']);
    const pair = ['src/form-config/index.ts', 'src/form-config/default-1.0-draft.ts'];
    for (const file of pair) assert.equal(plan.operations.find(o => o.file === file)?.action, 'replace');
    write('new/src/form-config/index.ts', '// manual registry');
    const blocked = planMigration(options()).plan;
    for (const file of pair) assert.equal(blocked.operations.find(o => o.file === file)?.action, 'conflict');
  });

  it('attaches missing related and base record types to their respective owners', () => {
    write('old/config/rdmp-recordtype.js', "exports.recordtype={rdmp:{packageType:'rdmp',relatedTo:[{recordType:'dataRecord'}]}};");
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:{draft:{config:{form:'draft',baseRecordType:'parent'}}}};");
    const { plan } = planMigration(options());
    for (const [registry, id] of [['recordtype','dataRecord'],['workflow','parent']]) {
      assert(plan.findings.some(f => f.code === 'MISSING_V4_RECORDTYPE' && f.subject === id && f.scope?.[0] === registry));
      assert(plan.contributions.find(c => c.subject === registry)!.reasons.includes('MISSING_V4_RECORDTYPE'));
    }
    write('base/config/types.js', "exports.recordtype={dataRecord:{packageType:'dataRecord'},parent:{packageType:'parent'}};");
    assert(!planMigration(options()).plan.findings.some(f => f.code === 'MISSING_V4_RECORDTYPE'));
  });

  it('reports only locations for YAML map and list credentials', () => {
    write('old/support/docker-compose.yml', "environment:\n  sails_redbox__apiKey: privateMapValue\n  PASSWORD: ${PASSWORD}\n");
    write('old/compose.yaml', "environment:\n  - 'sails_redbox__apiKey=privateListValue'\n  - SMTP_PASSWORD=privateSmtp\n");
    const result = planMigration(options());
    const credentials = result.plan.findings.filter(f => f.code === 'SECRET_REVIEW' && /ya?ml$/.test(f.file));
    assert.deepEqual(credentials.map(f => [f.file, f.line]), [['compose.yaml',2],['compose.yaml',3],['support/docker-compose.yml',2]]);
    assert(credentials.every(f => !f.subject));
    assert(!/privateMapValue|privateListValue|privateSmtp/.test(JSON.stringify(result)));
  });

  it('tracks fragments passed to unknown entry-point calls without affecting other proposals', () => {
    write('old/index.js', "const draft=require('./legacy-form-config/draft'); customise(draft);");
    write('old/config/settings.js', 'exports.appmode={bootstrapAlways:false};');
    const { plan } = planMigration(options());
    assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('DYNAMIC_WRITE'));
    assert.equal(plan.contributions.find(c => c.subject === 'appmode')!.action, 'propose');
  });

  it('requires a starting stage unless the workflow explicitly contains only consolidated steps', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/rdmp-recordtype.js', "exports.recordtype={rdmp:{packageType:'rdmp'}};");
    const config = "{workflow:{stage:'draft',stageLabel:'Draft'},authorization:{viewRoles:[],editRoles:[]},form:'draft'}";
    const workflow = () => planMigration(options()).plan.contributions.find(c => c.subject === 'workflow')!;
    write('old/config/rdmp-workflow.js', 'exports.workflow={rdmp:{draft:{config:' + config + '}}};');
    assert(workflow().reasons.includes('MISSING_V4_STARTING_STEP'));
    write('base/config/workflow.js', 'exports.workflow={rdmp:{draft:{starting:true}}};');
    assert.equal(workflow().action, 'propose');
    write('old/config/rdmp-workflow.js', 'exports.workflow={rdmp:{draft:{starting:false,consolidated:true,config:' + config + '}}};');
    assert.equal(workflow().action, 'propose');
  });

  it('validates literal record, stage and form references against their owning registries', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/workspace.js', `exports.workspacetype={workspace:{name:'existing-locations',label:'L',subtitle:'S',description:'D',logo:'image'}};`);
    write('old/config/dashboard.js', `exports.dashboardtype={standard:{formatRules:{filterBy:{},recordTypeFilterBy:'existing-locations',
      filterWorkflowStepsBy:['absent-stage'],hideWorkflowStepTitleForRecordType:['hidden-type'],queryFilters:{workspace:[]}}},other:{formatRules:{filterBy:{},queryFilters:{unknown:[]}}}};`);
    write('old/config/view.js', `exports.dashboardview={view:{name:'view',titleLabelKey:'title',dashboardType:'standard',sourceRecordType:'rdmp',
      steps:[{sourceRecordType:'rdmp',sourceWorkflowStage:'draft'},{sourceRecordType:'rdmp',sourceWorkflowStage:'other-stage'}]}};`);
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{packageType:'rdmp',workflowGuards:{initialStages:['draft'],
      saves:{unknownSave:{}}, transitions:{draft:{unknownTransition:true}}}}};`);
    write('old/config/context.js', "exports.jsonld={contexts:{draft:{},'missing-form':{}}}; exports.raid={mapping:{dmp:{}}};");
    write('old/config/pin.js', "exports.recordSchema={integrationPins:[{recordType:'unknownPin'}]};");
    fs.appendFileSync(file('old/config/form.js'), "exports.form.defaultForm='missing-default';");
    const { plan } = planMigration(options());
    for (const name of ['workspacetype', 'dashboardtype', 'recordSchema']) {
      assert(plan.contributions.find(c => c.subject === name)!.reasons.includes('MISSING_V4_RECORDTYPE'), name);
    }
    for (const id of ['existing-locations', 'hidden-type', 'unknown', 'unknownPin']) {
      assert(plan.findings.some(f => f.code === 'MISSING_V4_RECORDTYPE' && f.subject === id), id);
    }
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_V4_STAGE').map(f => f.subject).sort(),
      ['absent-stage','other-stage','unknownSave','unknownTransition']);
    assert(plan.findings.some(f => f.code === 'MISSING_V4_FORM' && f.subject === 'missing-default'));
    assert(!plan.findings.some(f => f.code === 'MISSING_V4_FORM' && f.subject === 'missing-form'));
    assert(!plan.findings.some(f => f.code === 'MISSING_V4_RECORDTYPE' && ['workspace','dmp'].includes(f.subject!)));
  });

  for (const declaration of ['var', 'let']) {
    it('tracks ' + declaration + ' imports through mutations and blocks ambiguous reassignment', () => {
      const start = declaration + " draft=require('./legacy-form-config/draft');";
      for (const reassignment of ['', "if(flag) draft=require('./legacy-form-config/review');"]) {
        write('old/index.js', start + reassignment + '_.merge(draft,patch);');
        const { plan } = planMigration(options());
        assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('DYNAMIC_WRITE'));
        const sources = plan.findings.filter(f => f.file === 'index.js' && f.code === 'DYNAMIC_WRITE').map(f => f.subject);
        assert.deepEqual(sources, reassignment ? ['legacy-form-config/draft.js', 'legacy-form-config/review.js'] : ['legacy-form-config/draft.js']);
      }
    });
  }

  it('reconciles deleted, unresolved and replacement forms against the final registry', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', "exports.form={forms:{'default-1.0-draft':{fields:[{name:'gone'}]},unknown:build(),keep:{fields:[]}}};");
    write('old/config/z.js', "exports.form={_delete:['forms[\"default-1.0-draft\"]']};");
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:[{name:'draft',starting:true,form:'keep'}]};");
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    assert.deepEqual(plan.registrations.map(r => r.id), ['keep']);
    assert.deepEqual(plan.unresolvedRegistrations.map(r => r.id), ['unknown']);
    assert(!plan.fields.some(f => f.path === 'gone'));
    assert.equal(plan.operations.find(o => o.file === 'src/form-config/default-1.0-draft.ts')!.action, 'unchanged');
    assert.equal(plan.operations.find(o => o.file === 'src/form-config/index.ts')!.action, 'replace');
  });

  it('uses the base manifest for portal imports while preserving genuine missing imports', () => {
    write('base/package.json', '{"version":"4.6.1","dependencies":{"lodash":"^4.17.21"},"devDependencies":{"debug":"4.0.0"}}');
    write('base/config/refs.js', "require('lodash/get');require('debug');require('missing');exports.appmode={};");
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.file === 'base/config/refs.js' && f.code === 'UNDECLARED_IMPORT').map(f => f.subject), ['missing']);
  });

  it('checks transition stages in the owning workflow and registers inherited target forms', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/rdmp-recordtype.js', `
      exports.recordtype={rdmp:{packageType:'rdmp',hooks:{onCreate:{pre:[{
        function:'sails.services.triggerservice.transitionWorkflow',
        options:{targetWorkflowStageName:'embargoed',targetForm:'publication-embargoed'}
      }]}}}};`);
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:{queued:{starting:true,config:{form:'draft'}}},other:{embargoed:{config:{form:'review'}}}};");
    const initial = planMigration(options()).plan;
    const reasons = initial.contributions.find(c => c.subject === 'recordtype')!.reasons;
    assert(reasons.includes('MISSING_V4_STAGE'));
    assert(reasons.includes('MISSING_V4_FORM'));
    assert(initial.unresolvedRegistrations.some(r => r.id === 'publication-embargoed'));
    write('base/config/embargo.js', `
      exports.workflow={rdmp:{embargoed:{config:{form:'review'}}}};
      exports.form={forms:{'publication-embargoed':_.cloneDeep(require('../form-config/embargoed'))}};`);
    write('base/form-config/embargoed.js', "module.exports={fields:_.concat([{name:'title'}],[{name:'date'}])};");
    const updated = planMigration(options()).plan;
    assert(!updated.findings.some(f => ['MISSING_V4_STAGE','MISSING_V4_FORM'].includes(f.code)));
    const registration = updated.registrations.find(r => r.id === 'publication-embargoed')!;
    assert(registration.files.includes('base/form-config/embargoed.js'));
    assert.equal(updated.fields.filter(f => f.form === registration.id).length, 2);
  });

  for (const writeExpression of ['alias.push(extra)', "alias[0].definition.name='clientTitle'", 'delete alias[0]']) {
    it('tracks imported fragment writes from nested helpers using ' + writeExpression, () => {
      write('old/index.js', "require('./startup/patch');");
      write('old/startup/patch.js', "var header=require('../legacy-form-config/header'); const alias=header; " + writeExpression + ';');
      write('old/legacy-form-config/header.js', "module.exports=[{class:'Container',definition:{name:'title'}}];");
      write('old/legacy-form-config/draft.js', "module.exports={fields:require('./header')};");
      write('old/config/settings.js', 'exports.appmode={bootstrapAlways:false};');
      const { plan } = planMigration(options());
      assert(plan.findings.some(f => f.file === 'startup/patch.js' && f.code === 'DYNAMIC_WRITE' && f.subject === 'legacy-form-config/header.js'));
      assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('DYNAMIC_WRITE'));
      assert.equal(plan.contributions.find(c => c.subject === 'appmode')!.action, 'propose');
    });
  }

  for (const edit of ["_delete:['baseUrl.mint']", "_dontMerge:['baseUrl'],baseUrl:{other:true}"]) {
    it('identifies a deployed override removed by ' + edit, () => {
      write('old/config/settings.js', 'exports.record={' + edit + '};');
      write('old/config/unrelated.js', 'exports.record={different:true};');
      write('names', 'sails_record__baseUrl__mint');
      write('base/config/env/production.js', 'exports.record={baseUrl:{mint:true}};');
      const { plan } = planMigration(options());
      assert.equal(plan.findings.filter(f => f.code === 'OVERRIDE_FLIPPED' && f.subject === 'record.baseUrl.mint').length, 2);
      const exports = plan.contributions.filter(c => c.subject === 'record');
      assert(exports.find(c => c.file === 'config/settings.js')!.reasons.includes('OVERRIDE_FLIPPED'));
      assert(!exports.find(c => c.file === 'config/unrelated.js')!.reasons.includes('OVERRIDE_FLIPPED'));
    });
  }

  it('counts only controls in structural arrays, excluding publish and subscribe field lists', () => {
    write('old/legacy-form-config/draft.js', `module.exports={fields:[
      {class:'Container',definition:{name:'group',fields:[
        {class:'TextField',definition:{name:'title',publish:{fields:['fake']},subscribe:{event:{fields:[{name:'fake'}]}}}}
      ]}}
    ]};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.fields.filter(f => f.form === 'draft').map(f => f.path), ['group','title']);
  });

  for (const edit of [
    'const [title]=header; title.definition.name="clientTitle"',
    'const [{definition: nested}]=header; nested.count++',
    'let items=header; if (flag) items=[]; items.push(extra)',
    'var title; [title]=header; delete title.definition.required',
    'const [first]=header; helper({field:first})',
    'for (const {definition} of header) definition.name="clientTitle"',
  ]) {
    it('follows possible shared roots through ' + edit, () => {
      write('old/index.js', "require('./startup/patch');");
      write('old/startup/patch.js', "const header=require('../legacy-form-config/header');" + edit);
      write('old/legacy-form-config/header.js', "module.exports=[{definition:{name:'title'}}];");
      write('old/legacy-form-config/draft.js', "module.exports={fields:require('./header')};");
      const { plan } = planMigration(options());
      assert(plan.findings.some(f => f.file === 'startup/patch.js' && f.code === 'DYNAMIC_WRITE' && f.subject === 'legacy-form-config/header.js'));
      assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('DYNAMIC_WRITE'));
    });
  }

  it('blocks a post-merge deletion on the live form registry', () => {
    write('old/index.js', "ConfigService.mergeHookConfig('client', sails.config); delete sails.config.form.forms.draft.fields[0].definition.required;");
    const { plan } = planMigration(options());
    for (const subject of ['form', 'workflow']) {
      assert(plan.contributions.find(c => c.subject === subject)!.reasons.includes('DYNAMIC_WRITE'));
    }
    assert(!plan.contributions.find(c => c.subject === 'appmode')!.reasons.includes('DYNAMIC_WRITE'));
  });

  it('validates a shared footer button against each owning workflow', () => {
    write('old/index.js', 'module.exports={};');
    write('old/legacy-form-config/draft.js', "module.exports={fields:[{definition:{fields:[{class:'SaveButton',definition:{targetStep:'queued'}}]}}]};");
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:{draft:{starting:true,form:'draft'}},other:{draft:{form:'draft'},queued:{form:'review'}}};");
    const { plan } = planMigration(options());
    assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('MISSING_V4_STAGE'));
    assert(plan.contributions.find(c => c.subject === 'workflow')!.reasons.includes('MISSING_V4_STAGE'));
    assert(plan.findings.some(f => f.subject === 'queued' && f.scope?.[1] === 'rdmp'));
    assert(!plan.findings.some(f => f.subject === 'queued' && f.scope?.[1] === 'other'));
    write('base/config/queued.js', "exports.workflow={rdmp:{queued:{form:'review'}}};");
    assert(!planMigration(options()).plan.findings.some(f => f.subject === 'queued'));
  });

  it('keeps conditional validators separate from unconditional rules', () => {
    write('old/legacy-form-config/draft.js', `module.exports={fields:[
      {definition:{name:'contributor',activeValidators:{email:['required','email']}}},
      {definition:{name:'date',requiredIfHasValue:['startDate','endDate'],validators:['date']}}
    ]};`);
    const fields = planMigration(options()).plan.fields.filter(f => f.form === 'draft');
    assert.deepEqual(fields[0].activeValidators, {email:['required','email']});
    assert.deepEqual(fields[0].validators, []);
    assert.deepEqual(fields[1].requiredIfHasValue, ['startDate','endDate']);
    assert.deepEqual(fields[1].validators, ['date']);
  });

  it('checks button destinations against registered keys even when stage metadata matches', () => {
    write('old/legacy-form-config/draft.js', "module.exports={fields:[{class:'SaveButton',definition:{targetStep:'queued'}}]};");
    write('old/config/rdmp-workflow.js', "exports.workflow={rdmp:{draft:{starting:true,form:'draft'},review:{name:'queued',config:{workflow:{stage:'queued'},form:'review'}}}};");
    const { plan } = planMigration(options());
    assert(plan.findings.some(f => f.code === 'MISSING_V4_STAGE' && f.subject === 'queued'));
    assert(plan.contributions.find(c => c.subject === 'workflow')!.reasons.includes('MISSING_V4_STAGE'));
  });

  it('rejects a second starting step alongside an inherited start', () => {
    write('old/index.js', 'module.exports={};');
    const config = "{workflow:{stage:'draft',stageLabel:'Draft'},authorization:{viewRoles:[],editRoles:[]},form:'draft'}";
    write('base/config/workflow.js', 'exports.workflow={rdmp:{draft:{starting:true,config:' + config + '}}};');
    write('old/config/rdmp-workflow.js', 'exports.workflow={rdmp:{initial:{starting:true,config:' + config + '}}};');
    const { plan } = planMigration(options());
    assert(plan.contributions.find(c => c.subject === 'workflow')!.reasons.includes('MULTIPLE_V4_STARTING_STEPS'));
  });

  for (const change of [
    'const {config}=sails; delete config.recordtype.rdmp.hooks.onCreate',
    'const {config:{recordtype:types}}=sails; delete types.rdmp.hooks.onCreate',
    'const app=sails; let cfg; ({config:cfg}=app); const {recordtype:types}=cfg; types.rdmp.hooks.push(extra)',
  ]) {
    it('scopes live config writes through ' + change, () => {
      write('old/index.js', change);
      const { plan } = planMigration(options());
      assert(plan.contributions.find(c => c.subject === 'recordtype')!.reasons.includes('DYNAMIC_WRITE'));
      assert(!plan.contributions.find(c => c.subject === 'appmode')!.reasons.includes('DYNAMIC_WRITE'));
    });
  }

  for (const edit of ["dirs.push('config')", "const alias=dirs; alias[0]='config'", 'patch(dirs)']) {
    it('does not trust the original directory literal after ' + edit, () => {
      write('old/index.js', "const dirs=['form-config'];" + edit + "; ConfigService.mergeHookConfig('client',sails.config,dirs);");
      const { plan } = planMigration(options());
      assert(plan.findings.some(f => f.code === 'MERGE_ORDER_UNKNOWN'));
      assert.deepEqual(plan.mergeOrder, []);
    });
  }

  it('distinguishes a decorated trigger method from calls to other services', () => {
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{hooks:[
      {function:'sails.services.triggerservice.getMeta'},
      {function:'sails.services.triggerservice.transitionWorkflow'}
    ]}};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_TRIGGER').map(f => f.subject), ['triggerservice.getMeta']);
  });

  for (const auth of ['null', 'false', "'disabled'"]) {
    it('reports a nested deployed SMTP override when auth becomes ' + auth, () => {
      write('old/index.js', 'module.exports={};');
      write('old/config/settings.js', 'exports.emailnotification={settings:{serverOptions:{auth:' + auth + '}}};');
      write('names', 'sails_emailnotification__settings__serverOptions__auth__user');
      const { plan } = planMigration(options());
      assert(plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED' && f.subject === 'emailnotification.settings.serverOptions.auth.user'));
      assert(plan.contributions.find(c => c.subject === 'emailnotification')!.reasons.includes('OVERRIDE_FLIPPED'));
    });
  }

  it('requires an owning workflow for a standalone form with a submission target', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', "exports.form={forms:{publication:{fields:[{class:'SaveButton',definition:{targetStep:'queued'}}]}}};");
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    assert.deepEqual(plan.registrations.find(r => r.id === 'publication')!.steps, []);
    assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('MISSING_V4_WORKFLOW'));
    assert(plan.findings.some(f => f.code === 'MISSING_V4_WORKFLOW' && f.subject === 'publication'));
    write('base/config/owner.js', "exports.workflow={publication:{draft:{form:'publication'},queued:{form:'publication'}}};");
    assert(!planMigration(options()).plan.findings.some(f => f.subject === 'publication' && f.code === 'MISSING_V4_WORKFLOW'));
  });

  it('checks record type grouping in dashboards and consolidated workflow overrides only', () => {
    write('old/config/rdmp-workflow.js', `exports.workflow={consolidated:{consolidated:{config:{dashboard:{table:{
      formatRules:{groupBy:'groupedByRecordType',sortGroupBy:[
        {compareFieldValue:'rdmp'},{compareFieldValue:'dataRecord'},{compareFieldValue:'dataPublication'}
      ]}
    }}}}}};`);
    write('old/config/dashboard.js', `exports.dashboardtype={
      standard:{formatRules:{groupBy:'groupedByRecordType',sortGroupBy:[{compareFieldValue:'party'}]}},
      relationships:{formatRules:{groupBy:'groupedByRelationships',sortGroupBy:[{compareFieldValue:'relationship'}]}}
    };`);
    const { plan } = planMigration(options());
    const missing = plan.findings.filter(f => f.code === 'MISSING_V4_RECORDTYPE' && f.scope?.includes('sortGroupBy'));
    assert.deepEqual(missing.map(f => f.subject).sort(), ['dataPublication','dataRecord','party']);
    for (const subject of ['workflow', 'dashboardtype']) {
      assert(plan.contributions.find(c => c.subject === subject)!.reasons.includes('MISSING_V4_RECORDTYPE'));
    }
  });

  for (const reader of ['get', 'has', 'result']) {
    it('checks literal string and array config dependencies through _.' + reader, () => {
      write('old/index.js', `
        const root=sails.config, path=['auth','default','literal.key'];
        _.${reader}(sails.config,'auth.default.oidc');
        _.${reader}(root,path);
        _.${reader}(sails.config.auth,['default','missing']);
        _.${reader}(sails.config,unknown);
      `);
      const read = () => planMigration(options()).plan.findings.filter(f => f.file === 'index.js');
      const missing = () => read().filter(f => f.code === 'MISSING_V4_DEPENDENCY').map(f => f.subject);
      assert.deepEqual(missing(), ['auth.default.oidc','auth.default["literal.key"]','auth.default.missing']);
      write('base/config/auth.js', "exports.auth={default:{oidc:false,'literal.key':true}};");
      assert.deepEqual(missing(), ['auth.default.missing']);
      assert(read().some(f => f.code === 'DYNAMIC_V4_DEPENDENCY'));
      assert(!read().some(f => f.code === 'DYNAMIC_WRITE'));
    });
  }

  it('retains selector references and checks them against the effective registries', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', `exports.form={forms:{selector:{fields:[{definition:{fields:[
      {class:'RelatedObjectSelector',definition:{name:'parent',recordType:'parentType',formId:'parentForm',
        subscribe:{event:{recordType:'ignore'}}}}
    ]}}]}}};`);
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    const selector = plan.fields.find(f => f.component === 'RelatedObjectSelector')!;
    assert.equal(selector.recordType, 'parentType');
    assert.equal(selector.references?.formId, 'parentForm');
    const form = plan.contributions.find(c => c.subject === 'form')!;
    assert(form.reasons.includes('MISSING_V4_RECORDTYPE'));
    assert(form.reasons.includes('MISSING_V4_FORM'));
    assert(!plan.findings.some(f => f.subject === 'ignore'));
    write('base/config/parent.js', "exports.recordtype={parentType:{packageType:'parent'}};exports.workflow={parentType:[{name:'draft',starting:true,form:'parentForm'}]};exports.form={forms:{parentForm:{fields:[]}}};");
    assert(!planMigration(options()).plan.findings.some(f => ['parentType','parentForm'].includes(f.subject!)));
  });

  it('uses destructured config paths for direct and lodash reads', () => {
    write('old/index.js', `
      const {form}=sails.config;
      const {config:{auth:authentication}}=sails;
      const alias=authentication;
      function read(){ return form.forms['default-1.0-draft']; }
      _.get(alias,'default.oidc');
      _.has(form.forms,['draft']);
      _.result(authentication,['default','saml']);
    `);
    const missing = () => planMigration(options()).plan.findings.filter(f => f.code === 'MISSING_V4_DEPENDENCY').map(f => f.subject);
    assert.deepEqual(missing(), ['auth','form.forms["default-1.0-draft"]','auth.default.oidc','auth.default.saml']);
    write('base/config/refs.js', "exports.form={forms:{'default-1.0-draft':{fields:[]}}};exports.auth={default:{oidc:false,saml:true}};");
    assert.deepEqual(missing(), []);
  });

  for (const edit of ["_delete:['publication.queued']", "_dontMerge:['publication'],publication:{draft:{starting:true,form:'submission'}}"]) {
    it('checks inherited submission targets affected by ' + edit, () => {
      write('old/index.js', 'module.exports={};');
      write('base/config/publication.js', `
        exports.recordtype={publication:{packageType:'publication'}};
        exports.workflow={publication:{draft:{starting:true,form:'submission'},queued:{form:'queue'}}};
        exports.form={forms:{submission:{fields:[{class:'SaveButton',definition:{targetStep:'queued'}}]},queue:{fields:[]}}};`);
      write('old/config/rdmp-workflow.js', 'exports.workflow={' + edit + '};');
      const { plan } = planMigration(options());
      assert(plan.registrations.some(r => r.id === 'submission'));
      assert(plan.findings.some(f => f.subject === 'queued' && f.code === 'MISSING_V4_STAGE'));
      assert(plan.contributions.find(c => c.subject === 'workflow')!.reasons.includes('MISSING_V4_STAGE'));
    });
  }

  it('attributes inherited workflows omitted by whole-registry replacement', () => {
    write('old/index.js', 'module.exports={};');
    write('base/config/workflow.js', "exports.workflow={publication:{draft:{starting:true,form:'draft'}}};");
    write('old/config/rdmp-workflow.js', "exports.workflow={_dontMerge:['workflow']};");
    const { plan } = planMigration(options());
    assert(plan.findings.some(f => f.code === 'MISSING_V4_WORKFLOW' && f.subject === 'publication'));
    assert(plan.contributions.find(c => c.subject === 'workflow')!.reasons.includes('MISSING_V4_WORKFLOW'));
  });

  for (const reader of ['get', 'has', 'result']) {
    it('checks literal keys before splitting dotted _.' + reader + ' paths', () => {
      write('old/index.js', "_." + reader + "(sails.config.form.forms,'default-1.0-draft');");
      write('base/config/refs.js', "exports.form={forms:{'default-1.0-draft':{fields:[]}}};");
      const { plan } = planMigration(options());
      assert(!plan.findings.some(f => f.code === 'MISSING_V4_DEPENDENCY'));
      assert(plan.registrations.some(r => r.id === 'default-1.0-draft'));
      assert.equal(plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action, 'replace');
    });
  }

  it('reports renamed destructured leaves even when only the bare alias is returned', () => {
    write('old/index.js', "function read(){const {'default-1.0-active': draft}=sails.config.form.forms; return draft;}");
    const { plan } = planMigration(options());
    assert(plan.findings.some(f => f.code === 'MISSING_V4_DEPENDENCY' && f.subject === 'form.forms["default-1.0-active"]'));
  });

  it('resolves destructuring assignment from a lodash result', () => {
    write('old/index.js', "let draft; ({'other.1':draft}=_.get(sails.config,'form.forms'));");
    assert(planMigration(options()).plan.findings.some(f => f.code === 'MISSING_V4_DEPENDENCY' && f.subject === 'form.forms["other.1"]'));
  });

  it('tracks downstream reads and writes through a lodash result', () => {
    write('old/index.js', "const forms=_.get(sails.config,'form.forms'); forms['default-1.0-retired']; delete forms.draft.fields[0];");
    const { plan } = planMigration(options());
    assert(plan.findings.some(f => f.code === 'MISSING_V4_DEPENDENCY' && f.subject === 'form.forms["default-1.0-retired"]'));
    assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('DYNAMIC_WRITE'));
  });

  it('retains forms referenced transitively through fields, including cycles', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', "exports.form={forms:{client:{fields:[{definition:{formId:'parent'}}]}}};");
    write('old/config/rdmp-workflow.js', 'exports.workflow={};');
    write('base/config/links.js', `exports.form={forms:{
      parent:{fields:[{definition:{targetForm:'default-1.0-draft'}}]},
      'default-1.0-draft':{fields:[{definition:{formName:'client'}}]}
    }};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.registrations.map(r => r.id).sort(), ['client','default-1.0-draft','draft','parent']);
    assert.equal(plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action, 'replace');
  });

  it('includes forms used only in Sails services and excludes test-only reads', () => {
    write('old/index.js', 'module.exports={};');
    write('old/api/services/ClientService.js', "exports.fields=()=>sails.config.form.forms['default-1.0-draft'].fields;");
    write('old/test/test.js', 'sails.config.form.forms.unrelated;');
    write('base/config/links.js', "exports.form={forms:{'default-1.0-draft':{fields:[]},unrelated:{fields:[]}}};");
    const { plan } = planMigration(options());
    assert(plan.registrations.some(r => r.id === 'default-1.0-draft'));
    assert(plan.retention.some(r => r.form === 'unrelated' && !r.referenced));
    assert.equal(plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action, 'replace');
  });

  for (const source of [
    "_.get(sails, 'config.form.forms[\"default-1.0-draft\"]')",
    "const app=sails; _.has(app,['config','form','forms','default-1.0-draft'])",
    "const forms=_.cloneDeep(sails.config.form.forms); forms['default-1.0-draft']",
    "const forms=_.clone(sails.config.form.forms); forms['default-1.0-draft']",
    "const forms=Object.assign({},sails.config.form.forms); forms['default-1.0-draft']",
    "const forms={...sails.config.form.forms}; forms['default-1.0-draft']",
  ]) {
    it('retains a draft accessed via ' + source, () => {
      write('old/index.js', source);
      write('base/config/default.js', "exports.form={forms:{'default-1.0-draft':{fields:[]}}};");
      const { plan } = planMigration(options());
      assert(plan.registrations.some(r => r.id === 'default-1.0-draft'));
      assert(plan.findings.some(f => f.code === 'V4_DEPENDENCY' && f.subject === 'form.forms["default-1.0-draft"]'));
      assert(!plan.findings.some(f => f.code === 'DYNAMIC_WRITE' && f.file === 'index.js'));
      assert.equal(plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action, 'replace');
    });
  }

  it('keeps deep clone writes separate from writes through shared nested objects', () => {
    for (const clone of ['cloneDeep', 'clone']) {
      write('old/index.js', 'const forms=_.' + clone + '(sails.config.form.forms); delete forms.draft.fields;');
      const { plan } = planMigration(options());
      assert.equal(plan.findings.some(f => f.code === 'DYNAMIC_WRITE' && f.file === 'index.js'), clone === 'clone');
    }
  });

  it('checks only string mapping options of RAiD mint triggers against effective config', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{hooks:{onCreate:{pre:[
      {function:'sails.services.raidservice.mintTrigger',options:{request:{mint:{fields:'raid.mapping.dmp'}}}},
      {function:'sails.services.raidservice.mintTrigger',options:{request:{mint:{fields:{title:'metadata.title'}}}}},
      {function:'otherService.other',options:{request:{mint:{fields:'unrelated'}}}}
    ]}}}};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_V4_DEPENDENCY').map(f => f.subject), ['raid.mapping.dmp']);
    assert(plan.contributions.find(c => c.subject === 'recordtype')!.reasons.includes('MISSING_V4_DEPENDENCY'));
    write('base/config/raid.js', 'exports.raid={mapping:{dmp:{}}};');
    assert(!planMigration(options()).plan.findings.some(f => f.code === 'MISSING_V4_DEPENDENCY'));
  });

  for (const index of ['src/api/services/index.ts', 'src/index.ts']) {
    it('marks a missing fingerprinted file as a conflict at ' + index, () => {
      fs.unlinkSync(file('new/' + index));
      const { plan } = planMigration(options());
      assert(plan.findings.some(f => f.code === 'MISSING_STARTER' && f.file === index));
      assert.deepEqual(plan.operations.filter(o => o.file === index).map(o => o.action), ['conflict']);
    });
  }

  it('blocks automatic draft removal for unresolved production reads only', () => {
    write('old/index.js', 'module.exports={};');
    write('old/test/test.js', 'sails.config.form.forms[id];');
    const action = () => planMigration(options()).plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action;
    assert.equal(action(), 'unchanged');
    write('old/api/services/Client.js', 'exports.get=()=>selectForm(sails.config.form.forms);');
    assert.equal(action(), 'conflict');
    write('old/api/services/Client.js', 'exports.get=id=>sails.config.form.forms[id];');
    assert.equal(action(), 'conflict');
    write('old/api/services/Client.js', 'exports.get=id=>_.get(sails.config.form.forms,id);');
    assert.equal(action(), 'conflict');
  });

  it('requires current explicit evidence to drop the starter draft and inherited registration', () => {
    write('old/index.js', 'module.exports={};');
    write('base/config/stock.js', "exports.form={forms:{'default-1.0-draft':{fields:[]}}};");
    const first = planMigration(options()).plan;
    const { id, evidence } = first.retention.find(r => r.form === 'default-1.0-draft')!;
    const action = (plan: typeof first) => plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action;
    assert.equal(action(first), 'replace');
    write('review/decisions.json', JSON.stringify({version:1, decisions:[{id,evidence,choice:{action:'drop-form',reason:'unused'}}]}));
    const dropped = planMigration(options()).plan;
    assert.equal(action(dropped), 'remove');
    assert(!dropped.registrations.some(r => r.id === 'default-1.0-draft'));
    write('old/index.js', 'module.exports={updated:true};');
    const stale = planMigration(options()).plan;
    assert(stale.decisions[0].stale);
    assert.equal(action(stale), 'replace');
  });

  for (const code of [
    "FormsService.getFormByName('default-1.0-draft',true)",
    "sails.services.formsservice.getForm(branding,'default-1.0-draft',true)",
    "exports.routes={'get /edit':{locals:{localFormName:'default-1.0-draft'}}}",
  ]) {
    it('requires and validates forms from ' + code, () => {
      write('old/index.js', 'module.exports={};');
      write(code.startsWith('exports') ? 'old/config/routes.js' : 'old/api/controllers/Read.js', code);
      const missing = planMigration(options()).plan;
      assert(missing.findings.some(f => f.code === 'MISSING_V4_FORM' && f.subject === 'default-1.0-draft'));
      assert(missing.unresolvedRegistrations.some(r => r.id === 'default-1.0-draft'));
      write('base/config/stock.js', "exports.form={forms:{'default-1.0-draft':{fields:[]}}};");
      const resolved = planMigration(options()).plan;
      assert(resolved.retention.some(r => r.form === 'default-1.0-draft' && r.referenced));
      assert(resolved.registrations.some(r => r.id === 'default-1.0-draft'));
    });
  }

  it('validates the entire case-sensitive Agenda service path', () => {
    const method = 'sampleFunctionToDemonstrateHowToDefineAJobFunction';
    const paths = ['agendaqueueservice','AgendaQueueService','sails.services.agendaqueueservice'].map(s => s + '.' + method);
    write('old/config/agendaQueue.js', 'exports.agendaQueue=' + JSON.stringify({jobs:paths.map(fnName => ({fnName}))}));
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_JOB').map(f => f.subject), paths.slice(1));
  });

  it('flags sensitive literal variables without exposing credentials', () => {
    write('old/index.js', "const APIToken='demo-sentinel';\nconst headers={Authorization:'Bearer '+APIToken};");
    const { plan, reports } = planMigration(options());
    assert(plan.findings.some(f => f.code === 'SECRET_REVIEW' && f.file === 'index.js' && f.line === 1 && !f.subject));
    assert(!JSON.stringify(reports).includes('demo-sentinel'));
  });

  it('requires only reachable missing forms for enabled JSON-LD contexts', () => {
    const context = (enabled: boolean) => write('old/config/context.js', `exports.jsonld={addJsonLdContext:${enabled},contexts:{'default-1.0-active':{},'default-1.0-retired':{}}};`);
    const missing = () => planMigration(options()).plan.findings.filter(f => f.code === 'MISSING_V4_FORM' && f.scope?.[0] === 'jsonld');
    context(true);
    assert.deepEqual(missing(), []);
    write('old/index.js', "FormsService.getFormByName('default-1.0-active',true);");
    assert.deepEqual(missing().map(f => f.subject), ['default-1.0-active']);
    context(false);
    assert.deepEqual(missing(), []);
  });

  function dropDraft() {
    const { id, evidence } = planMigration(options()).plan.retention.find(r => r.form === 'default-1.0-draft')!;
    write('review/decisions.json', JSON.stringify({version:1, decisions:[{id,evidence,choice:{action:'drop-form',reason:'unused'}}]}));
    return planMigration(options()).plan;
  }

  for (const call of [
    "FormsService.getFormByStartingWorkflowStep(brand,'rdmp',true)",
    "WorkflowStepsService.get('rdmp','draft')",
    "WorkflowStepsService.getFirst('rdmp')",
  ]) {
    it('resolves the registered form reached by ' + call, () => {
      write('old/index.js', call);
      write('old/config/rdmp-workflow.js', 'exports.workflow={};');
      write('old/config/rdmp-recordtype.js', 'exports.recordtype={};');
      write('base/config/stock.js', `exports.recordtype={rdmp:{packageType:'rdmp'}};
        exports.workflow={rdmp:{draft:{starting:true,config:{form:'default-1.0-draft'}}}};
        exports.form={forms:{'default-1.0-draft':{fields:[]}}};`);
      const plan = dropDraft();
      assert(plan.retention.some(r => r.form === 'default-1.0-draft' && r.referenced));
      assert(plan.findings.some(f => f.code === 'FORM_DROP_REVIEW'));
      assert(plan.registrations.some(r => r.id === 'default-1.0-draft'));
    });
  }

  it('reports missing record types, starting steps and named steps at service calls', () => {
    write('old/index.js', `RecordTypesService.get(brand,'absent');
      FormsService.getFormByStartingWorkflowStep(brand,'rdmp',true);
      WorkflowStepsService.get('rdmp','missing');`);
    const findings = planMigration(options()).plan.findings.filter(f => f.file === 'index.js');
    assert(findings.some(f => f.code === 'MISSING_V4_RECORDTYPE' && f.subject === 'absent'));
    assert(findings.some(f => f.code === 'MISSING_V4_STARTING_STEP' && f.subject === 'rdmp'));
    assert(findings.some(f => f.code === 'MISSING_V4_STAGE' && f.subject === 'missing'));
  });

  for (const position of ['before','after']) {
    it('discovers hook routes.' + position + ' form names', () => {
      write('old/index.js', `module.exports=function(){return {routes:{${position}:{'get /edit':{locals:{localFormName:'default-1.0-draft'}}}}}};`);
      const plan = planMigration(options()).plan;
      assert(plan.retention.some(r => r.form === 'default-1.0-draft' && r.referenced));
      assert(plan.findings.some(f => f.code === 'MISSING_V4_FORM' && f.file === 'index.js'));
    });
  }

  it('distinguishes explicit Sails service keys from global names', () => {
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{hooks:[
      {function:'sails.services.RDMPService.assignPermissions'},
      {function:'sails.services.rdmpservice.assignPermissions'},
      {function:'RDMPService.assignPermissions'}
    ]}};`);
    const findings = planMigration(options()).plan.findings.filter(f => f.code === 'MISSING_TRIGGER');
    assert.deepEqual(findings.map(f => f.scope), [['recordtype','rdmp','hooks','0','function']]);
  });

  for (const read of ['FormsService.getFormByStartingWorkflowStep(brand,type,true)', 'sails.config[key]', 'sails.services[service].getFormByName(name)', 'helper(sails.config)', 'helper(sails)', 'helper(FormsService)']) {
    it('keeps a drop decision under review for ' + read, () => {
      write('old/index.js', read);
      write('base/config/stock.js', "exports.form={forms:{'default-1.0-draft':{fields:[]}}};");
      const plan = dropDraft();
      assert(plan.findings.some(f => f.code === 'FORM_DROP_REVIEW'));
      assert(plan.registrations.some(r => r.id === 'default-1.0-draft'));
      assert.notEqual(plan.operations.find(o => o.file.endsWith('default-1.0-draft.ts'))!.action, 'remove');
    });
  }

  for (const call of ["RecordTypesService.get(brand,'rdmp')", "FormsService.getFormByStartingWorkflowStep(brand,'rdmp',true)", '']) {
    it('proposes matching inherited registry definitions and forms for ' + (call || 'a record type patch'), () => {
      write('old/index.js', call || 'module.exports={};');
      write('old/config/rdmp-recordtype.js', call ? 'exports.recordtype={};' : 'exports.recordtype={rdmp:{searchable:true}};');
      write('old/config/rdmp-workflow.js', 'exports.workflow={};');
      write('base/config/recordtype.js', "exports.recordtype={rdmp:{packageType:'rdmp'},other:{packageType:'other'}};");
      write('base/config/workflow.js', `exports.workflow={rdmp:{draft:{starting:true,config:{form:'stock',
        workflow:{stage:'draft',stageLabel:'Draft'},authorization:{viewRoles:[],editRoles:[]}}}}};`);
      write('base/config/stock.js', "exports.form={forms:{stock:{fields:[]}}};");
      const { plan } = planMigration(options());
      for (const registry of ['recordtype','workflow']) {
        const item = plan.configRegistrations.find(r => r.registry === registry && r.id === 'rdmp')!;
        assert.equal(item.action, 'propose');
        assert.equal(item.registration, 'registerRedboxConfig');
        assert(item.files.includes('base/config/' + registry + '.js'));
        assert.deepEqual(item.forms, ['stock']);
        assert(plan.operations.some(o => o.file === 'src/config/' + registry + '.ts' && o.action === 'create'));
        if (call && (registry === 'recordtype' || call.startsWith('FormsService'))) assert.equal(item.consumers[0].file, 'index.js');
        if (!call && registry === 'recordtype') assert(item.files.includes('config/rdmp-recordtype.js'));
      }
      assert(plan.registrations.some(r => r.id === 'stock'));
      assert(plan.configRegistrations.some(r => r.id === 'other' && r.reasons.includes('MISSING_V4_WORKFLOW')));
    });
  }

  it('applies lodash array deletion paths with literal dotted IDs and numeric indexes', () => {
    write('base/config/stock.js', `exports.form={forms:{'stock.1':{fields:[
      {definition:{required:true}},{definition:{required:true,name:'keep'}}
    ]}}};`);
    write('old/config/patch.js', "exports.form={_delete:[['forms','stock.1','fields',1,'definition','required']]};");
    const { plan } = planMigration(options());
    assert(plan.knownConfig['form.forms.stock.1.fields.0.definition.required']);
    assert(!plan.knownConfig['form.forms.stock.1.fields.1.definition.required']);
    assert(plan.knownConfig['form.forms.stock.1.fields.1.definition.name']);
  });

  it('excludes v4 password suffixes and credential subtrees from knownConfig', () => {
    write('old/config/auth.js', `exports.auth={default:{local:{default:{adminPw:'sentinel',smtpPass:'sentinel',
      dbPwd:'sentinel',apiKey:'sentinel',clientSecret:'sentinel',credentials:{id:'sentinel'},token:'sentinel',enabled:true}}}};`);
    const { plan, reports } = planMigration(options());
    assert.deepEqual(Object.keys(plan.knownConfig).filter(key => key.startsWith('auth.')), ['auth.default.local.default.enabled']);
    assert(plan.findings.some(f => f.code === 'SECRET_REVIEW' && f.file === 'config/auth.js'));
    assert(!JSON.stringify(reports).includes('sentinel'));
  });

  it('resolves dashboard, workspace and other keyed service lookups from the base', () => {
    write('old/index.js', `
      DashboardTypesService.get(brand,'standard');
      WorkspaceTypesService.getOne(brand,'existing-locations');
      NamedQueryService.getNamedQueryConfig(brand,'records');
      ReportsService.get(brand,'counts');
      VocabService.findRecords('people',brand,query);
      VocabService.findInExternalService('places',params);
      BrandingService.getBrand('campus');
    `);
    const missing = planMigration({ ...options(), v4Base: undefined }).plan;
    for (const code of ['MISSING_V4_DASHBOARDTYPE','MISSING_V4_WORKSPACETYPE','MISSING_V4_NAMEDQUERY',
      'MISSING_V4_REPORTS','MISSING_V4_VOCAB_QUERIES','MISSING_V4_VOCAB_EXTERNAL','BRANDING_DATA_REVIEW']) {
      assert(missing.findings.some(f => f.file === 'index.js' && f.code === code), code);
    }
    write('base/config/registry.js', `
      exports.dashboardtype={standard:{formatRules:{filterBy:{},filterWorkflowStepsBy:[]}}};
      exports.workspacetype={workspace:{name:'existing-locations',label:'L',subtitle:'S',description:'D',logo:'logo'}};
      exports.namedQuery={records:{collectionName:'record'}};
      exports.reports={counts:{name:'counts'}};
      exports.vocab={queries:{people:{querySource:'solr'}},external:{places:{method:'get'}},nonAnds:{custom:{url:'https://example.org'}}};
      exports.action={publish:{service:'publish',method:'run'}};
      exports.dashboardview={example:{}};
    `);
    const { plan } = planMigration(options());
    for (const registry of ['dashboardtype','workspacetype','namedQuery','reports','vocab.queries','vocab.external','vocab.nonAnds','action','dashboardview']) {
      const item = plan.configRegistrations.find(r => r.registry === registry)!;
      assert(item?.inherited, registry);
      assert.deepEqual(item.files, ['base/config/registry.js']);
      if (!['action','dashboardview','vocab.nonAnds'].includes(registry)) assert.equal(item.consumers.length, 1);
      if (registry === 'reports') {
        assert.equal(item.registration, 'bootstrapData');
        assert.equal(item.action, 'review');
      } else {
        // RDMP consumes the standard dashboard even without an explicit lookup.
        const created = plan.operations.some(o => o.file === item.target && o.action === 'create');
        assert.equal(created, registry === 'dashboardtype', registry);
      }
      if (registry === 'workspacetype') assert.equal(item.id, 'workspace');
      if (registry === 'namedQuery') assert.deepEqual(item.targetPath, ['namedQuery','queries','records']);
    }
  });

  it('attributes directive-only patches to each affected registry ID', () => {
    write('old/index.js', 'module.exports={};');
    write('base/config/types.js', `exports.recordtype={rdmp:{packageType:'rdmp',hooks:{onCreate:{pre:['assignPermissions']}}}};
      exports.dashboardtype={standard:{formatRules:{filterBy:{},filterWorkflowStepsBy:[],sortBy:'name'}}};`);
    write('old/config/rdmp-recordtype.js', "exports.recordtype={_delete:['rdmp.hooks.onCreate.pre']};");
    write('old/config/patch.js', "exports.dashboardtype={_delete:[['standard','formatRules','sortBy']]};");
    const { plan } = planMigration(options());
    for (const [registry, source] of [['recordtype','rdmp-recordtype'],['dashboardtype','patch']]) {
      const item = plan.configRegistrations.find(r => r.registry === registry)!;
      assert.deepEqual(item.files, ['base/config/types.js','config/' + source + '.js']);
      assert.equal(item.action, 'review');
      assert(item.reasons.includes('MERGE_DIRECTIVE'));
    }
    assert(!plan.knownConfig['recordtype.rdmp.hooks.onCreate.pre.0']);
  });

  for (const scheme of ['mongodb+srv', 'redis', 'custom.v1-protocol']) {
    it('redacts credential-bearing ' + scheme + ' connection strings regardless of key', () => {
      const url = scheme + '://user:demo-sentinel@host/db';
      write('old/config/session.js', "exports.redboxSession={mongoUrl:'" + url + "',publicUrl:'https://host:8080/path'};");
      const { plan, reports } = planMigration(options());
      assert(!plan.knownConfig['redboxSession.mongoUrl']);
      assert(plan.knownConfig['redboxSession.publicUrl']);
      assert(plan.contributions.find(c => c.subject === 'redboxSession')!.reasons.includes('SECRET_REVIEW'));
      assert(!JSON.stringify(reports).includes('demo-sentinel'));
    });
  }
  it('checks connection strings after JSON escape decoding', () => {
    write('old/config/session.json', String.raw`{"redboxSession":{"mongoUrl":"mongodb:\/\/user:demo-sentinel@host/db"}}`);
    const { plan, reports } = planMigration(options());
    assert(!plan.knownConfig['redboxSession.mongoUrl']);
    assert(plan.contributions.find(c => c.subject === 'redboxSession')!.reasons.includes('SECRET_REVIEW'));
    assert(!JSON.stringify(reports).includes('demo-sentinel'));
  });

  it('requires reviewed JSON replacements for seeded queries, reports and vocabularies', () => {
    write('old/config/queries.js', "exports.namedQuery={listRDMPRecords:{mongoQuery:{'metadata.faculty':'science'}}};");
    write('old/config/reports.js', "exports.reports={rdmpRecords:{title:'changed'}};");
    write('old/bootstrap-data/vocabularies/client.json', '{"slug":"anzsrc-toa","name":"changed"}');
    const { plan } = planMigration(options());
    for (const [registry, file] of [['namedQuery','namedqueries/listRDMPRecords.json'],['reports','reports/rdmpRecords.json']]) {
      const candidate = plan.configRegistrations.find(r => r.registry === registry)!;
      assert.equal(candidate.action, 'review');
      assert.equal(candidate.target, 'bootstrap-data/' + file);
      assert(!plan.operations.some(o => o.file === 'src/config/' + registry + '.ts'));
      assert(candidate.reasons.includes('BOOTSTRAP_SEED_COLLISION'));
      assert(plan.contributions.find(c => c.subject === registry)!.reasons.includes('BOOTSTRAP_SEED_COLLISION'));
      assert.equal(plan.operations.find(o => o.file === candidate.target)!.action, 'conflict');
    }
    assert(plan.findings.some(f => f.code === 'BOOTSTRAP_SEED_COLLISION' && f.file.endsWith('client.json')));
  });

  it('propagates offline lookup errors from v4 controls to forms and both owning registries', () => {
    write('old/legacy-form-config/draft.js', `module.exports={fields:[
      {class:'ContributorField',definition:{sourceType:'query',vocabQueryId:'absent'}},
      {class:'VocabField',definition:{sourceType:'external',provider:'places'}},
      {class:'VocabField',definition:{sourceType:'query',vocabQueryId:'people'}}
    ]};`);
    write('old/config/vocab.js', `exports.vocab={queries:{people:{querySource:'database',
      databaseQuery:{queryName:'notSeeded'},queryField:{type:'text',property:'search'}}}};`);
    const { plan } = planMigration(options());
    for (const subject of ['form','workflow','recordtype']) {
      const item = plan.contributions.find(c => c.subject === subject)!;
      for (const code of ['LOOKUP_ALIAS_UNKNOWN','external-vocab-not-configured','LOOKUP_QUERY_UNKNOWN']) {
        assert(item.reasons.includes(code), subject + ' ' + code);
      }
    }
    assert(plan.configRegistrations.find(r => r.registry === 'vocab.queries')!.reasons.includes('LOOKUP_QUERY_UNKNOWN'));
    assert.deepEqual(plan.fields.filter(f => f.form === 'draft').map(f => f.lookup?.id), ['absent','places','people']);
  });

  it('requires an inherited definition for a partial vocabulary alias', () => {
    write('old/config/vocab.js', "exports.vocab={queries:{party:{resultObjectMapping:{label:'title'}}}};");
    const item = () => planMigration(options()).plan.configRegistrations.find(r => r.registry === 'vocab.queries')!;
    assert(item().reasons.includes('MISSING_V4_DEFINITION'));
    write('base/config/vocab.js', "exports.vocab={queries:{party:{querySource:'solr',searchQuery:{searchCore:'main',baseQuery:'*:*'},queryField:{type:'text',property:'title'}}}};");
    assert.equal(item().action, 'propose');
  });

  it('resolves database vocabularies against the bundled named query definition', () => {
    write('old/config/vocab.js', "exports.vocab={queries:{rdmp:{querySource:'database',databaseQuery:{queryName:'listRDMPRecords'},queryField:{type:'text',property:'title'}}}};");
    write('old/legacy-form-config/draft.js', "module.exports={fields:[{class:'VocabField',definition:{sourceType:'query',vocabQueryId:'rdmp'}}]};");
    const reasons = () => planMigration(options()).plan.configRegistrations.find(r => r.registry === 'vocab.queries')!.reasons;
    assert.deepEqual(reasons(), ['MISSING_V4_STOCK_BASE']);
    fs.copyFileSync(file('old/config/vocab.js'), file('base/config/vocab.js'));
    assert.deepEqual(reasons(), []);
  });

  for (const key of ['key','signature','access_token','apiKey','client_secret','access%54oken','adminPw']) {
    it('redacts sensitive URL query parameter ' + key, () => {
      write('old/config/endpoint.js', "exports.appmode={endpoint:'https://host/path?q=ok&" + key + "=demo-sentinel',public:'https://host/?q=ok'};");
      const { plan, reports } = planMigration(options());
      assert(!plan.knownConfig['appmode.endpoint']);
      assert(plan.knownConfig['appmode.public']);
      assert(plan.contributions.find(c => c.file === 'config/endpoint.js' && c.subject === 'appmode')!.reasons.includes('SECRET_REVIEW'));
      assert(!JSON.stringify(reports).includes('demo-sentinel'));
    });
  }

  it('shares legacy lookup inference, including stock RVA imports and checkbox trees', () => {
    write('old/legacy-form-config/draft.js', `module.exports={fields:[
      {class:'ANDSVocab',definition:{vocabId:' missing ',options:[]}},
      {class:'VocabField',definition:{vocabId:'anzsrc-2020-for'}},
      {class:'TreeSelector',definition:{vocabId:'ignored',vocabRef:'anzsrc-2020-seo'}},
      {class:'VocabField',definition:{options:[],vocabId:'ignored'}},
      {class:'VocabField',definition:{sourceType:' NamedQuery ',queryId:' people '}}
    ]};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.fields.filter(f => f.form === 'draft').map(f => f.lookup?.id),
      ['missing','anzsrc-2020-for','anzsrc-2020-seo',undefined,'people']);
    const unknown = plan.findings.filter(f => f.code === 'VOCAB_UNKNOWN');
    assert(unknown.length && unknown.every(f => JSON.stringify(f).includes('missing')));
    for (const subject of ['form','workflow','recordtype']) {
      assert(plan.contributions.find(c => c.subject === subject)!.reasons.includes('VOCAB_UNKNOWN'));
    }
    write('old/config/vocab.js', 'exports.vocab={bootstrapRvaImports:false};');
    assert(planMigration(options()).plan.findings.some(f => f.code === 'VOCAB_UNKNOWN' && JSON.stringify(f).includes('anzsrc-2020-for')));
  });

  it('requires the Solr base query and retains the inherited result mapping for a partial alias', () => {
    write('old/legacy-form-config/draft.js', "module.exports={fields:[{class:'VocabField',definition:{queryId:'party'}}]};");
    write('old/config/vocab.js', "exports.vocab={queries:{party:{querySource:'solr',searchQuery:{searchCore:'main'},queryField:{type:'text',property:'title'}}}};");
    const { plan } = planMigration(options());
    for (const subject of ['form','workflow','recordtype','vocab']) {
      assert(plan.contributions.find(c => c.subject === subject)!.reasons.includes('MISSING_V4_DEFINITION'), subject);
    }
    write('base/config/vocab.js', "exports.vocab={queries:{party:{searchQuery:{baseQuery:'type:party'},resultObjectMapping:{name:'fullName'}}}};");
    const merged = planMigration(options()).plan;
    assert(merged.knownConfig['vocab.queries.party.resultObjectMapping.name']);
    assert.equal(merged.configRegistrations.find(r => r.registry === 'vocab.queries')!.action, 'propose');
  });

  for (const header of ['Authorization','proxy-authorization','COOKIE','Set-Cookie','X-API-Key']) {
    it('omits credentials under ' + header + ' from known config', () => {
      write('old/config/client.js', "exports.appmode={client:{headers:{'" + header + "':'Bearer demo-sentinel',Accept:'application/json'}}};");
      const { plan, reports } = planMigration(options());
      assert(plan.contributions.find(c => c.file === 'config/client.js' && c.subject === 'appmode')!.reasons.includes('SECRET_REVIEW'));
      assert(!plan.knownConfig['appmode.client.headers.' + header]);
      assert(plan.knownConfig['appmode.client.headers.Accept']);
      assert(!JSON.stringify(reports).includes('demo-sentinel'));
    });
  }

  for (const phase of ['pre', 'post', 'postSync']) {
    it('requires the inherited function for a partial ' + phase + ' hook and validates the effective phase', () => {
      write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{packageType:'rdmp',hooks:{
        onCreate:{${phase}:[{options:{emailProperty:'changed'}}]}}}};`);
      const reasons = () => planMigration(options()).plan.contributions.find(c => c.subject === 'recordtype')!.reasons;
      assert(reasons().includes('MISSING_V4_DEFINITION'));
      const fn = 'sails.services.rdmpservice.assignPermissions';
      write('base/config/hooks.js', `exports.recordtype={rdmp:{hooks:{onCreate:{${phase}:[{function:'${fn}'}]}}}};`);
      assert(!reasons().includes('MISSING_V4_DEFINITION'));
      write('base/config/hooks.js', `exports.recordtype={rdmp:{hooks:{onCreate:{${phase}:[
        {id:'same',function:'${fn}'},{id:'same',function:'${fn}'}]}}}};`);
      assert(reasons().includes('MISSING_V4_DEFINITION'));
    });
  }

  it('requires nonblank functions in flat and wrapped hook entries', () => {
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{packageType:'rdmp',hooks:[
      {function:' '},{triggerConfiguration:{options:{}}},{function:'sails.services.rdmpservice.assignPermissions'}]}};`);
    const { plan } = planMigration(options());
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_V4_DEFINITION' && f.scope?.[2] === 'hooks')
      .map(f => f.subject), ['recordtype.rdmp.hooks.0','recordtype.rdmp.hooks.1']);
  });

  it('checks both name and fnName for each merged Agenda index', () => {
    const job = "{name:'test',fnName:'agendaqueueservice.sampleFunctionToDemonstrateHowToDefineAJobFunction'}";
    write('old/config/agendaQueue.js', "exports.agendaQueue={jobs:[{options:{concurrency:4}}]};");
    const item = () => planMigration(options()).plan.contributions.find(c => c.subject === 'agendaQueue')!;
    assert(item().reasons.includes('MISSING_V4_DEFINITION'));
    write('base/config/jobs.js', 'exports.agendaQueue={jobs:[' + job + ']};');
    assert.equal(item().action, 'propose');
    for (const partial of ["{name:'unnamed'}", "{fnName:'service.method'}", "{name:' ',fnName:'service.method'}"]) {
      write('old/config/agendaQueue.js', 'exports.agendaQueue={jobs:[{},' + partial + ']};');
      assert(item().reasons.includes('MISSING_V4_DEFINITION'));
    }
  });

  it('checks typed array entries beyond hooks and jobs and retains complete inherited keys', () => {
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{packageType:'rdmp',
      relatedTo:[{recordType:'rdmp'}],searchFilters:[{alwaysActive:true}]}};`);
    write('old/config/reports.js', "exports.reports={report:{columns:[{label:'Title'}]}};");
    const missing = () => planMigration(options()).plan.findings.filter(f => f.code === 'MISSING_V4_DEFINITION').map(f => f.subject);
    const absent = missing();
    for (const path of ['recordtype.rdmp.relatedTo.0','recordtype.rdmp.searchFilters.0','reports.report.columns.0']) {
      assert(absent.includes(path), path);
    }
    write('base/config/types.js', `exports.recordtype={rdmp:{relatedTo:[{foreignField:'metadata.oid'}],
      searchFilters:[{name:'title',title:'Title',type:'facet',typeLabel:null}]}};
      exports.reports={report:{columns:[{property:'title'}]}};`);
    assert(!missing().some(path => absent.includes(path) && path?.endsWith('.0') && !path.startsWith('workflow.')));
  });

  it('checks nested replacement fields without borrowing a class from the replaced array', () => {
    write('base/config/defaults.js', "exports.form={forms:{draft:{fields:[{class:'Container',definition:{fields:[{class:'TextField'}]}}]}}};");
    write('old/legacy-form-config/draft.js', "module.exports={fields:[{class:'Container',definition:{fields:[{definition:{required:true}}]}}]};");
    const { plan } = planMigration(options());
    assert(plan.contributions.find(c => c.subject === 'form')!.reasons.includes('MISSING_V4_DEFINITION'));
    assert(plan.findings.some(f => f.subject === 'form.forms.draft.fields.0.definition.fields.0'));
    assert(plan.findings.some(f => f.code === 'MISSING_V4_DEFINITION' && f.subject === 'draft' && f.scope?.[0] === 'workflow'));
  });

  it('requires original permission options even when the patch repeats the complete hook function', () => {
    write('old/index.js', 'module.exports={};');
    const fn = 'sails.services.rdmpservice.assignPermissions';
    write('old/config/rdmp-recordtype.js', `exports.recordtype={rdmp:{packageType:'rdmp',hooks:{onCreate:{pre:[
      {function:'${fn}',options:{emailProperty:'institutionalEmail'}}]}}}};`);
    const check = (plan: ReturnType<typeof planMigration>['plan']) => {
      assert(plan.contributions.find(c => c.subject === 'recordtype')!.reasons.includes('MISSING_V4_ARRAY_BASE'));
      const item = plan.configRegistrations.find(r => r.registry === 'recordtype' && r.id === 'rdmp')!;
      assert.equal(item.action, 'review');
      assert(item.reasons.includes('MISSING_V4_ARRAY_BASE'));
    };
    check(planMigration({ ...options(), v4Base: undefined }).plan);
    write('base/config/types.js', "exports.recordtype={rdmp:{packageType:'rdmp'}};");
    assert(!planMigration(options()).plan.findings.some(f => f.code === 'MISSING_V4_ARRAY_BASE'));
    write('base/config/types.js', `exports.recordtype={rdmp:{packageType:'rdmp',hooks:{onCreate:{pre:[
      {function:'${fn}',options:{emailProperty:'email',recordCreatorPermissions:'view&edit'}},
      {function:'${fn}',options:{emailProperty:'other'}}]},onUpdate:{pre:[{function:'${fn}'}]}}}};`);
    const merged = planMigration(options()).plan;
    const prefix = 'recordtype.rdmp.hooks.';
    assert(!merged.findings.some(f => f.code === 'MISSING_V4_ARRAY_BASE' && f.scope?.[0] === 'recordtype'));
    assert(merged.knownConfig[prefix + 'onCreate.pre.0.options.recordCreatorPermissions']);
    assert(merged.knownConfig[prefix + 'onCreate.pre.1.function']);
    assert(merged.knownConfig[prefix + 'onUpdate.pre.0.function']);
    write('old/Dockerfile', 'FROM example/redbox-portal:4.6.2');
    check(planMigration(options()).plan);
  });

  it('distinguishes customer-only IDs and replacement fields from potentially inherited arrays', () => {
    write('old/config/rdmp-recordtype.js', `exports.recordtype={client:{packageType:'client',hooks:{onCreate:{pre:[
      {function:'sails.services.rdmpservice.assignPermissions'}]}}}};`);
    write('old/config/jobs.js', "exports.agendaQueue={jobs:[{name:'job',fnName:'solrsearchservice.solrAddOrUpdate'}]};");
    write('old/config/dashboard.js', "exports.dashboardtype={standard:{formatRules:{filterWorkflowStepsBy:['draft']}}};");
    const { plan } = planMigration({ ...options(), v4Base: undefined });
    const affected = plan.findings.filter(f => f.code === 'MISSING_V4_ARRAY_BASE').map(f => f.scope?.[0]);
    assert(affected.includes('agendaQueue') && affected.includes('dashboardtype'));
    assert(!affected.includes('recordtype') && !affected.includes('form'));
    write('old/Dockerfile', 'FROM example/redbox-portal:4.5.0');
    assert(planMigration({ ...options(), v4Base: undefined }).plan.findings.some(f =>
      f.code === 'MISSING_V4_ARRAY_BASE' && f.scope?.[0] === 'recordtype'));
  });

  it('distinguishes stock attachment arrays from customer form IDs containing dots', () => {
    write('old/config/form.js', `exports.form={forms:{
      'client-1.0-review':{attachmentFields:['licences_agreements'],fields:[{class:'FileUpload',definition:{name:'licences_agreements'}}]},
      'default-1.0-draft':{attachmentFields:['licences_agreements'],fields:[]}
    }};`);
    const missing = (v4Base?: string) => planMigration({ ...options(), v4Base }).plan.findings
      .filter(f => f.code === 'MISSING_V4_ARRAY_BASE' && f.scope?.[0] === 'form').map(f => f.scope);
    assert.deepEqual(missing(), [['form','forms','default-1.0-draft','attachmentFields']]);
    write('base/config/form.js', "exports.form={forms:{'default-1.0-draft':{attachmentFields:['old'],fields:[]}}};");
    assert.deepEqual(missing(file('base')), []);
  });

  it('treats new stages and hook phases on existing record types as additions', () => {
    write('old/config/rdmp-workflow.js', `exports.workflow={party:{review:{config:{form:'generated-view-only',
      workflow:{stage:'review',stageLabel:'Review'},authorization:{viewRoles:['Admin'],editRoles:['Admin']}}}}};`);
    write('old/config/rdmp-recordtype.js', `exports.recordtype={party:{hooks:{onCreate:{post:[
      {function:'sails.services.emailservice.sendRecordNotification'}]}}}};`);
    write('base/config/types.js', `exports.recordtype={party:{packageType:'party',hooks:{onCreate:{pre:[]}}}};
      exports.workflow={party:{draft:{starting:true,config:{form:'generated-view-only',workflow:{stage:'draft',stageLabel:'Draft'},
        authorization:{viewRoles:[],editRoles:[]}}}}};`);
    for (const v4Base of [undefined, file('base')]) {
      const { plan } = planMigration({ ...options(), v4Base });
      assert(!plan.findings.some(f => f.code === 'MISSING_V4_ARRAY_BASE'));
    }
  });

  it('retains inherited stock form metadata, providers and workflow associations after fields replacement', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', `exports.form={forms:{'default-1.0-draft':{fields:[
      {class:'RelatedFileUpload',definition:{name:'licences_agreements'}}]}}};`);
    const id = 'default-1.0-draft';
    for (const v4Base of [undefined, file('base')]) {
      const { plan } = planMigration({ ...options(), v4Base });
      const item = plan.contributions.find(c => c.subject === 'form')!;
      assert.equal(item.action, 'review');
      assert(item.reasons.includes('MISSING_V4_STOCK_BASE'));
    }
    write('base/config/form.js', "exports.form={forms:{'default-1.0-draft':require('../form-config/draft')}};");
    write('base/form-config/draft.js', `module.exports={type:'rdmp',skipValidationOnSave:false,
      messages:{saving:['Saving']},attachmentFields:['licences_agreements'],fields:[{class:'TextField',definition:{name:'old'}}]};`);
    write('base/config/workflow.js', `exports.workflow={rdmp:{draft:{config:{form:'${id}'}}},
      consolidated:{draft:{config:{form:'${id}'}}}};`);
    write('old/config/rdmp-workflow.js', 'exports.workflow={};');
    const { plan } = planMigration(options());
    const registration = plan.registrations.find(r => r.id === id)!;
    assert.deepEqual(registration.files, ['base/form-config/draft.js','config/form.js']);
    assert(registration.dependencies.includes('base/form-config/draft.js'));
    assert.deepEqual(registration.steps.sort(), ['consolidated.draft.config','rdmp.draft.config']);
    assert.deepEqual(plan.fields.filter(f => f.form === id).map(f => f.path), ['licences_agreements']);
    for (const key of ['type','skipValidationOnSave','messages.saving.0','attachmentFields.0']) {
      assert(plan.knownConfig['form.forms.' + id + '.' + key], key);
    }
    assert(!plan.contributions.find(c => c.subject === 'form')!.reasons.includes('MISSING_V4_STOCK_BASE'));
  });

  it('scopes stock evidence to the patched ID and exempts declared whole-definition replacements', () => {
    write('old/index.js', 'module.exports={};');
    write('old/config/form.js', "exports.form={forms:{client:{fields:[]}}};");
    write('old/config/rdmp-workflow.js', 'exports.workflow={};');
    write('old/config/rdmp-recordtype.js', "exports.recordtype={rdmp:{packageType:'rdmp'},client:{packageType:'client'}};");
    write('old/config/vocab.js', "exports.vocab={queries:{party:{resultObjectMapping:{label:'name'}}}};");
    const read = () => planMigration({ ...options(), v4Base: undefined }).plan;
    const plan = read();
    assert.deepEqual(plan.findings.filter(f => f.code === 'MISSING_V4_STOCK_BASE').map(f => f.scope),
      [['recordtype','rdmp'],['vocab','queries','party']]);
    assert(!plan.configRegistrations.find(c => c.id === 'client')!.reasons.includes('MISSING_V4_STOCK_BASE'));
    write('old/config/rdmp-recordtype.js', "exports.recordtype={_dontMerge:['rdmp'],rdmp:{packageType:'rdmp'}};");
    const reasons = read().contributions.find(c => c.subject === 'recordtype')!.reasons;
    assert(!reasons.includes('MISSING_V4_STOCK_BASE'));
    assert(reasons.includes('MERGE_DIRECTIVE'));
  });
});
