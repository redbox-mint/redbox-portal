import type { Provider } from './code';

// include-all/lib/help-build-dictionary assigns globalId before lowercasing
// the identity. Only the export registry uses the original filename.
export function serviceNames(provider: Pick<Provider, 'name' | 'serviceIdentity'>) {
  const raw = provider.serviceIdentity?.identity ?? provider.name;
  return { identity: raw.toLowerCase(), globalId: provider.serviceIdentity?.globalId ?? raw };
}

export function serviceProvider(providers: Provider[], ref: string, bare: boolean) {
  return providers.find(p => p.kind === 'Services' && serviceNames(p)[bare ? 'globalId' : 'identity'] === ref);
}

// The core loader generates its shims from this registry. Reserve the registry
// filename, Sails identity and global separately, using the actual exports to
// account for services which override either Sails name.
export function serviceCollisions(services: Provider[]) {
  const collisions = new Set<Provider>();
  if (!services.length) return collisions;
  const registry = require('@researchdatabox/redbox-core').ServiceExports;
  const owners = new Map<string, Provider | null>();
  function reserve(name: string, provider: Provider | null) {
    const key = name.toLowerCase();
    if (!owners.has(key)) owners.set(key, provider);
    else if (provider) {
      collisions.add(provider);
      const previous = owners.get(key);
      if (previous) collisions.add(previous);
    }
  }
  function register({ name, serviceIdentity }: Pick<Provider, 'name' | 'serviceIdentity'>, provider: Provider | null) {
    const { identity, globalId } = serviceNames({ name, serviceIdentity });
    reserve('registry:' + name, provider);
    reserve('identity:' + identity, provider);
    reserve('global:' + globalId, provider);
  }
  for (const name of Object.keys(registry)) register({ name, serviceIdentity: registry[name] }, null);
  for (const service of services) register(service, service);
  return collisions;
}
