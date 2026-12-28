interface ExpressModules {
  brandingDelivery: typeof import('../../../../src/http/express/brandingDelivery');
  login: typeof import('../../../../src/http/express/login');
  pageAssets: typeof import('../../../../src/http/express/pageAssets');
  pageHeaders: typeof import('../../../../src/http/express/pageHeaders');
  pages: typeof import('../../../../src/http/express/pages');
}

export function retainedModules(): {
  hashes: Record<string, string>;
  owner<K extends keyof ExpressModules>(name: K): ExpressModules[K];
  close(): Promise<void>;
};
