import { createRequire } from 'node:module';
import { sourcePath } from '../../support/source-paths.js';
const require = createRequire(import.meta.url);

type Declaration = { method: string; path: string; mutating?: boolean; sideEffecting?: boolean };

const recorder = require(
  sourcePath(import.meta.dirname, '../../../../../support/tooling/fastify-retirement/authorization-requests.cjs')
) as {
  registerPortal(port: number, root: string, declarations?: readonly Declaration[]): () => void;
  witness<T>(title: string, run: () => Promise<T>): Promise<T>;
  capture(port: number): () => string[];
};

export const {
  registerPortal: registerAuthorizationPortal,
  witness: authorizationWitness,
  capture: captureAuthorizationRequests,
} = recorder;
