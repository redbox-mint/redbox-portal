import { HttpIdentity } from '../../authentication/HttpIdentity.js';
import { getIdentityRepositories } from '../../persistence/identity/runtime.js';
import { getGenerationRepository } from '../../persistence/generation/runtime.js';
import { getReferenceRepositories } from '../../persistence/reference/runtime.js';
import { userFromActor } from '../../http/actors.js';
import { createGeneration } from '../../generation/create.js';
import { GenerationError } from '../../model/generation/index.js';
import type { PortalApplicationContext } from './application.js';

export function portalGeneration({
  owner,
  config,
  data,
  log,
}: Pick<PortalApplicationContext, 'owner' | 'config' | 'data' | 'log'>) {
  let generation: ReturnType<typeof createGeneration> | undefined;
  return () => {
    if (!config.generation.enabled) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Drafting is disabled');
    if (generation) return generation;
    const ref = data.reference;
    const identity = new HttpIdentity(getIdentityRepositories(owner));
    const records = data.records.get();
    generation = createGeneration({
      config,
      log,
      repository: getGenerationRepository(owner),
      appConfigs: ref.appConfigs.get(),
      branding: ref.branding.get(),
      forms: ref.forms.get(),
      types: getReferenceRepositories(owner).recordTypes,
      roles: ref.roles.get(),
      translation: {
        t: (key, options, language, brand) => String(ref.translation.get().t(key, options, language, brand)),
      },
      async user(id, brandId) {
        const actor = await identity.session(id);
        if (!actor || actor.id !== id) return null;
        return userFromActor({ ...actor, roles: actor.roles.filter(role => !brandId || role.brandId === brandId) });
      },
      records: {
        getMeta: oid => records.getMeta(oid),
        hasViewAccess: (brand, user, roles, record) => records.hasViewAccess(brand, user, roles, record),
        hasEditAccess: (brand, user, roles, record) =>
          records.hasEditAccess(
            brand,
            user,
            roles.map(role => Object.assign({} as Record<string, unknown>, role)),
            record
          ),
      },
      queue: {
        now: async (name, value) => {
          const job = await data.queue.get().now(name, value);
          return String(job.attrs['_id'] ?? '');
        },
      },
    });
    return generation;
  };
}
