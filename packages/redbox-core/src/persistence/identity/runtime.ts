import type { IdentityRepositories } from './IdentityRepositories';
import { definePersistenceGroup } from '../groupRuntime';
import type { PersistenceOwner } from '../owner';
import { prismaDatabase } from '../runtime';

export interface IdentityPersistenceInput {
  assignPendingAccess(user: Record<string, unknown>): Promise<unknown>;
}

const matches = Symbol.for('@researchdatabox/redbox-core/identity-effects-match/v1');
type Binding = IdentityPersistenceInput | undefined;
type BoundRepositories = IdentityRepositories & { [matches]?: (candidate: Binding) => boolean };

function identityGroup(binding: Binding) {
  return definePersistenceGroup<BoundRepositories, PersistenceOwner>('identity', async app => {
    const { inspectIdentityPersistence } = require('./preflight') as typeof import('./preflight');
    const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
    (await inspectIdentityPersistence(app)).forEach(requirePersistenceIndex);
    const { prismaIdentityRepositories } =
      require('./PrismaIdentityRepositories') as typeof import('./PrismaIdentityRepositories');
    const repository = prismaIdentityRepositories(
      await prismaDatabase(app, 'mongodb'),
      async user => binding?.assignPendingAccess(user),
      async id => (require('../runtime') as typeof import('../runtime')).getBrandingRepository(app).getBrand({ id })
    );
    // Joining callers share the admitted repository, including across module reloads.
    return Object.defineProperty(repository, matches, { value: (candidate: Binding) => candidate === binding });
  });
}

const group = identityGroup(undefined);

function checkBinding(owner: PersistenceOwner, binding: Binding): void {
  if (!group.get(owner)[matches]?.(binding))
    throw new Error('Identity persistence effects are already bound to this application.');
}

export async function initializeIdentityPersistence(
  app: PersistenceOwner,
  input: IdentityPersistenceInput
): Promise<void> {
  if (typeof input?.assignPendingAccess !== 'function') throw new Error('Identity persistence requires an access writer.');
  await identityGroup(input).initialize(app);
  checkBinding(app, input);
}

export async function initializeOwnedIdentityPersistence(
  owner: PersistenceOwner,
  input?: IdentityPersistenceInput
): Promise<void> {
  await identityGroup(input).initializeOwned(owner);
  checkBinding(owner, input);
}

export const getIdentityRepositories: (owner: PersistenceOwner) => IdentityRepositories = group.get;
