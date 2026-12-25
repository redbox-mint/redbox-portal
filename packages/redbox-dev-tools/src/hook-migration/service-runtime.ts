import { providerCollisions } from './provider-names';
import { serviceProvider, serviceNames } from './service-names';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Blocked } from './bootstrap';
import type { Provider } from './code';
import { Config, visitValues } from './static-config';

// include-all derives globalId before lowercasing identity. A service that
// explicitly sets identity can therefore lose its filename-based global.
export async function verifyServiceRuntime(build: string, providers: Provider[], config: Config) {
  const migrated = providers.filter(p => p.kind === 'Services');
  const names = migrated.map(p => p.name);
  if (!names.length) return;
  const registry = require(build).ServiceExports;
  const actual = migrated.map(p => {
    const service = registry?.[p.name];
    if (
      !service ||
      [service.identity, service.globalId].some(id => id !== undefined && (typeof id !== 'string' || !id))
    )
      throw new Blocked('SERVICE_IDENTITY_REVIEW ' + p.name);
    return { ...p, serviceIdentity: service };
  });
  for (const collision of providerCollisions(actual)) throw new Blocked('SERVICE_IDENTITY_REVIEW ' + collision.name);
  const load = createRequire(require.resolve('@researchdatabox/redbox-core'));
  const root = fs.mkdtempSync(path.join(build, '.service-check-'));
  const generated = path.join(root, 'generated'),
    services = path.join(root, 'services');
  fs.mkdirSync(generated);
  fs.mkdirSync(services);
  // Both directories are two levels below the compiled package. Load only
  // hook shims, leaving unrelated portal services and infrastructure offline.
  await load('./loader').generateServiceShims(
    generated,
    Object.fromEntries(names.map(name => [name, { module: '../..' }]))
  );
  for (const name of names) fs.renameSync(path.join(generated, name + '.js'), path.join(services, name + '.js'));
  const app = new (load('sails').Sails)();
  app.config = { paths: { services }, globals: { services: false } };
  app.modules = load('sails/lib/hooks/moduleloader')(app);
  const hook = load('sails/lib/hooks/services')(app);
  hook.configure();
  await new Promise<void>((resolve, reject) =>
    hook.loadModules((error?: Error) => (error ? reject(error) : resolve()))
  );
  const records = new (load('./services/RecordsService').Services.Records)();
  const globals = new Map<string, PropertyDescriptor | undefined>();
  function expose(name: string, value: unknown) {
    if (globals.has(name)) return;
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    // No awaits while temporary bindings are installed. Only expose the
    // reviewed names, never arbitrary global keys supplied by a module.
    expose('sails', app);
    const ids = new Set<string>();
    for (const provider of migrated) {
      const name = provider.name;
      const expected = serviceNames(provider);
      const service = app.services[expected.identity];
      if (
        !service ||
        service.identity !== expected.identity ||
        (provider.serviceIdentity && service.globalId !== expected.globalId) ||
        service !== require(build).ServiceExports[name] ||
        typeof service.globalId !== 'string' ||
        ids.has(service.globalId) ||
        Object.hasOwn(globalThis, service.globalId)
      )
        throw new Blocked('SERVICE_IDENTITY_REVIEW ' + name);
      ids.add(service.globalId);
    }
    visitValues(config, (keys, value) => {
      const key = keys.at(-1);
      if ((key !== 'function' && key !== 'fnName') || typeof value !== 'string') return;
      // RecordsService evaluates its input. Only pass the two simple member
      // access forms already checked by verifyConfig.
      const match = /^(sails\.services\.)?([A-Za-z_]\w*)\.([A-Za-z_$][\w$]*)$/.exec(value);
      if (!match) throw new Blocked('DYNAMIC_REFERENCE');
      const provider = serviceProvider(providers, match[2], key === 'function' && !match[1]);
      if (!provider) return;
      const { identity, globalId: name } = serviceNames(provider);
      const service = app.services[identity];
      const method = service[match[3]];
      if (key === 'fnName') {
        if (typeof method !== 'function' || app.services[match[2]] !== service) throw new Blocked('MISSING_JOB');
        return;
      }
      if (!match[1]) {
        if (service.globalId !== name || match[2] !== name || name === 'sails') throw new Blocked('MISSING_TRIGGER');
        expose(name, service);
      }
      try {
        if (records.configuredHookFunction({ function: value }, 'create', 'before') !== method) throw Error();
      } catch {
        throw new Blocked('MISSING_TRIGGER');
      }
    });
  } finally {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}
