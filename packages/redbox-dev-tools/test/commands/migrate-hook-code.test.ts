import { resolveLocal } from '../../src/hook-migration/local-module';
import * as ts from 'typescript';
import { credentialInCode, publicMethods } from '../../src/hook-migration/port-checks';
import { verifyServiceRuntime } from '../../src/hook-migration/service-runtime';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sinon from 'sinon';
import { spawnSync } from 'node:child_process';
import { apply, reviewed } from '../../src/hook-migration/apply';
import { verify, verifyPackage } from '../../src/hook-migration/verify';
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

  it('resolves directory helpers while reserving registry index files', async () => {
    write('old/typescript/lib/math/index.ts', 'export default (n:number)=>n*2;');
    write(
      'old/typescript/api/services/Local.ts',
      "import double from '../../lib/math'; export default {run(n:number){return double(n)}};"
    );
    plan();
    await apply(saved(), false, false);
    assert(fs.existsSync(file('new/src/lib/math/index.ts')));
    write('old/api/services/index.js', 'module.exports={run(){return true}}');
    assert.match(json(plan()), /CODE_COLLISION/);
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
    write('old/config/extra.js', "exports.record={triggerConfiguration:{function:'localservice.run'}};");
    assert(plan().findings.some(f => f.code === 'MISSING_TRIGGER'));
    write('old/config/extra.js', "exports.record={triggerConfiguration:{function:'LocalService.run'}};");
    assert(!plan().findings.some(f => f.code === 'MISSING_TRIGGER'));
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

  function reviewPorts(mapping: Record<string, string>) {
    const initial = plan();
    write(
      'review/decisions.json',
      json({
        version: 1,
        decisions: Object.entries(mapping).map(([file, target]) => {
          const { id, evidence } = initial.contributions.find(
            c => c.file === file && (file !== 'index.js' || c.subject === 'initialize')
          )!;
          return { id, evidence, choice: { action: 'manual', target } };
        }),
      })
    );
    return plan();
  }

  it('blocks nested companion waits even when the outer event is supported', async () => {
    write(
      'old/index.js',
      "module.exports=function(sails){return {initialize(done){sails.after(['hook:orm:loaded'],()=>sails.after('hook:unknown:loaded',done))}}}"
    );
    write('new/src/ports/init.ts', 'export default async ()=>true;');
    const result = reviewPorts({ 'index.js': 'src/ports/init.ts' });
    assert(result.findings.some(f => f.code === 'RUNTIME_DEPENDENCY' && !f.informational));
    await assert.rejects(apply(saved(), false, false), /UNSUPPORTED_ENTRY/);
  });

  it('keeps manual helpers reachable and requires every legacy method to have a body', async () => {
    const source = 'typescript/api/services/Local.ts',
      helper = 'typescript/lib/double.ts';
    write(
      'old/' + source,
      "import double from '../../lib/double.js'; export default {_exportedMethods:['run','other'],run(n:number){return double(n)},other(){return 4}};"
    );
    write('old/' + helper, 'export default (n:number)=>n*2;');
    const target = 'src/ports/local.ts';
    for (const methods of ['run(){return 1}', 'run(){return 1},other(){}']) {
      write('new/' + target, 'export default {' + methods + '};');
      const result = reviewPorts({ [source]: target });
      assert(result.providers.some(p => p.file === helper));
      await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    }
    write(
      'new/' + target,
      "import double from './double';export default {run(n:number){return double(n)},other(){return 4}};"
    );
    write('new/src/ports/double.ts', 'export default (n:number)=>n*2;');
    reviewPorts({ [source]: target, [helper]: 'src/ports/double.ts' });
    await apply(saved(), false, false);
    assert.equal(fs.existsSync(file('new/src/lib/double.ts')), false);
  });

  it('retains public methods named by an aliased export list', async () => {
    const source = 'typescript/api/services/Local.ts';
    write(
      'old/' + source,
      "const methods=['inherited']; export class Local { _exportedMethods=methods; run(){return 1} }"
    );
    write('new/src/ports/local.ts', 'export default {run(){return 1}};');
    reviewPorts({ [source]: 'src/ports/local.ts' });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
  });

  it('rejects credential headers in reviewed and packed providers without printing values', async () => {
    const source = 'api/services/Local.js',
      target = 'src/ports/local.ts';
    write('old/' + source, 'module.exports={run(){return 1}};');
    for (const key of ['Authorization', 'x-api-key', 'Proxy-Authorization']) {
      write('new/' + target, "const headers={'" + key + "':'private-value'}; export default {run(){return headers}};");
      const result = reviewPorts({ [source]: target });
      assert(!json(result).includes('private-value'));
      await assert.rejects(apply(saved(), false, false), /SECRET_REVIEW/);
    }
    for (const credential of ['Basic Y2xpZW50OnNlY3JldA==', 'Bearer fixture-token-0123456789']) {
      write('new/' + target, "export default {run(){return '" + credential + "'}};");
      reviewPorts({ [source]: target });
      await assert.rejects(apply(saved(), false, false), /SECRET_REVIEW/);
    }
    for (const dir of ['clean', 'actual']) {
      write(dir + '/package.json', json({ name: 'sample', version: '1.0.0' }));
      write(dir + '/dist/index.js', "const headers={Authorization:'Bearer private-value'};");
    }
    assert.throws(() => verifyPackage(file('actual'), file('clean')), /^Error: PACKAGE_SECRET_REVIEW dist\/index.js$/);
  });

  it('follows string inputs through transformations, keyed writes and computed form properties', () => {
    const blocked = (body: string) =>
      credentialInCode(ts.createSourceFile('port.ts', body, ts.ScriptTarget.Latest, true));
    for (const method of [
      'trim()',
      'trimEnd()',
      'toUpperCase()',
      'toLowerCase()',
      'slice(1)',
      'toString()',
      "replace(/x/g,'')",
      'padStart(10)',
      'normalize()',
    ]) {
      assert(blocked("const apiKey=(process.env.KEY || 'fixture')." + method), method);
      assert(!blocked('const apiKey=process.env.KEY.' + method), method);
    }
    for (const expr of [
      "value.concat('fixture')",
      "value.replace('search','fixture')",
      "value.padStart(9,'fixture')",
      "value.padEnd(9,'fixture')",
    ])
      assert(blocked('const password=' + expr), expr);
    for (const sink of [
      "params.set('client_secret',value)",
      "params.append('password',value)",
      "params['set'](field,value)",
      'send({body:{[field]:value}})',
      'send({query:{client_secret:value}})',
      'new URLSearchParams({[field]:value})',
    ]) {
      const prefix = "const field='client_secret';";
      assert(blocked(prefix + "const value='fixture';" + sink), sink);
      assert(!blocked(prefix + 'const value=process.env.X;' + sink), sink);
    }
    assert(
      !blocked(
        "params.set('grant_type','password');const password=raw.replace('search','');const token=null; const secret=false;const apiKey=123;"
      )
    );
  });

  it('uses the v4 decorator prototype surface for TriggerService and RenderViewController', () => {
    const stock = (name: string) =>
      publicMethods(
        ts.createSourceFile(
          name + '.ts',
          fs.readFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-' + name + '.ts.txt'), 'utf8'),
          ts.ScriptTarget.Latest,
          true
        )
      );
    assert.deepEqual(stock('TriggerService'), [
      'transitionWorkflow',
      'runHooksSync',
      'applyFieldLevelPermissions',
      'userHasRoleEditPermission',
      'validateFieldUsingRegex',
      'validateFieldsUsingTemplate',
      'validateFieldMapUsingRegex',
      'runTemplatesOnRelatedRecord',
    ]);
    assert.deepEqual(stock('RenderViewController'), ['render']);
  });

  it('distinguishes record authorization from HTTP writers and parameter containers', () => {
    const blocked = (body: string) =>
      credentialInCode(ts.createSourceFile('port.ts', body, ts.ScriptTarget.Latest, true));
    const core = (name: string) =>
      fs.readFileSync(path.join(__dirname, '../../../redbox-core/src', name + '.ts'), 'utf8');
    const mode = core('StorageService').match(/authorization\?: ('record-view')/)?.[1];
    const problem = core('controllers/RecordController').match(/recordSaveProblem\(\s*'authorization',[^)]+\)/)?.[0];
    assert(mode && problem);
    assert(!blocked('const options:RecordQueryOptions={authorization:' + mode + '};' + problem));
    assert(!blocked("const map=new Map();map.set('authorization','record-view');"));
    for (const code of [
      "const h=new Headers();h.append('authorization','fixture')",
      "res.setHeader('authorization','fixture')",
      "const headers={};headers.authorization='fixture'",
      "req.headers.authorization='fixture'",
      "fetch(url,{headers:{authorization:'fixture'}})",
      "const h={authorization:'fixture'};axios.get(url,{headers:h})",
      "new FormData([['password','fixture']])",
      "new URLSearchParams({client_secret:'fixture'})",
      "const pairs=[['client_secret','fixture']];new URLSearchParams(pairs)",
    ])
      assert(blocked(code), code);
    assert(
      !blocked(
        "new URLSearchParams([['client_secret',process.env.SECRET]]);new URLSearchParams('grant_type=password');"
      )
    );
  });

  it('replays the initial exports object, replacements and constructor changes before comparing ports', async () => {
    const read = (text: string) => publicMethods(ts.createSourceFile('service.ts', text, ts.ScriptTarget.Latest, true));
    const alias = 'const service=module.exports; module.exports.available=()=>true; service.lookup=doi=>doi;';
    const sibling =
      'const service={lookup(doi){return doi}}; service.available=doi=>!!service.lookup(doi); module.exports=service;';
    const ctor = `export module Services {export class Research {
      protected _exportedMethods=['available'];
      constructor(){this._exportedMethods.push('lookup')}
      available(){return true}
      lookup(doi:string){return doi}
    }} module.exports=new Services.Research().exports();`;
    assert.deepEqual(read(alias), ['available', 'lookup']);
    assert.deepEqual(read(sibling), ['lookup', 'available']);
    assert.deepEqual(read(alias + 'module.exports={fresh(){}};service.stale=()=>true'), ['fresh']);
    assert.deepEqual(read(ctor), ['available', 'lookup']);
    assert.equal(read(ctor.replace("push('lookup')", 'push(dynamicName)')), undefined);
    const source = 'typescript/api/services/ResearchService.ts',
      target = 'src/ports/research.ts';
    for (const body of [alias, ctor, sibling]) {
      write('old/' + source, body);
      write('new/' + target, 'export default {available(){return true}}');
      reviewPorts({ [source]: target });
      await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    }
    write(
      'new/' + target,
      'export default {lookup(doi:string){return doi},available(doi:string){return !!this.lookup(doi)}}'
    );
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
  });

  it('rejects a cached manual port shared by API and webservice controllers', async () => {
    const target = 'src/ports/Local.ts';
    const files = ['api/controllers/LocalController.js', 'api/controllers/webservice/LocalController.js'];
    for (const file of files) write('old/' + file, 'module.exports={read(){return true}}');
    write('new/' + target, 'export default {read(){return true}}');
    const result = reviewPorts(Object.fromEntries(files.map(file => [file, target])));
    assert.deepEqual(
      result.findings
        .filter(f => f.code === 'SHARED_PROVIDER_PORT')
        .map(f => f.file)
        .sort(),
      files
    );
    await assert.rejects(apply(saved(), false, false), /SHARED_PROVIDER_PORT/);
    const core = require('@researchdatabox/redbox-core');
    const local = {
      read() {
        return true;
      },
    };
    const hook = {
      registerRedboxControllers: () => ({ LocalController: local }),
      registerRedboxWebserviceControllers: () => ({ LocalController: local }),
    };
    const pkg = { sails: { hasControllers: true } };
    assert.throws(() => withProviders(core, result.providers, hook, pkg), /SHARED_PROVIDER_EXPORT/);
    hook.registerRedboxWebserviceControllers = () => ({ LocalController: { ...local } });
    assert.doesNotThrow(() => withProviders(core, result.providers, hook, pkg));
  });

  it('checks shared ports across service and model registries and compiled policy aliases', () => {
    const target = 'src/ports/Shared.ts';
    const files = ['api/services/LocalService.js', 'api/models/LocalModel.js'];
    for (const file of files) write('old/' + file, 'module.exports={run(){return true}}');
    write('new/' + target, 'export default {run(){return true}}');
    const result = reviewPorts(Object.fromEntries(files.map(file => [file, target])));
    assert.equal(result.findings.filter(f => f.code === 'SHARED_PROVIDER_PORT').length, 2);
    const core = require('@researchdatabox/redbox-core');
    const value = {
      run() {
        return true;
      },
    };
    const ServiceExports = { LocalService: value };
    assert.throws(
      () =>
        withProviders(
          core,
          result.providers,
          {
            ServiceExports,
            registerRedboxServices: () => ServiceExports,
            registerRedboxModels: () => ({ LocalModel: value }),
          },
          { sails: { hasModels: true, hasServices: true } }
        ),
      /SHARED_PROVIDER_EXPORT/
    );
    const policy = () => true;
    const names = ['localOne', 'localTwo'];
    assert.throws(
      () =>
        withProviders(
          core,
          names.map(name => ({ name, kind: 'Policies', file: name + '.js', target: name + '.ts', methods: [] })),
          {
            Policies: { localOne: policy, localTwo: policy },
            registerRedboxPolicies: () =>
              Object.fromEntries(names.map(exportName => [exportName, { module: 'client', exportName }])),
          },
          { name: 'client', sails: { hasPolicies: true } }
        ),
      /SHARED_PROVIDER_EXPORT/
    );
  });

  it('blocks the v4 Report model against the actual RBReport identity in plan, apply and compiled exports', async () => {
    const source = 'api/models/Report.js',
      target = 'src/ports/Report.ts';
    const core = require('@researchdatabox/redbox-core');
    assert.equal(core.WaterlineModels.RBReport.identity, 'report');
    const body = '{attributes:{key:{type:"string",unique:true}}}';
    write('old/' + source, 'module.exports=' + body);
    write('new/' + target, 'export default ' + body);
    const result = reviewPorts({ [source]: target });
    assert(result.findings.some(f => f.file === source && f.code === 'MODEL_IDENTITY_REVIEW'));
    await assert.rejects(apply(saved(), false, false), /MODEL_IDENTITY_REVIEW/);
    const hook = { registerRedboxModels: () => ({ Report: { attributes: {} } }) };
    assert.throws(
      () => withProviders(core, result.providers, hook, { sails: { hasModels: true } }),
      /MODEL_IDENTITY_REVIEW/
    );
    // The compiled port can introduce a collision invisible in the source inventory.
    assert.throws(
      () =>
        withProviders(
          core,
          result.providers.map(p => ({ ...p, name: 'LocalReport' })),
          { registerRedboxModels: () => ({ LocalReport: { identity: 'RePoRt' } }) },
          { sails: { hasModels: true } }
        ),
      /MODEL_IDENTITY_REVIEW/
    );
  });

  it('blocks shared and unresolved model identities in reviewed ports', () => {
    const mapping: Record<string, string> = {};
    for (const name of ['LocalOne', 'LocalTwo']) {
      const source = 'api/models/' + name + '.js',
        target = 'src/ports/' + name + '.ts';
      mapping[source] = target;
      write('old/' + source, 'module.exports={attributes:{}}');
      write(
        'new/' + target,
        'export default {identity:"' + (name === 'LocalOne' ? 'Shared' : 'shared') + '",attributes:{}}'
      );
    }
    assert.equal(reviewPorts(mapping).findings.filter(f => f.code === 'MODEL_IDENTITY_REVIEW').length, 2);
    write('new/src/ports/LocalTwo.ts', 'export default {identity:process.env.MODEL_NAME, attributes:{}}');
    assert(
      reviewPorts(mapping).findings.some(f => f.file === 'api/models/LocalTwo.js' && f.code === 'MODEL_IDENTITY_REVIEW')
    );
  });

  it('checks controller paths across directories and policy metadata against core', () => {
    const core = require('@researchdatabox/redbox-core');
    const source = 'api/controllers/LocalController.js',
      target = 'src/ports/Local.ts';
    const name = Object.keys(core.WebserviceControllerExports)[0];
    write('old/' + source, 'module.exports={read(){return true}}');
    write('new/' + target, 'export default {globalId:"webservice/' + name.toUpperCase() + '.js",read(){return true}}');
    const result = reviewPorts({ [source]: target });
    assert(result.findings.some(f => f.file === source && f.code === 'CONTROLLER_IDENTITY_REVIEW'));
    const policy = Object.assign(() => {}, { identity: Object.keys(core.Policies)[0].toUpperCase() });
    assert.throws(
      () =>
        withProviders(
          core,
          [{ kind: 'Policies', name: 'local', file: 'local.js', target: 'local.ts', methods: [] }],
          {
            Policies: { local: policy },
            registerRedboxPolicies: () => ({ local: { module: 'client', exportName: 'local' } }),
          },
          { name: 'client', sails: { hasPolicies: true } }
        ),
      /POLICY_IDENTITY_REVIEW/
    );
  });

  it('rejects identity and global collisions with the installed core during planning and compiled verification', async () => {
    const source = 'api/services/ClientVocabularyService.js',
      target = 'src/ports/vocab.ts';
    const core = require('@researchdatabox/redbox-core');
    assert(Object.hasOwn(core.ServiceExports, 'VocabularyService'));
    for (const [index, metadata] of [
      "identity:'vocabularyservice',globalId:'ClientVocabularyService'",
      "identity:'clientvocabularyservice',globalId:'VoCaBuLaRySeRvIcE'",
    ].entries()) {
      const body = '{' + metadata + ',lookup(term){return term}}';
      write('old/' + source, 'module.exports=' + body);
      assert(plan().findings.some(f => f.code === 'SERVICE_IDENTITY_REVIEW' && f.file === source));
      write('new/' + target, 'export default ' + body.replace('(term)', '(term:string)'));
      const result = reviewPorts({ [source]: target });
      await assert.rejects(apply(saved(), false, false), /SERVICE_IDENTITY_REVIEW/);
      const dir = 'build' + index;
      write(dir + '/package.json', json({ name: 'test', main: 'dist/index.js' }));
      write(dir + '/dist/index.js', 'exports.ServiceExports={ClientVocabularyService:' + body + '};');
      // Check actual compiled metadata independently of the source inventory.
      await assert.rejects(
        verifyServiceRuntime(
          file(dir),
          result.providers.map(p => ({ ...p, serviceIdentity: undefined })),
          {}
        ),
        /SERVICE_IDENTITY_REVIEW/
      );
      write('old/' + source, 'module.exports={lookup(term){return term}}');
      assert(reviewPorts({ [source]: target }).findings.some(f => f.code === 'SERVICE_IDENTITY_REVIEW'));
    }
  });

  it('blocks case-insensitive collisions between distinct service providers in either Sails namespace', async () => {
    for (const key of ['identity', 'globalId']) {
      const mapping: Record<string, string> = {};
      const exports: string[] = [];
      for (const [name, alias] of [
        ['FirstService', 'SharedDirectory'],
        ['SecondService', 'sharedDIRECTORY'],
      ]) {
        const other = key === 'identity' ? 'globalId' : 'identity';
        const body = '{' + other + ':"' + name + '",' + key + ':"' + alias + '",lookup(){return true}}';
        const src = 'api/services/' + name + '.js',
          dest = 'src/ports/' + name + '.ts';
        write('old/' + src, 'module.exports=' + body);
        write('new/' + dest, 'export default ' + body);
        mapping[src] = dest;
        exports.push(name + ':' + body);
      }
      const result = reviewPorts(mapping);
      assert.deepEqual(
        result.findings
          .filter(f => f.code === 'SERVICE_IDENTITY_REVIEW')
          .map(f => f.file)
          .sort(),
        Object.keys(mapping)
      );
      await assert.rejects(apply(saved(), false, false), /SERVICE_IDENTITY_REVIEW/);
      write(key + '/package.json', json({ name: 'test', main: 'dist/index.js' }));
      write(key + '/dist/index.js', 'exports.ServiceExports={' + exports.join(',') + '};');
      await assert.rejects(verifyServiceRuntime(file(key), result.providers, {}), /SERVICE_IDENTITY_REVIEW/);
    }
  });

  it('uses the explicit Sails identity for jobs and qualified triggers and the global for bare triggers', async () => {
    const source = 'api/services/DirectoryService.js',
      target = 'src/ports/directory.ts';
    const body = "{identity:'directory',globalId:'Directory',lookup(){return true}}";
    write('old/' + source, 'module.exports=' + body);
    write('new/' + target, 'export default ' + body);
    const config = {
      jobs: { fnName: 'directory.lookup' },
      bare: { function: 'Directory.lookup' },
      explicit: { function: 'sails.services.directory.lookup' },
    };
    write('old/config/extra.js', 'exports.record={triggerConfiguration:' + json(config) + '};');
    const result = reviewPorts({ [source]: target });
    await apply(saved(), false, false);
    write('build/package.json', json({ name: 'sample', main: 'dist/index.js' }));
    write('build/dist/index.js', 'exports.ServiceExports={DirectoryService:' + body + '};');
    await verifyServiceRuntime(file('build'), result.providers, config);
    for (const ref of [{ fnName: 'directoryservice.lookup' }, { function: 'DirectoryService.lookup' }]) {
      write('old/config/extra.js', 'exports.record={triggerConfiguration:' + json(ref) + '};');
      reviewPorts({ [source]: target });
      await assert.rejects(apply(saved(), false, false), /MISSING_JOB|MISSING_TRIGGER/);
    }
  });

  it('checks the final CommonJS service object, including alias writes and literal identity', async () => {
    const source = 'api/services/DirectoryService.js',
      target = 'src/ports/directory.ts';
    const read = (text: string) => publicMethods(ts.createSourceFile('service.js', text, ts.ScriptTarget.Latest, true));
    const base =
      "const service={identity:'directoryservice',globalId:'DirectoryService',sails:{},_config:{},available(){return true}};";
    const legacy = base + 'service.lookup=function(doi){return doi}; module.exports=service;';
    assert.deepEqual(read(legacy), ['available', 'lookup']);
    assert.deepEqual(read(base + 'const alias=service; module.exports=service; alias.lookup=doi=>doi;'), [
      'available',
      'lookup',
    ]);
    for (const mutation of [
      'service[key]=handler',
      'Object.assign(service,extras)',
      'if(enabled) service.lookup=handler',
      'delete service.available',
    ])
      assert.equal(read(base + mutation + '; module.exports=service;'), undefined, mutation);
    write('old/' + source, legacy);
    write(
      'new/' + target,
      "export default {identity:'directoryservice',globalId:'DirectoryService',available(){return true}}"
    );
    reviewPorts({ [source]: target });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    write(
      'new/' + target,
      "export default {identity:'directoryservice',globalId:'DirectoryService',available(){return true},lookup(doi:string){return doi}}"
    );
    const result = reviewPorts({ [source]: target });
    assert.deepEqual(result.providers.find(p => p.file === source)?.serviceIdentity, {
      identity: 'directoryservice',
      globalId: 'DirectoryService',
    });
    await apply(saved(), false, false);
  });

  it('separates ES and CommonJS provider receivers from writable call arguments', async () => {
    const source = 'typescript/api/controllers/LocalController.ts',
      target = 'src/ports/local.ts';
    write(
      'old/typescript/api/services/LocalService.ts',
      'export default {run(){return 42},remove(){return true},push(){return true},set(){return true}}'
    );
    write('new/' + target, 'export default {read(){return require("../api/services/LocalService").default.run()}}');
    for (const binding of [
      "import LocalService from '../services/LocalService';",
      "const LocalService=require('../services/LocalService');",
    ]) {
      const code =
        binding +
        'export default {read(){LocalService.remove();LocalService.set();LocalService.push();return LocalService.run()}}';
      write('old/' + source, code);
      const result = reviewPorts({ [source]: target });
      assert(!result.findings.some(f => f.code === 'DYNAMIC_WRITE' && f.file === source));
      await apply(saved(), false, false);
      for (const arg of ['LocalService', "require('../../../config/settings')"]) {
        write('old/' + source, code.replace('LocalService.remove()', 'LocalService.remove(' + arg + ')'));
        assert(
          plan().findings.some(f => f.code === 'DYNAMIC_WRITE' && f.file === source),
          arg
        );
      }
    }
  });

  it('preserves bound exports and blocks opaque properties even beside known methods', async () => {
    const source = 'api/services/DirectoryService.js',
      target = 'src/ports/directory.ts';
    const legacy = `const directory={prefix:'org:',lookup(doi){return this.prefix+doi}};
      module.exports={lookup:directory.lookup.bind(directory),available(){return true}};`;
    const read = (code: string) => publicMethods(ts.createSourceFile('service.js', code, ts.ScriptTarget.Latest, true));
    assert.deepEqual(read(legacy), ['lookup', 'available']);
    for (const value of [
      'factory()',
      'external.lookup.bind(external)',
      'directory.missing.bind(directory)',
      'null',
      'directory.lookup',
    ])
      assert.equal(read(legacy.replace('directory.lookup.bind(directory)', value)), undefined, value);
    write('old/' + source, legacy);
    write('new/' + target, 'export default {available(){return true}}');
    reviewPorts({ [source]: target });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    write('new/' + target, 'export default {lookup(doi:string){return doi},available(){return true}}');
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
  });

  it('resolves provider calls with both v4 specifiers and retains imported write checks', async () => {
    const source = 'api/controllers/LocalController.js',
      target = 'src/ports/local.ts';
    write('old/typescript/api/services/LocalService.ts', 'module.exports={run(){return 42}};');
    write('new/' + target, 'export default {read(){return require("../api/services/LocalService").default.run()}}');
    for (const extension of ['.js', '']) {
      for (const [binding, call] of [
        ['LocalService', 'LocalService.run()'],
        ['{run}', 'run()'],
      ]) {
        write(
          'old/' + source,
          `const ${binding}=require('../services/LocalService${extension}');module.exports={read(){return ${call}}}`
        );
        const result = reviewPorts({ [source]: target });
        assert(!result.findings.some(f => f.code === 'DYNAMIC_WRITE' || f.code === 'UNRESOLVED_IMPORT'));
        await apply(saved(), false, false);
      }
    }
    write('old/config/settings.js', 'module.exports={items:[]};');
    for (const action of [
      'service.run=other',
      'service.unknown()',
      'settings.items.push(1)',
      'service.run(settings)',
    ]) {
      write(
        'old/' + source,
        `const service=require('../services/LocalService');const settings=require('../../config/settings');module.exports={read(){${action}}}`
      );
      assert(
        plan().findings.some(f => f.code === 'DYNAMIC_WRITE' && f.file === source),
        action
      );
    }
    const typed = 'typescript/api/services/LocalService.ts';
    for (const candidate of [
      'api/services/LocalService',
      'api/services/LocalService.js',
      'api/services/LocalService.json',
      'api/services/LocalService/index.js',
    ])
      assert.equal(resolveLocal(new Set([typed, candidate]), source, '../services/LocalService'), candidate);
  });

  it('requires shorthand exports of local functions on the manual service port', async () => {
    const source = 'api/services/ClientService.js',
      target = 'src/ports/client.ts';
    const read = (code: string) => publicMethods(ts.createSourceFile('client.js', code, ts.ScriptTarget.Latest, true));
    const legacy = 'async function lookup(doi){return doi} module.exports={lookup};';
    assert.deepEqual(read(legacy), ['lookup']);
    assert.deepEqual(read('module.exports={lookup};function lookup(doi){return doi}'), ['lookup']);
    assert.deepEqual(read('const lookup=doi=>doi;module.exports={lookup}'), ['lookup']);
    assert.equal(read('module.exports={lookup, other(){return true}}'), undefined);
    assert.equal(read('function lookup(){} lookup=external;module.exports={lookup}'), undefined);
    write('old/' + source, legacy);
    write('new/' + target, 'export default {other(){return true}}');
    reviewPorts({ [source]: target });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    write('new/' + target, 'export default {async lookup(doi:string){return doi}}');
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
  });

  it('requires explicitly exported v4 core methods on the registered port', async () => {
    const source = 'typescript/api/controllers/ClientController.ts',
      target = 'src/ports/client.ts';
    const legacy = `import {Controllers as controllers} from '@researchdatabox/redbox-core-types';
      export module Controllers {export class Client extends controllers.Core.Controller {
        protected _exportedMethods=['info','respond'];
        public info(req,res){return this.respond(req,res)}
      }} module.exports=new Controllers.Client().exports();`;
    const read = (code: string) => publicMethods(ts.createSourceFile('client.ts', code, ts.ScriptTarget.Latest, true));
    assert.deepEqual(read(legacy), ['info', 'respond']);
    assert.equal(read(legacy.replace('controllers.Core.Controller', 'other.Core.Controller')), undefined);
    write(
      'old/package.json',
      json({ ...readJson(file('old/package.json')), dependencies: { '@researchdatabox/redbox-core-types': '4.6.1' } })
    );
    assert.deepEqual(read(legacy.replace('export class', '@PopulateExportedMethods export class')), ['info']);
    write('old/' + source, legacy);
    write('new/' + target, 'export default {info(){return true}}');
    reviewPorts({ [source]: target });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    write('new/' + target, 'export default {info(){return true},respond(){return true}}');
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
  });

  it('allows runtime ONI headers and stock AdminController redactions but scans comments', () => {
    const check = (src: string) => credentialInCode(ts.createSourceFile('port.ts', src, ts.ScriptTarget.Latest, true));
    const oni = fs.readFileSync(path.join(__dirname, '../../../redbox-core/src/services/oni-v2/connection.ts'), 'utf8');
    assert(!check(oni));
    assert(check(oni.replace('config.adminToken', "config.adminToken || 'fixture'")));
    assert(!check('user.token = _.isEmpty(user.token) ? null : "user-has-token-but-is-suppressed";'));
    assert(!check("user.token='***';user.password='';"));
    assert(check("user.token='user-has-token-but-is-suppressed-extra';"));
    assert(check("const a=1; /* password: 'fixture' */"));
    assert(!check(`const sample="// password = 'fixture'";`));
    assert.equal(readJson(file('new/tsconfig.json')).compilerOptions.removeComments, true);
  });

  it('shares credential value analysis across headers, returned objects, writers and form bodies', () => {
    const blocked = (source: string) =>
      credentialInCode(ts.createSourceFile('port.ts', source, ts.ScriptTarget.Latest, true));
    const sinks = [
      (value: string) => "const headers={Authorization:'Bearer '+(" + value + ')}',
      (value: string) =>
        "function oni(config){return {Authorization:'Bearer '+(" + value + "),Accept:'application/json'}}",
      (value: string) => "params.set('client_secret'," + value + ')',
      (value: string) => "params.append('password'," + value + ')',
      (value: string) => 'const body=`client_id=${id}&client_secret=${' + value + '}`',
      (value: string) => "const body='client_secret='+(" + value + ')',
    ];
    for (const sink of sinks) {
      for (const value of [
        "'fixture-token'",
        "config.adminToken || 'fixture-token'",
        "config.adminToken ?? 'fixture-token'",
        "enabled ? config.adminToken : 'fixture-token'",
        "`${config.adminToken || 'fixture-token'}`",
        "config.adminToken + 'fixture-token'",
        "(config.adminToken || 'fixture-token').trim()",
      ])
        assert(blocked(sink(value)), sink(value));
      for (const value of [
        'config.adminToken',
        'config.adminToken ?? process.env.KEY',
        'enabled ? config.adminToken : other.token',
      ])
        assert(!blocked(sink(value)), sink(value));
    }
    assert(blocked("return {Authorization:'Bearer '.concat(config.adminToken ?? 'fixture-token')}"));
    assert(blocked("return {Authorization:'Bearer fixture-token'}"));
  });

  it('permits core redaction and metadata without hiding real credentials', () => {
    const blocked = (source: string) =>
      credentialInCode(ts.createSourceFile('port.ts', source, ts.ScriptTarget.Latest, true));
    for (const file of [
      'figshare-v2/http',
      'AppConfigService',
      'BrandingThemeCssService',
      'GenerationModelService',
      'generation/model-admin-validation',
      'generation/providers/OpenRouterGenerationProvider',
    ]) {
      const src = fs.readFileSync(path.join(__dirname, '../../../redbox-core/src/services', file + '.ts'), 'utf8');
      assert(!blocked(src), file);
    }
    assert(!blocked("const withoutToken=value.replace(token,'[MASKED]')"));
    assert(blocked("const withoutToken='fixture-token'.replace(token,'[REDACTED]')"));
    assert(blocked("const apiKey=raw.replace('placeholder','fixture-token')"));
    assert(blocked("const secretRef=`appconfig:${brandId}:${fields.key || 'fixture-token'}`"));
    assert(blocked("const compatTokenKeys=['fixture-token']"));
  });

  it('checks keyed OAuth writes and transformed defaults across discovery, manual ports and npm output', async () => {
    const source = 'api/services/Local.js',
      target = 'src/ports/local.ts';
    for (const dir of ['clean', 'actual']) write(dir + '/package.json', json({ name: 'sample', version: '1.0.0' }));
    for (const body of [
      "return {Authorization:'Bearer ' + (config.adminToken || 'fixture-token'),Accept:'application/json'}",
      "return {Authorization:'token fixture-00001111222233334444555566667777',Accept:'application/json'}",
      "return {Authorization:`Bearer ${config.adminToken || 'fixture'}`,Accept:'application/json'}",
      "// const password = 'fixture';\n return true;",
      "new URLSearchParams([['client_secret','fixture']]);",
      "new URLSearchParams('grant_type=password&client%5Fsecret=fixture');",
      'fetch(url,{method:"POST",body:`grant_type=client_credentials&client_id=${process.env.ID}&client_secret=fixture`});',
      'axios.post(url,"client%5Fsecret=fixture&grant_type=password");',
      'const body=`password=${process.env.KEY ?? "fixture"}&scope=read`;request({body});',
      'new URLSearchParams(`client_id=${id}&client_secret=fixture`);',
      "new URLSearchParams(`client_secret=${process.env.KEY || 'fixture'}&client_id=${id}`);",
      "new Headers({authorization:'fixture'});",
      "params.set('client_secret','fixture');",
      "params.append('password','fixture');",
      "const field='client_secret';send({[field]:'fixture'});",
      "return {headers:{Authorization:'Bearer '+(process.env.KEY || 'fixture').trim()}};",
    ]) {
      const code = 'function oauth(params){' + body + '}';
      write('old/' + source, code + 'module.exports={run(){return oauth()}}');
      assert(
        plan().findings.some(f => f.file === source && f.code === 'SECRET_REVIEW'),
        body
      );
      write('old/' + source, 'module.exports={run(){return 1}}');
      write('new/' + target, code + 'export default {run(){return oauth()}}');
      reviewPorts({ [source]: target });
      await assert.rejects(apply(saved(), false, false), /SECRET_REVIEW/);
      write('actual/dist/index.js', code);
      assert.throws(() => verifyPackage(file('actual'), file('clean')), /PACKAGE_SECRET_REVIEW/);
    }
    // v4.6.1 typescript/api/services/FigshareService.ts lines 178–183 and 1754–1759.
    const fig = fs.readFileSync(
      path.join(__dirname, '../resources/hook-migration/v4.6.1-FigshareService.headers.ts.txt'),
      'utf8'
    );
    const mongo = fs.readFileSync(
      path.join(__dirname, '../../../redbox-core/src/services/figshare-v2/admin-queue-mongo.ts'),
      'utf8'
    );
    const projection = mongo.match(/const keyProjection = \{[^}]+\};/)?.[0];
    assert(projection?.includes('authorization: 1'));
    const safe =
      'const body=`grant_type=password&client_secret=${process.env.KEY}`;const labels=["Basic project details","Basic information","Bearer of the letter"];new URLSearchParams(`client_secret=${process.env.KEY}&client_id=${id}`);function request(){' +
      fig +
      projection +
      'return figHeaders}';
    write('old/' + source, safe + 'module.exports={run(){return request()}}');
    write('new/' + target, safe + 'export default {run(){return request()}}');
    assert.doesNotMatch(json(reviewPorts({ [source]: target })), /SECRET_REVIEW/);
    await apply(saved(), false, false);
    for (const dir of ['clean', 'actual']) write(dir + '/dist/index.js', safe);
    verifyPackage(file('actual'), file('clean'));
  });

  it('scans literal credential alternatives and allows runtime-only headers in source and npm output', async () => {
    const source = 'api/services/Local.js',
      target = 'src/ports/local.ts';
    write('old/' + source, 'module.exports={run(id){return {id, info:{...id}}}};');
    for (const dir of ['clean', 'actual']) write(dir + '/package.json', json({ name: 'sample', version: '1.0.0' }));
    for (const expression of [
      "'Basic ' + Buffer.from('client:private-value').toString('base64')",
      "Buffer.from(`client:${connection.password}`).toString('base64')",
      "Buffer.from(`${connection.username}:private-value`).toString('base64')",
      "'Bearer ' + _.get(config,'client.apiKey','private-value')",
      "lodash.get(config,'client.apiKey','private-value')",
      "get(config,'client.apiKey','private-value')",
      "Buffer.from(connection.username + ':' + 'private-value').toString('base64')",
      "Buffer.from('private-value' + ':' + connection.password).toString('base64')",
      "btoa('client:private-value')",
      "encodeURIComponent(process.env.KEY ?? 'private-value')",
      "`Basic ${btoa('private-value')}`",
      "process.env.CLIENT_API_KEY || 'private-value'",
      "process.env.CLIENT_API_KEY ?? 'private-value'",
      "enabled ? sails.config.token : 'private-value'",
      "'Bearer ' + ('private-' + 'value')",
    ]) {
      const body = "const _=require('lodash');const h={headers:{Authorization:" + expression + '}};';
      write('old/' + source, body + ' module.exports={run(){return h}}');
      assert(plan().findings.some(f => f.file === source && f.code === 'SECRET_REVIEW'));
      write('old/' + source, 'module.exports={run(){return 1}};');
      write('new/' + target, body + ' export default {run(){return h}};');
      const result = reviewPorts({ [source]: target });
      assert(!json(result).includes('private-value'));
      await assert.rejects(apply(saved(), false, false), /SECRET_REVIEW/);
      write('actual/dist/index.js', body);
      assert.throws(() => verifyPackage(file('actual'), file('clean')), /PACKAGE_SECRET_REVIEW/);
    }
    const figshare = fs.readFileSync(
      path.join(__dirname, '../../../redbox-core/src/services/figshare-v2/connection.ts'),
      'utf8'
    );
    const token = figshare.match(/Authorization: ([^}]+\}`)/)?.[1];
    assert(token);
    const lookup = `function request(connection, config){
      return [{Authorization:'Token '+this.APIToken},{Authorization:${token}},
        {Authorization:'Basic '+Buffer.from(connection.username + ':' + connection.password).toString('base64')},
        {apiKey: _.get(config,'client.apiKey')},{apiKey: sails.config.get('client.apiKey')},
        {Authorization:'Bearer '+get(config,'client.apiKey',process.env.KEY)}];
    }`;
    write('old/' + source, lookup + ' module.exports={run(){return request()}}');
    write('new/' + target, lookup + ' export default {run(){return request()}}');
    assert.doesNotMatch(json(reviewPorts({ [source]: target })), /SECRET_REVIEW/);
    write('old/' + source, 'module.exports={run(){return 1}};');
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
    for (const dir of ['clean', 'actual']) write(dir + '/dist/index.js', lookup);
    verifyPackage(file('actual'), file('clean'));
    const doi = fs.readFileSync(path.join(__dirname, '../../../redbox-core/src/services/doi-v2/connection.ts'), 'utf8');
    const auth = doi.split('\n').find(line => line.includes('Authorization:'));
    assert(auth);
    const runtime = 'function request(connection){return {headers:{' + auth + '}}}';
    write('old/' + source, runtime + ' module.exports={run(connection){return request(connection)}}');
    write(
      'new/' + target,
      runtime.replace('request(connection)', 'request(connection:any)') +
        ' export default {run(connection:any){return request(connection)}}'
    );
    assert.doesNotMatch(json(reviewPorts({ [source]: target })), /SECRET_REVIEW/);
    await apply(saved(), false, false);
    for (const dir of ['clean', 'actual']) write(dir + '/dist/index.js', runtime);
    verifyPackage(file('actual'), file('clean'));
    const body =
      "function headers(token){ return {headers:{Authorization:'Bearer ' + process.env.CLIENT_API_KEY,'x-api-key':encodeURIComponent(token),'Proxy-Authorization':'Basic ' + Buffer.from(token).toString('base64')},apiKey:sails.config.apiKey}; }";
    write(
      'new/' + target,
      body.replace('token)', 'token:string)') + ' export default {run(){return headers(process.env.X!)}};'
    );
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
    for (const dir of ['clean', 'actual']) write(dir + '/dist/index.js', body);
    verifyPackage(file('actual'), file('clean'));
  });

  it('exposes listed function fields from v4.6.1 services and keeps decorator selection prototype-only', () => {
    const read = (source: string) =>
      publicMethods(ts.createSourceFile('service.ts', source, ts.ScriptTarget.Latest, true));
    for (const name of ['AppConfig', 'PathRules', 'Reports']) {
      const source = fs.readFileSync(
        path.join(__dirname, '../resources/hook-migration/v4.6.1-' + name + 'Service.ts.txt'),
        'utf8'
      );
      const list = source.match(/_exportedMethods: any = \[([^\]]+)\]/)![1];
      const expected = Array.from(list.matchAll(/'([^']+)'/g), m => m[1]);
      assert(expected.includes('bootstrap'));
      assert.deepEqual(read(source), expected, name);
    }
    const source = `export namespace Services {
      export class Client {
        protected _exportedMethods=['read','bootstrap'];
        bootstrap=function(){throw Error('never execute')};
        read(){return true}
      }
    } module.exports=new Services.Client().exports();`;
    assert.deepEqual(read(source), ['read', 'bootstrap']);
    assert.deepEqual(read(source.replace('export class', '@PopulateExportedMethods export class')), ['read']);
    assert.equal(read(source.replace("function(){throw Error('never execute')}", 'dynamic()')), undefined);
  });

  it('checks the v4 runtime surface when the decorator replaces an explicit list', async () => {
    const source = 'typescript/api/services/ClientService.ts',
      target = 'src/ports/client.ts';
    const legacy = `export namespace Services {
      @PopulateExportedMethods export class Client {
        protected _exportedMethods=['read'];
        read(){throw Error('never execute legacy methods')}
        save(){return true}
        private _normalize(){return true}
      }
    } module.exports=new Services.Client().exports();`;
    assert.deepEqual(publicMethods(ts.createSourceFile('client.ts', legacy, ts.ScriptTarget.Latest, true)), [
      'read',
      'save',
    ]);
    write('old/' + source, legacy);
    write('new/' + target, 'export default {read(){return true}}');
    reviewPorts({ [source]: target });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    write('new/' + target, 'export default {read(){return true},save(){return true}}');
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
  });

  it('reads the actual v4.6.1 service module and only the selected namespace export list', () => {
    const read = (text: string) => publicMethods(ts.createSourceFile('service.ts', text, ts.ScriptTarget.Latest, true));
    // Unmodified typescript/api/services/AsynchsService.ts at tag v4.6.1.
    const stock = fs.readFileSync(
      path.join(__dirname, '../resources/hook-migration/v4.6.1-AsynchsService.ts.txt'),
      'utf8'
    );
    const controller = fs.readFileSync(
      path.join(__dirname, '../resources/hook-migration/v4.6.1-AsynchController.ts.txt'),
      'utf8'
    );
    assert.deepEqual(read(controller), ['index', 'start', 'progress', 'stop', 'update', 'subscribe', 'unsubscribe']);
    assert.deepEqual(read(stock), ['start', 'update', 'finish', 'get']);
    const source = `export namespace Services {
      export class Other { protected _exportedMethods=['ignored']; }
      export class Client {protected _exportedMethods=['score']; public score(n:number){return n*2}
        public exports(){return {score:this.score.bind(this)}}}
    }
    export const ClientService = new Services.Client().exports(); module.exports=ClientService;`;
    assert.deepEqual(read(source), ['score']);
    assert.equal(read(source.replace("['score']", 'dynamicList')), undefined);
    assert.equal(read(source.replace('new Services.Client', 'new Services.Unknown')), undefined);
  });

  it('excludes non-public helpers but retains explicitly exported method names', async () => {
    const source = 'typescript/api/services/ClientService.ts';
    const target = 'src/ports/client.ts';
    write(
      'old/' + source,
      `export class ClientService {
      protected _exportedMethods=['score','other'];
      public score(n:number){return this.normalize(n)}
      private normalize(n:number){return n*2}
      protected internal(){return true}
      static factory(){return new ClientService()}
      protected other(){return 3}
    }`
    );
    write('new/' + target, 'export default {score(n:number){return n*2}}');
    reviewPorts({ [source]: target });
    await assert.rejects(apply(saved(), false, false), /PORT_METHOD_REVIEW/);
    write('new/' + target, 'export default {score(n:number){return n*2},other(){return 3}}');
    reviewPorts({ [source]: target });
    await apply(saved(), false, false);
  });

  it('rejects callback and synchronous initializer ports before publication', async () => {
    write(
      'old/index.js',
      "module.exports=function(sails){return {initialize(done){sails.after(['hook:orm:loaded'],done)}}}"
    );
    for (const fn of [
      'async (sails:any)=>{}',
      'async function initialize(sails:any,done:()=>void){done()}',
      '(sails:any)=>{sails.ready=true}',
      'async (...args:any[])=>args[1]()',
    ]) {
      write('new/src/ports/init.ts', 'export default ' + fn);
      reviewPorts({ 'index.js': 'src/ports/init.ts' });
      await assert.rejects(apply(saved(), false, false), /PORT_EXPORT_REVIEW/);
    }
  });

  it('requires async zero-argument bootstrap and supports default declarations', async () => {
    write('old/api/bootstrap.js', 'module.exports=function(){ClientService.refreshCache()};');
    for (const fn of [
      'async function bootstrap(){}',
      '(done:any)=>{done()}',
      'async (done:any)=>done()',
      'function bootstrap(){return true}',
    ]) {
      write('new/src/ports/boot.ts', 'export default ' + fn);
      reviewPorts({ 'api/bootstrap.js': 'src/ports/boot.ts' });
      await assert.rejects(apply(saved(), false, false), /PORT_EXPORT_REVIEW/);
    }
    write('new/src/ports/boot.ts', 'export default async function bootstrap(){await Promise.resolve(true)}');
    reviewPorts({ 'api/bootstrap.js': 'src/ports/boot.ts' });
    await apply(saved(), false, false);
  });

  it('uses the Sails-loaded globalId for bare triggers and identity for jobs and explicit references', async () => {
    const providers = [
      {
        kind: 'Services' as const,
        file: 'api/services/ClientService.js',
        name: 'ClientService',
        methods: ['run'],
        target: 'src/ports/client.ts',
      },
    ];
    for (const keep of [true, false]) {
      const dir = String(keep);
      write(dir + '/package.json', json({ name: 'test', main: 'dist/index.js' }));
      write(
        dir + '/dist/index.js',
        "exports.ServiceExports={ClientService:{identity:'clientservice'," +
          (keep ? "globalId:'ClientService'," : '') +
          'run(){return 42}}};'
      );
      await verifyServiceRuntime(file(dir), providers, {
        function: 'sails.services.clientservice.run',
        fnName: 'clientservice.run',
      });
      const expected = [{ ...providers[0], serviceIdentity: { identity: 'clientservice', globalId: 'ClientService' } }];
      if (keep) await verifyServiceRuntime(file(dir), expected, {});
      else await assert.rejects(verifyServiceRuntime(file(dir), expected, {}), /SERVICE_IDENTITY_REVIEW/);
      const checked = verifyServiceRuntime(file(dir), providers, { function: 'ClientService.run' });
      if (keep) await checked;
      else await assert.rejects(checked, /MISSING_TRIGGER/);
    }
  });

  it('checks real loader exports, policy outcomes, both route types, bootstrap and delayed initialization', async () => {
    const core = require('@researchdatabox/redbox-core');
    const { mergeContractApiPolicies } = require('@researchdatabox/redbox-core/dist/config/policies.config');
    const route = {
      method: 'get',
      path: '/:branding/:portal/api/client',
      controller: 'webservice/ClientController',
      action: 'read',
    };
    const chain = mergeContractApiPolicies({}, [route])[route.controller].read;
    write(
      'old/config/routes.js',
      'exports.routes=' +
        json({
          'get /client.json': { controller: 'LocalController', action: 'read', skipAssets: false },
          'get /:branding/:portal/api/client': { controller: route.controller, action: route.action },
        }) +
        ';exports.policies=' +
        json({ LocalController: { read: ['clientonly'] }, [route.controller]: { read: chain } })
    );
    write(
      'old/index.js',
      "module.exports=function(sails){return {initialize(done){sails.after(['hook:orm:loaded'],done)}}}"
    );
    const ports: Record<string, string> = {
      'api/controllers/LocalController.js':
        "export default {read(req:any,res:any){return res.status(200).send('allowed')}};",
      'api/controllers/webservice/ClientController.js':
        "export default {read(req:any,res:any){return res.status(req.apiRoute && req.session.branding==='default' ? 200 : 500).send('read')}};",
      'api/policies/clientOnly.js':
        "export default (req:any,res:any,next:any)=>req.headers['x-client']==='yes' ? next() : res.status(403).send('denied');",
      'api/bootstrap.js': 'export default async function bootstrap(){await Promise.resolve(true)}',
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
    write('old/api/controllers/webservice/ClientController.js', 'module.exports={read(){return 200}};');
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
    assert.throws(
      () =>
        verifyConfig(registry, reviewOfRoute, {
          ...badRoute,
          routes: { 'get /api/client': badRoute.routes['get ' + route.path] },
        }),
      /ROUTE_BRANDING_REVIEW/
    );
    const unknown = { ...badRoute.policies, LocalController: { read: ['missingPolicy'] } };
    assert.throws(
      () => verifyConfig(registry, reviewOfRoute, { ...badRoute, policies: unknown }),
      /UNRESOLVED_ROUTE_POLICY/
    );
    const policies = { ...badRoute.policies, [route.controller]: { read: ['clientOnly'] } };
    assert.throws(() => verifyConfig(registry, reviewOfRoute, { ...badRoute, policies }), /CONTRACT_POLICY_REVIEW/);
    assert.equal(await hook.registerRedboxBootstrap()(), undefined);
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

    // Mount only the migrated shims. Exercise Sails' actual policy binding
    // and router without a listening socket, database or portal bootstrap.
    for (const name of [
      'controllers/LocalController',
      'controllers/webservice/ClientController',
      'policies/clientOnly',
    ]) {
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
          routes: config.routes,
          policies: {
            ...config.policies,
            moduleDefinitions: Object.fromEntries(
              chain.map((name: string) => [name.toLowerCase(), core.Policies[name]])
            ),
          },
        },
        (error: Error) => (error ? reject(error) : resolve())
      )
    );
    const globals: Record<string, any> = {
      _: require('lodash'),
      LocalService: hook.ServiceExports.LocalService,
      sails: {
        services: { localservice: hook.ServiceExports.LocalService },
        log: app.log,
        config: {
          apiRoutesHooks: [hook.registerHookApiRoutes],
          passport: {
            authenticate: (strategy: string, cb: any) => (req: any) => {
              assert.equal(strategy, 'bearer');
              cb(null, req.headers.authorization === 'Bearer allowed' ? { roles: ['member'] } : false);
            },
          },
        },
      },
      BrandingService: {
        getAvailable: () => ['default'],
        getBrandNameFromReq: () => 'default',
        getBrand: (name: string) => (name === 'default' ? { name } : undefined),
      },
      TranslationService: {
        handle: (req: any, res: any, next: any) => {
          req.isAuthenticated = () => !!req.user;
          next();
        },
      },
      I18nEntriesService: { listBundles: async () => [] },
      NavigationService: {
        resolveMenu: async () => [],
        resolveHomePanels: async () => [],
        resolveAdminSidebar: async () => [],
      },
      RolesService: { getDefUnathenticatedRole: () => 'anonymous' },
      PathRulesService: {
        getRulesFromPath: () => [{}],
        canRead: (_: unknown, roles: string[]) => roles.includes('member'),
      },
    };
    const before = Object.getOwnPropertyDescriptors(globalThis);
    Object.assign(globalThis, globals);
    core.resetResolvedApiRouteCache();
    try {
      const records = new (require('@researchdatabox/redbox-core/dist/services/RecordsService').Services.Records)();
      for (const expression of ['LocalService.run', 'sails.services.localservice.run'])
        assert.equal(records.configuredHookFunction({ function: expression }, 'create', 'before')(), 42);
      assert.throws(() => records.configuredHookFunction({ function: 'localservice.run' }, 'create', 'before'));
      for (const url of ['/client.json', '/default/default/api/client'])
        for (const allowed of [true, false]) {
          const status = await new Promise<number>((resolve, reject) =>
            app.request(
              {
                url,
                method: 'get',
                headers: {
                  'x-client': allowed ? 'yes' : 'no',
                  authorization: allowed ? 'Bearer allowed' : 'Bearer denied',
                },
              },
              (err: any, res: any) => (err && !err.status ? reject(err) : resolve(err?.status ?? res.statusCode))
            )
          );
          assert.equal(status, allowed ? 200 : 403);
        }
    } finally {
      core.resetResolvedApiRouteCache();
      for (const key of Object.keys(globals)) {
        if (before[key]) Object.defineProperty(globalThis, key, before[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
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
