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
