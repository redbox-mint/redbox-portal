import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { Project, ts } from 'ts-morph';
import { updateRoutes } from '../../src/utils/config-helper';

function fixture() {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const options = {
    project, paths: { root: '/generated', angular: '/generated/angular', coreTypes: '/generated/core' },
    controllerName: 'GeneratedController', action: 'save', webservice: true, dryRun: false,
  };
  const file = '/generated/core/src/config/extensionRoutes.ts';
  function emit() {
    const source = project.getSourceFileOrThrow(file);
    assert.equal(project.getFileSystem().readFileSync(file), source.getFullText());
    const js = source.getEmitOutput().getOutputFiles().find(output => output.getFilePath().endsWith('.js'));
    assert.ok(js);
    const output: { routes?: Array<{ name: string; controller: string; action: string; csrf: boolean }> } = {};
    new Function('exports', js.getText())(output);
    assert.ok(output.routes);
    return output.routes;
  }
  return { options, emit, file };
}

describe('extension route generation', () => {
  it('emits the qualification declarations with one shared handler and exact policy order', async () => {
    const { options, emit } = fixture();
    const write = '/:branding/:portal/generated-write';
    const alias = '/:branding/:portal/generated-alias';
    for (const route of [`post ${write}`, `get ${write}`, `get ${alias}`, `POST ${write}`, alias])
      await updateRoutes({ ...options, route });
    const handler = 'api-GeneratedController-save';
    const policy = ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth'];
    const expected = (method: string, path: string) => ({
      name: `${handler}-${method}-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`,
      method, path, controller: 'webservice/GeneratedController', action: 'save',
      access: { kind: 'policies', names: policy }, csrf: method === 'post',
      api: { method, path, controller: 'webservice/GeneratedController', action: 'save', csrf: method === 'post', policy },
    });
    assert.deepEqual(emit(), [expected('post', write), expected('get', write), expected('get', alias)]);
  });

  it('compares literal paths and handlers and bounds names for long actions', async () => {
    const { options, emit } = fixture();
    const path = '/item/:"item-id"';
    for (const method of ['head', 'options', 'put', 'patch', 'delete', 'delete'])
      await updateRoutes({ ...options, webservice: false, route: `${method} ${path}` });
    await updateRoutes({ ...options, route: 'delete /other', webservice: false, action: 'x'.repeat(80) });
    const routes = emit();
    assert.equal(routes.length, 6);
    assert.equal(new Set(routes.map(route => route.name)).size, 6);
    assert.deepEqual(routes.map(route => route.csrf), [false, false, true, true, true, true]);
    assert.equal(routes[5].name.length, 100);
    assert.equal(routes[5].controller, 'GeneratedController');
    assert.equal(routes[5].action, 'x'.repeat(80));
    await assert.rejects(updateRoutes({ ...options, webservice: false, route: `delete ${path}`, action: 'other' }),
      /Conflicting declaration/);
  });

  it('rejects invalid inputs and keeps dry runs in memory', async () => {
    const { options, file } = fixture();
    const input = { ...options, route: 'post /write' };
    await assert.rejects(updateRoutes({ ...input, csrf: false }), /cannot disable CSRF/);
    for (const route of ['trace /write', 'post relative'])
      await assert.rejects(updateRoutes({ ...input, route }), /supported HTTP method/);
    for (const action of ['bad.action', 'x'.repeat(100)])
      await assert.rejects(updateRoutes({ ...input, action }), /bounded extension identifiers/);
    await updateRoutes({ ...input, dryRun: true });
    assert.match(options.project.getSourceFileOrThrow(file).getText(), /GeneratedController-save/);
    assert.equal(options.project.getFileSystem().fileExistsSync(file), false);
  });
});
