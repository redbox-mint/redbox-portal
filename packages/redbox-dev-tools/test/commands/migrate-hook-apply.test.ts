import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sinon from 'sinon';
import { apply, reviewed } from '../../src/hook-migration/apply';
import { hash, inventory, json, publish, readJson } from '../../src/hook-migration/files';
import { planMigration } from '../../src/hook-migration/plan';
import { commitChanges, lockPath } from '../../src/hook-migration/transaction';
import { generateHookArchetype } from '../../src/templates/hook-archetype';

describe('migrate-hook publication', function () {
  this.timeout(60000);
  let root: string;
  const file = (name: string) => path.join(root, name);
  const planFile = () => file('review/plan.json');
  const options = () => ({ from: file('old'), to: file('new'), out: file('review'), v4Base: file('base') });
  function plan() {
    const result = planMigration(options());
    publish(result.plan.out, result.reports);
    return result.plan;
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-'));
    fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
    // The workspace core has a release placeholder. Model an installed release.
    sinon.stub(require('../../src/hook-migration/discovery'), 'registryVersion').value('5.1.2');
    generateHookArchetype({
      cwd: file('new'),
      packageName: '@org/client',
      hookName: 'client',
      coreVersion: '5.1.2',
      recordStarter: true,
    });
  });
  afterEach(() => {
    sinon.restore();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('links transitions, removes examples, repeats unchanged and protects edited output', async () => {
    const before = inventory(file('old'));
    const reviewedPlan = plan();
    assert.deepEqual(
      reviewedPlan.findings
        .map(f => f.code)
        .filter(code => !['POLICY_CHOICE', 'FORM_RETAINED', 'MERGE_DIRECTIVE'].includes(code)),
      []
    );
    assert((await apply(planFile(), false, false)).includes('src/form-config/review.ts'));
    const read = (name: string) => fs.readFileSync(file(name), 'utf8');
    assert.match(read('new/src/form-config/review.ts'), /"submit-review":[\s\S]*"Researcher"/);
    assert.match(read('new/src/config/appmode.ts'), /"new"/);
    assert.doesNotMatch(read('new/src/config/appmode.ts'), /obsolete|two/);
    assert.doesNotMatch(read('new/src/index.ts'), /Example|status/);
    assert.equal(fs.existsSync(file('new/src/api/services/ExampleService.ts')), false);
    assert.equal(readJson(file('new/package.json')).sails.hookName, 'client');
    assert.equal(readJson(file('review/summary.json')).forms[0].fields[0].bindings[0].dataModel[0], 'title');
    assert.equal(fs.statSync(file('review/manifest.json')).mode & 0o777, 0o600);
    const after = inventory(file('new'));
    assert.deepEqual(await apply(planFile(), false, false), []);
    plan();
    assert.deepEqual(await apply(planFile(), false, false), []);
    assert.deepEqual(inventory(file('new')), after);
    assert.deepEqual(inventory(file('old')), before);
    fs.appendFileSync(file('new/src/config/appmode.ts'), '// human');
    fs.unlinkSync(file('old/config/settings.js'));
    assert(plan().findings.some(f => f.code === 'EDITED_OUTPUT'));
    await assert.rejects(apply(planFile(), false, false), /EDITED_OUTPUT/);
    assert.match(read('new/src/config/appmode.ts'), /human/);
  });

  it('only removes a manifest-owned obsolete file with matching contents', async () => {
    plan();
    await apply(planFile(), false, false);
    fs.unlinkSync(file('old/config/settings.js'));
    assert.equal(plan().operations.find(o => o.file === 'src/config/appmode.ts')?.action, 'remove');
    await apply(planFile(), false, false);
    assert(!fs.existsSync(file('new/src/config/appmode.ts')));
    assert(fs.existsSync(file('new/src/config/workflow.ts')));
  });

  it('applies a reviewed drop to an unused inherited form and keeps the registry consistent', async () => {
    fs.writeFileSync(
      file('base/config/retired.js'),
      "exports.form={forms:{retired:{fields:[{class:'TextField',definition:{name:'retired'}}]}}};"
    );
    const { id, evidence } = plan().retention.find(r => r.form === 'retired')!;
    await apply(planFile(), false, false);
    assert(fs.existsSync(file('new/src/form-config/retired.ts')));
    fs.writeFileSync(
      file('review/decisions.json'),
      json({
        version: 1,
        decisions: [{ id, evidence, choice: { action: 'drop-form', reason: 'The standalone workflow was retired' } }],
      })
    );
    plan();
    await apply(planFile(), false, false);
    assert(!fs.existsSync(file('new/src/form-config/retired.ts')));
    assert.doesNotMatch(fs.readFileSync(file('new/src/form-config/index.ts'), 'utf8'), /retired/);
  });

  it('permits an explicitly scoped dry run when unrelated assets are pending', async () => {
    fs.mkdirSync(file('old/assets'));
    fs.writeFileSync(file('old/assets/image.png'), 'asset');
    plan();
    const before = inventory(file('new'));
    await assert.rejects(apply(planFile(), false, false), /UNSUPPORTED_ASSETS/);
    assert((await apply(planFile(), true, true)).length > 0);
    assert.deepEqual(inventory(file('new')), before);
    assert(!fs.existsSync(file('review/manifest.json')));
  });

  it('rejects changes to plans, sources, overrides, locks and unsafe destinations', async () => {
    const saved = plan();
    fs.writeFileSync(planFile(), json({ ...saved, findings: [] }));
    assert.throws(() => reviewed(planFile()), /edited/);
    plan();
    fs.appendFileSync(file('old/config/form.js'), '\n');
    assert.throws(() => reviewed(planFile()), /Stale/);
    plan();
    fs.mkdirSync(file('review/overrides'));
    fs.writeFileSync(file('review/overrides/draft.json'), '{"version":1}');
    assert.throws(() => reviewed(planFile()), /Stale/);
    plan();
    fs.writeFileSync(lockPath(file('new')), 'another process');
    await assert.rejects(apply(planFile(), false, false), /EEXIST/);
    fs.unlinkSync(lockPath(file('new')));
    fs.symlinkSync(file('old/index.js'), file('new/src/config/workflow.ts'));
    plan();
    await assert.rejects(apply(planFile(), false, false), /UNSAFE_DESTINATION/);
  });

  it('rolls back completed writes with their modes if later publication fails', () => {
    const out = file('review'),
      to = file('new');
    fs.mkdirSync(out);
    fs.chmodSync(file('new/src/index.ts'), 0o755);
    const before = inventory(to);
    const copy = fs.copyFileSync;
    sinon.stub(require('node:fs') as typeof fs, 'copyFileSync').callsFake((source, target, flags) => {
      if (target === file('new/src/config/failed.ts')) throw Error('injected write failure');
      copy(source, target, flags);
    });
    assert.throws(
      () =>
        commitChanges(to, out, [
          {
            file: 'src/index.ts',
            before: hash(fs.readFileSync(file('new/src/index.ts'))),
            after: 'replacement',
            mode: 0o755,
          },
          { file: 'src/config/failed.ts', after: 'fail', mode: 0o644 },
        ]),
      /injected/
    );
    assert.deepEqual(inventory(to), before);
    assert.deepEqual(fs.readdirSync(out), []);
  });

  it('blocks dynamic patches and does not execute legacy code', async () => {
    const entry = fs.readFileSync(file('old/index.js'));
    fs.appendFileSync(file('old/index.js'), "sails.config.form.forms[id].fields.push(extra); throw Error('legacy');");
    plan();
    await assert.rejects(apply(planFile(), false, false), /FORM_TARGET_UNKNOWN/);
    assert(!fs.existsSync(file('review/manifest.json')));
    // A developer resolves the target explicitly in a disposable legacy snapshot.
    fs.writeFileSync(file('old/index.js'), entry);
    const oldForms = file('old/config/form.js');
    const input = fs.readFileSync(oldForms, 'utf8');
    fs.writeFileSync(
      oldForms,
      input.replace(/fields:\s*\[title\]/, "fields:[title,{class:'TextField',definition:{name:'extra'}}]")
    );
    plan();
    await apply(planFile(), false, false);
    const forms = readJson(file('review/summary.json')).forms;
    assert.deepEqual(forms.find((f: { id: string }) => f.id === 'review').fields[1].bindings[0].dataModel, ['extra']);
  });
});
