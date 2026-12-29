const { expect } = require('chai');
const path = require('path');
const fs = require('fs');
const os = require('os');
const loadTs = require('../support/load-ts.cjs');
const addMethodGeneratorModule = loadTs(module, '../../src/generators/add-method');
const pathsModule = loadTs(module, '../../src/utils/paths');

describe('AddMethodGenerator', () => {
  let tempRoot: string;
  let coreTypesRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-test-'));
    coreTypesRoot = path.join(tempRoot, 'packages', 'redbox-core');

    fs.mkdirSync(path.join(coreTypesRoot, 'src', 'controllers'), { recursive: true });
    fs.mkdirSync(path.join(coreTypesRoot, 'src', 'services'), { recursive: true });
    fs.mkdirSync(path.join(coreTypesRoot, 'src', 'config'), { recursive: true });

    // Create mock index files
    fs.writeFileSync(
      path.join(coreTypesRoot, 'src', 'controllers', 'index.ts'),
      `
export const ControllerExports: Record<string, any> = {};
export const ControllerNames: string[] = [];
`
    );
    fs.writeFileSync(
      path.join(coreTypesRoot, 'src', 'services', 'index.ts'),
      `
export const ServiceExports: Record<string, any> = {};
`
    );

    // Create mock routes.config.ts
    fs.writeFileSync(
      path.join(coreTypesRoot, 'src', 'config', 'routes.config.ts'),
      `
export const routes: any = {
    '/': 'RenderViewController.render',
};
`
    );

    // Create mock auth.config.ts
    fs.writeFileSync(
      path.join(coreTypesRoot, 'src', 'config', 'auth.config.ts'),
      `
export const auth: any = {
    rules: [
        { path: '/', role: 'Guest', can_read: true },
    ],
};
`
    );

    // Create a mock package.json
    fs.writeFileSync(path.join(coreTypesRoot, 'package.json'), '{}');
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('defaults a bare route to GET and emits a callable native handler', async function () {
    this.timeout(30000);
    const ts = require('typescript') as typeof import('typescript');
    const file = path.join(coreTypesRoot, 'src', 'controllers', 'StatusController.ts');
    fs.writeFileSync(file, 'export class Status {}\n');
    const paths = pathsModule.resolvePaths({ root: tempRoot });
    await new addMethodGeneratorModule.AddMethodGenerator({
      file, method: 'show', route: '/status', root: tempRoot, paths,
    }).generate();

    // Resolve the same public package exports as the dev-tools consumer.
    const scope = path.join(tempRoot, 'node_modules', '@researchdatabox');
    fs.mkdirSync(scope, { recursive: true });
    fs.symlinkSync(path.dirname(require.resolve('@researchdatabox/redbox-core/package.json')),
      path.join(scope, 'redbox-core'), 'junction');
    const entry = path.join(coreTypesRoot, 'src', 'registration.ts');
    fs.writeFileSync(entry, `
      import type { RedboxExtension } from '@researchdatabox/redbox-core/extensions';
      import { handlers } from './controllers/StatusController';
      import { routes } from './config/extensionRoutes';
      export const registration = { apiVersion: 1, handlers, routes } satisfies RedboxExtension;
    `);
    const outDir = path.join(tempRoot, 'compiled');
    const program = ts.createProgram([entry], {
      strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
      rootDir: path.dirname(entry), outDir, noEmitOnError: true,
    });
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).to.deep.equal([]);
    const { registration } = require(path.join(outDir, 'registration.js'));
    expect(registration.routes).to.have.length(1);
    expect(registration.handlers).to.have.length(1);
    const [factory] = registration.handlers;
    expect(factory.name).to.equal('StatusController-show');
    expect(registration.routes[0]).to.include({ method: 'get', path: '/status', handler: factory.name });
    const responses: unknown[] = [];
    await factory.create()({}, { json: (value: unknown) => responses.push(value) }, () => {});
    expect(responses).to.deep.equal([{ data: { message: 'Action show in Status' } }]);
  });

  it('should add a method to an existing controller', async () => {
    const controllerPath = path.join(coreTypesRoot, 'src', 'controllers', 'TestController.ts');
    fs.writeFileSync(
      controllerPath,
      `
export class Test {
}
`
    );

    const paths = pathsModule.resolvePaths({ root: tempRoot });
    const generator = new addMethodGeneratorModule.AddMethodGenerator({
      file: controllerPath,
      method: 'newMethod',
      route: 'get /new-route',
      auth: ['Admin'],
      root: tempRoot,
      paths,
    });

    await generator.generate();

    const content = fs.readFileSync(controllerPath, 'utf-8');
    // console.log('CONTENT:', content);
    expect(content).to.contain('newMethod');
    expect(content).to.contain('TestController-newMethod');
    expect(content).to.contain('res.json(');

    const routesContent = fs.readFileSync(path.join(coreTypesRoot, 'src', 'config', 'extensionRoutes.ts'), 'utf-8');
    expect(routesContent).to.contain('/new-route');
    expect(routesContent).to.contain('TestController-newMethod');

    const authContent = fs.readFileSync(path.join(coreTypesRoot, 'src', 'config', 'auth.config.ts'), 'utf-8');
    expect(authContent).to.contain("{ path: '/new-route', role: 'Admin', can_read: true }");

    const indexContent = fs.readFileSync(path.join(coreTypesRoot, 'src', 'controllers', 'index.ts'), 'utf-8');
    expect(indexContent).to.contain("export * as TestControllerModule from './TestController'");
  });

  it('should add a method to an existing service', async () => {
    const servicePath = path.join(coreTypesRoot, 'src', 'services', 'TestService.ts');
    fs.writeFileSync(
      servicePath,
      `
export class Test {
}
`
    );

    const paths = pathsModule.resolvePaths({ root: tempRoot });
    const generator = new addMethodGeneratorModule.AddMethodGenerator({
      file: servicePath,
      method: 'newServiceMethod',
      root: tempRoot,
      paths,
    });

    await generator.generate();

    const content = fs.readFileSync(servicePath, 'utf-8');
    expect(content).to.contain('newServiceMethod');
    expect(content).to.contain('Method newServiceMethod in Test');

    const indexContent = fs.readFileSync(path.join(coreTypesRoot, 'src', 'services', 'index.ts'), 'utf-8');
    expect(indexContent).to.contain("export * as TestServiceModule from './TestService'");
  });
});
