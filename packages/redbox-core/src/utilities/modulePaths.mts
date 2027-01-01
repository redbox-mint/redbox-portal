import { createRequire } from 'node:module';

// Node 26 loads this synchronous ESM module from both CommonJS and ESM core builds.
export const coreModuleUrl = new URL('../', import.meta.url);
export const requireFromCore = createRequire(import.meta.url);
