import { initializePersistence } from '@researchdatabox/redbox-core';

// Each test owns a disposable Sails app. Install only the identity group it exercises.
export async function identityFixture(repository: {
  one?: (entity: string, query: unknown, options: unknown) => Promise<unknown>;
  list?: (entity: string, query: unknown, options: unknown) => Promise<unknown[]>;
}) {
  const app = { ...Reflect.get(globalThis, 'sails'), config: { ...Reflect.get(globalThis, 'sails')?.config } };
  Reflect.set(globalThis, 'sails', app);
  await initializePersistence(app);
  Reflect.set(app, Symbol.for('@researchdatabox/redbox-core/persistence-groups/v1'), new Map([['identity', { repository }]]));
}
