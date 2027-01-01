import type { IdentityRepositories } from './IdentityRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';
import type { PersistenceOwner } from '../owner.js';

export interface IdentityPersistenceInput {
  assignPendingAccess(user: Record<string, unknown>): Promise<unknown>;
}
const inputKey = Symbol.for('@researchdatabox/redbox-core/identity-persistence-input/v1');
type IdentityOwner = PersistenceOwner & { readonly [inputKey]?: IdentityPersistenceInput };

const group = definePersistenceGroup<IdentityRepositories>('identity', async app => {
  const { inspectIdentityPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectIdentityPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaIdentityRepositories, identityRepositories } = await import('./PrismaIdentityRepositories.js');
  const pendingAccess = async (user: Record<string, unknown>) =>
    (app as IdentityOwner)[inputKey]?.assignPendingAccess(user);
  const branding = async (id: string) => {
    const { getBrandingRepository } = await import('../branding/runtime.js');
    return getBrandingRepository(app).getBrand({ id });
  };
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'identity');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlIdentityDocuments } = await import('./PostgresqlIdentityDocuments.js');
    return identityRepositories(
      postgresqlIdentityDocuments(await postgresqlPrismaDatabase(app, url)).documents,
      pendingAccess,
      branding
    );
  }
  return prismaIdentityRepositories(await prismaDatabase(app, 'mongodb'), pendingAccess, branding);
});

/** Bind application effects before acquisition; maintenance/read-only owners need no record writer. */
export function initializeIdentityPersistence(app: PersistenceOwner, input?: IdentityPersistenceInput): Promise<void> {
  const previous = (app as IdentityOwner)[inputKey];
  if (input && previous && previous !== input)
    return Promise.reject(new Error('Identity persistence effects are already bound to this application.'));
  if (input && !previous) Object.defineProperty(app, inputKey, { value: input });
  return group.initialize(app);
}
export const getIdentityRepositories = group.get;
