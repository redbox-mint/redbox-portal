import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { Project, ts } from 'ts-morph';
import { updateRoutes } from '../../src/utils/config-helper';

function fixture() {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const options = {
    project, target: 'extension' as const, paths: { coreTypes: '/generated/core' },
    controllerName: 'GeneratedController', action: 'save', webservice: true, dryRun: false,
  };
  const file = '/generated/core/src/config/extensionRoutes.ts';
  function emit() {
    const source = project.getSourceFileOrThrow(file);
    assert.equal(project.getFileSystem().readFileSync(file), source.getFullText());
    const js = source.getEmitOutput().getOutputFiles().find(output => output.getFilePath().endsWith('.js'));
    assert.ok(js);
    const output: { routes?: Array<{ name: string; handler: string; access: string[] }> } = {};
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
    const access = ['noCache', 'brandingAndPortal', 'isWebServiceAuthenticated', 'brandActor', 'checkAuth'];
    const expected = (method: string, path: string) => ({
      name: `${handler}-${method}-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`,
      method, path, handler, access: method === 'post' ? [...access, 'csrf'] : access,
    });
    assert.deepEqual(emit(), [expected('post', write), expected('get', write), expected('get', alias)]);
  });

  it('compares literal paths and handlers and bounds names for long actions', async () => {
    const { options, emit } = fixture();
    const path = '/item/:"item-id"';
    for (const method of ['head', 'options', 'put', 'patch', 'delete', 'delete'])
      await updateRoutes({ ...options, route: `${method} ${path}` });
    await updateRoutes({ ...options, route: `delete ${path}`, webservice: false, action: 'x'.repeat(80) });
    const routes = emit();
    assert.equal(routes.length, 6);
    assert.equal(new Set(routes.map(route => route.name)).size, 6);
    assert.deepEqual(routes.map(route => route.access.includes('csrf')), [false, false, true, true, true, true]);
    assert.equal(routes[5].name.length, 100);
    assert.equal(routes[5].handler, 'GeneratedController-' + 'x'.repeat(80));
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
