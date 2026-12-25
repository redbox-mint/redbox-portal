import type { Provider } from './code';
import type { Runtime } from './convert';

export const maps = {
  Services: 'ServiceExports',
  Controllers: 'ControllerExports',
  WebserviceControllers: 'WebserviceControllerExports',
  Policies: 'Policies',
  Models: 'WaterlineModels',
} as const;

export function collisionCode(p: Provider) {
  if (p.kind === 'Services') return 'SERVICE_IDENTITY_REVIEW';
  if (p.kind === 'Models') return 'MODEL_IDENTITY_REVIEW';
  if (p.kind === 'Policies') return 'POLICY_IDENTITY_REVIEW';
  return 'CONTROLLER_IDENTITY_REVIEW';
}

// Only these five registries generate shims. Helper dependencies are private
// imports, and lifecycle callbacks have no include-all namespace.
export function providerCollisions(providers: Provider[], core?: Runtime) {
  const collisions = new Set<Provider>();
  if (!providers.length) return collisions;
  const runtime: Runtime = core ?? require('@researchdatabox/redbox-core');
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
  type Kind = keyof typeof maps;
  function register(kind: Kind, name: string, value: any, provider: Provider | null) {
    const controller = kind.endsWith('Controllers');
    const scope = controller ? 'Controllers' : kind;
    // Sails loads both controller directories together, keeping the path
    // and extension. Model shims explicitly overwrite globalId on both sides.
    const filename = controller ? (kind === 'WebserviceControllers' ? 'webservice/' : '') + name + '.js' : name;
    const identity = value?.identity ?? filename;
    const globalId = kind === 'Models' ? name : (value?.globalId ?? identity);
    reserve(kind + ':registry:' + name, provider);
    if (typeof identity !== 'string' || !identity || typeof globalId !== 'string' || !globalId) {
      if (provider) collisions.add(provider);
      return;
    }
    reserve(scope + ':identity:' + identity.replace(/\\/g, '/'), provider);
    // Models and services can both publish variables on the same global object.
    const globals = kind === 'Models' || kind === 'Services' ? 'Sails' : scope;
    reserve(globals + ':global:' + globalId, provider);
    if (controller) reserve('action:' + globalId.replace(/Controller\..+$/, ''), provider);
  }
  for (const kind of Object.keys(maps) as Kind[]) {
    const registry = runtime[maps[kind]];
    for (const [name, value] of Object.entries(registry)) register(kind, name, value, null);
  }
  for (const p of providers) if (Object.hasOwn(maps, p.kind)) register(p.kind as Kind, p.name, p.serviceIdentity, p);
  return collisions;
}
