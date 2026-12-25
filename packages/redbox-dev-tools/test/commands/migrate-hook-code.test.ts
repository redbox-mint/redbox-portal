import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sinon from 'sinon';
import { spawnSync } from 'node:child_process';
import { apply, reviewed } from '../../src/hook-migration/apply';
import { verify } from '../../src/hook-migration/verify';
import { verifyConfig } from '../../src/hook-migration/convert';
import { withProviders } from '../../src/hook-migration/registrations';
import { json, publish, readJson } from '../../src/hook-migration/files';
import { planMigration } from '../../src/hook-migration/plan';
import { generateHookArchetype } from '../../src/templates/hook-archetype';

describe('migrate-hook code and lifecycle', function () {
  this.timeout(120000);
  let root: string;
  const file = (name: string) => path.join(root, name);
  const saved = () => file('review/plan.json');
  function write(name: string, source: string) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), source);
  }
  function plan() {
    const result = planMigration({ from: file('old'), to: file('new'), out: file('review'), v4Base: file('base') });
    publish(result.plan.out, result.reports);
    return result.plan;
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-'));
    fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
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

  it('reports source lines and refuses dynamic bodies, secrets and ambiguous build pairs', async () => {
    write(
      'old/typescript/api/services/Local.ts',
      'export default {\n run(x) {return x.findOne().exec().toPromise()} };'
    );
    write('old/api/services/Local.js', 'module.exports={run(){return 1}}');
    write('old/api/services/Other.js', "module.exports={key(){return 'private-value'}}");
    const { findings } = plan();
    assert(findings.some(f => f.code === 'CODE_COLLISION'));
    assert(findings.some(f => f.code === 'CODE_PORT_REQUIRED'));
    fs.unlinkSync(file('old/api/services/Local.js'));
    const next = plan();
    for (const key of ['STRICT_PARAMETER_REVIEW', 'WATERLINE_REVIEW', 'RXJS_PROMISE_REVIEW'])
      assert(next.findings.some(f => f.line === 2 && f.code === key));
    assert(!json(next).includes('private-value'));
    await assert.rejects(apply(saved(), false, false), /CODE_PORT_REQUIRED/);
  });

  it('resolves JS specifiers to typed modules once and protects edits on rerun', async () => {
    write('old/typescript/lib/double.ts', 'export default (n: number) => n * 2;');
    write(
      'old/typescript/api/services/Local.ts',
      "import double from '../../lib/double.js'; export default { run(n: number) {return double(n)} };"
    );
    write('old/api/services/Ready.js', 'module.exports={ready(){return true}}');
    const result = plan();
    assert.equal(result.providers.length, 3);
    await apply(saved(), false, false);
    assert.deepEqual(await apply(saved(), false, false), []);
    assert.match(fs.readFileSync(file('new/src/api/services/Local.ts'), 'utf8'), /lib\/double/);
    write('new/src/lib/double.ts', '// human');
    plan();
    await assert.rejects(apply(saved(), false, false), /EDITED_OUTPUT/);
    assert.equal(fs.readFileSync(file('new/src/lib/double.ts'), 'utf8'), '// human');
  });

  it('blocks a self-wait, unknown companion or dynamic dependency even with a reviewed port', async () => {
    write('new/src/ports/init.ts', 'export default async () => true;');
    for (const arg of ["'hook:client:loaded'", "'hook:other:loaded'", 'sails.config.events']) {
      write('old/index.js', 'module.exports=function(sails){return {initialize(done){sails.after(' + arg + ',done)}}}');
      const { id, evidence } = plan().contributions.find(c => c.subject === 'initialize')!;
      write(
        'review/decisions.json',
        json({ version: 1, decisions: [{ id, evidence, choice: { action: 'manual', target: 'src/ports/init.ts' } }] })
      );
      assert(plan().findings.some(f => f.code === 'UNSUPPORTED_ENTRY'));
      await assert.rejects(apply(saved(), false, false), /UNSUPPORTED_ENTRY/);
    }
  });

  it('requires real service exports and rejects unresolved nested triggers and jobs', async () => {
    write('old/api/services/LocalService.js', 'module.exports={run(){return 42}};');
    for (const [key, code] of [
      ['function', 'MISSING_TRIGGER'],
      ['fnName', 'MISSING_JOB'],
    ]) {
      write('old/config/extra.js', 'exports.record={triggerConfiguration:{' + key + ":'localservice.absent'}};");
      assert(plan().findings.some(f => f.code === code));
      await assert.rejects(apply(saved(), false, false), new RegExp(code));
    }
    write('old/config/extra.js', "exports.record={triggerConfiguration:{function:'sails.services.localservice.run'}};");
    const result = plan();
    assert(!result.findings.some(f => f.code === 'MISSING_TRIGGER'));
    const service = {
      run() {
        return 42;
      },
    };
    const hook = { registerRedboxServices: () => ({ LocalService: service }), ServiceExports: { LocalService: {} } };
    assert.throws(
      () =>
        withProviders(require('@researchdatabox/redbox-core'), result.providers, hook, {
          sails: { hasServices: true },
        }),
      /PROVIDER_MISMATCH/
    );
  });

  it('checks real loader exports, policy outcomes, both route types, bootstrap and delayed initialization', async () => {
    const core = require('@researchdatabox/redbox-core');
    const { mergeContractApiPolicies } = require('@researchdatabox/redbox-core/dist/config/policies.config');
    const route = { method: 'get', path: '/api/client', controller: 'webservice/ClientController', action: 'read' };
    const chain = mergeContractApiPolicies({}, [route])[route.controller].read;
    write(
      'old/config/routes.js',
      'exports.routes=' +
        json({
          'get /client.json': { controller: 'LocalController', action: 'read', skipAssets: false },
          'get /api/client': { controller: route.controller, action: route.action },
        }) +
        ';exports.policies=' +
        json({ LocalController: { read: ['clientOnly'] }, [route.controller]: { read: chain } })
    );
    write(
      'old/index.js',
      "module.exports=function(sails){return {initialize(done){sails.after(['hook:orm:loaded'],done)}}}"
    );
    const ports: Record<string, string> = {
      'api/controllers/LocalController.js':
        "export default {read(req:any,res:any){return res.status(200).send('allowed')}};",
      'api/controllers/webservice/ClientController.js': 'export default {read(){return 200}};',
      'api/policies/clientOnly.js':
        "export default (req:any,res:any,next:any)=>req.headers['x-client']==='yes' ? next() : res.status(403).send('denied');",
      'api/bootstrap.js': 'export default async () => true;',
      'index.js': 'export default async (sails:any) => {sails.ready = true};',
    };
    write('old/typescript/api/services/LocalService.ts', 'export default { run(){return 42} };');
    for (const [name, source] of Object.entries(ports)) {
      if (name !== 'index.js') write('old/' + name, 'module.exports = function legacy(){};');
      write('new/src/ports/' + path.basename(name, '.js') + '.ts', source);
    }
    write(
      'old/api/controllers/LocalController.js',
      "require('../services/LocalService.js'); module.exports={read(){return 200}};"
    );
    const initial = plan();
    assert(!initial.findings.some(f => f.code === 'UNRESOLVED_IMPORT'));
    assert.equal(initial.providers.filter(p => p.name === 'LocalService').length, 1);
    write(
      'review/decisions.json',
      json({
        version: 1,
        decisions: Object.keys(ports).map(name => {
          const { id, evidence } = initial.contributions.find(
            c => c.file === name && (name !== 'index.js' || c.subject === 'initialize')
          )!;
          return {
            id,
            evidence,
            choice: { action: 'manual', target: 'src/ports/' + path.basename(name, '.js') + '.ts' },
          };
        }),
      })
    );
    const result = plan();
    await apply(saved(), false, false);
    const deps = 'new/node_modules/@researchdatabox/';
    const coreManifest = require.resolve('@researchdatabox/redbox-core/package.json');
    write(deps + 'redbox-core/package.json', json({ ...readJson(coreManifest), version: '5.1.2' }));
    fs.symlinkSync(path.join(path.dirname(coreManifest), 'dist'), file(deps + 'redbox-core/dist'), 'dir');
    fs.symlinkSync(path.resolve(__dirname, '../..'), file(deps + 'redbox-dev-tools'), 'dir');
    fs.symlinkSync(
      path.dirname(path.dirname(require.resolve('@types/node/package.json'))),
      file('new/node_modules/@types'),
      'dir'
    );
    const build = spawnSync('npm', ['run', 'compile'], { cwd: file('new'), encoding: 'utf8', timeout: 60000 });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    const hook = require(file('new/dist/index.js'));
    const pkg = readJson(file('new/package.json'));
    const registry = withProviders(core, result.providers, hook, pkg);
    assert.deepEqual(hook.registerHookApiRoutes(), [route]);
    const badRoute = hook.registerRedboxConfig();
    const original = badRoute.routes['get /client.json'];
    const reviewOfRoute = reviewed(saved()).review;
    for (const patch of [{ action: 'missing' }, { skipAssets: true }, { csrf: false }]) {
      const routes = { ...badRoute.routes, 'get /client.json': { ...original, ...patch } };
      assert.throws(
        () => verifyConfig(registry, reviewOfRoute, { ...badRoute, routes }),
        /UNRESOLVED_ROUTE|ROUTE_OPTIONS_REVIEW/
      );
    }
    const policies = { ...badRoute.policies, [route.controller]: { read: ['clientOnly'] } };
    assert.throws(() => verifyConfig(registry, reviewOfRoute, { ...badRoute, policies }), /CONTRACT_POLICY_REVIEW/);
    assert.equal(await hook.registerRedboxBootstrap()(), true);
    for (const loaded of [false, true]) {
      const sails = new (require('sails').Sails)();
      if (loaded) sails.emit('hook:orm:loaded');
      const pending = hook(sails).initialize();
      await new Promise(resolve => setImmediate(resolve));
      if (!loaded) {
        assert(!sails.ready);
        sails.emit('hook:orm:loaded');
      }
      await pending;
      assert(sails.ready);
    }
    write('portal/package.json', json({ dependencies: { '@org/client': '1.0.0' } }));
    for (const dir of ['node_modules/@org', 'api/policies', 'api/services', 'api/controllers/webservice'])
      fs.mkdirSync(file('portal/' + dir), { recursive: true });
    fs.symlinkSync(file('new'), file('portal/node_modules/@org/client'), 'dir');
    const loader = require('@researchdatabox/redbox-core/dist/loader');
    const found = await loader.findAndRegisterHooks(file('portal'));
    await loader.generateServiceShims(file('portal/api/services'), found.hookServices);
    await loader.generatePolicyShims(file('portal/api/policies'), found.hookPolicies);
    assert.equal(require(file('portal/api/services/LocalService.js')).run(), 42);
    await loader.generateControllerShims(
      file('portal/api/controllers'),
      found.hookControllers,
      found.hookWebserviceControllers
    );
    assert.equal(require(file('portal/api/controllers/webservice/ClientController.js')).read(), 200);
    // Mount only the migrated shims. Exercise Sails' actual policy binding
    // and router without a listening socket, database or portal bootstrap.
    for (const name of ['controllers/LocalController', 'policies/clientOnly']) {
      write(
        'app/api/' + name + '.js',
        'module.exports = require(' + JSON.stringify(file('portal/api/' + name + '.js')) + ');'
      );
    }
    const app = new (require('sails').Sails)();
    const config = hook.registerRedboxConfig();
    await new Promise<void>((resolve, reject) =>
      app.load(
        {
          appPath: file('app'),
          globals: false,
          log: { level: 'silent' },
          hooks: { grunt: false, orm: false, sockets: false, pubsub: false, views: false, userhooks: false },
          routes: { 'get /client.json': config.routes['get /client.json'] },
          policies: { LocalController: config.policies.LocalController },
        },
        (error: Error) => (error ? reject(error) : resolve())
      )
    );
    try {
      for (const allowed of [true, false]) {
        const status = await new Promise<number>((resolve, reject) =>
          app.request(
            {
              url: '/client.json',
              method: 'get',
              headers: { 'x-client': allowed ? 'yes' : 'no' },
            },
            (err: any, res: any) => (err && !err.status ? reject(err) : resolve(err?.status ?? res.statusCode))
          )
        );
        assert.equal(status, allowed ? 200 : 403);
      }
    } finally {
      await new Promise(resolve => app.lower(resolve));
    }
    const { review } = reviewed(saved());
    for (const key of ['fnName', 'function']) {
      const config = { recordtype: { rdmp: { hooks: { triggerConfiguration: { [key]: 'localservice.absent' } } } } };
      assert.throws(() => verifyConfig(registry, review, config), /MISSING_JOB|MISSING_TRIGGER/);
    }
    await verify(saved(), false, false);
    hook.registerRedboxServices = () => {
      throw Error('registration failed');
    };
    assert.throws(() => withProviders(core, result.providers, hook, pkg), /registration failed/);
    write('new/src/ports/clientOnly.ts', '// edited');
    await assert.rejects(apply(saved(), false, false), /STALE_RESULT/);
  });
});
