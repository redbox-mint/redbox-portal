import type { GenerationConfig } from '../../config/generationDefaults';
import type { PortalDomainConfiguration } from '../../configuration/PortalDomainConfiguration';
import { GenerationError } from '../../model/generation';
import type { PersistenceOwner } from '../../persistence/owner';
import { getGenerationModelRepository } from '../../persistence/generation-model/runtime';
import { getGenerationProfileRepository } from '../../persistence/generation-profile/runtime';
import { getGenerationRunRepository } from '../../persistence/generation-run/runtime';
import { getKnowledgeRepository } from '../../persistence/knowledge/runtime';
import { getIdentityRepositories, getReferenceRepositories } from '../../persistence/runtime';
import { GenerationProfileAdmin } from '../../services/generation/GenerationProfileAdmin';
import { GenerationProfiles } from '../../services/generation/GenerationProfiles';
import { GenerationPrompt } from '../../services/generation/Prompt';
import { GenerationSchema } from '../../services/generation/Schema';
import { validateAnswers } from '../../services/generation/validateAnswers';
import { retrieve } from '../../services/generation/retrieve';
import type { portalDataPlan } from './data';
import type { portalGenerationModels } from './generationModels';

type Owner = PersistenceOwner & { config: Pick<PortalDomainConfiguration, 'workflow' | 'reusableFormDefinitions'> & { generation: GenerationConfig } };
type Data = Pick<ReturnType<typeof portalDataPlan>, 'reference'>;

export function portalGenerationProfiles(owner: Owner, data: Data, models: ReturnType<typeof portalGenerationModels>) {
  const config = owner.config.generation;
  const ref = data.reference;
  return (brandId: string, signal?: AbortSignal, request?: unknown) => {
    const brand = (id: string) => {
      if (!id || id !== brandId) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid profile scope');
      const row = ref.branding.get().getBrandById(id);
      if (!row?.name || String(row.id) !== id) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Unknown brand');
      return row;
    };
    const label = (key: string, name: string) => String(ref.translation.get().t(key, undefined, 'en', name));
    const translate = (id: string, key: string) => label(key, brand(id).name);
    const stores = {
      brandId, config: () => config,
      profileStore: () => getGenerationProfileRepository(owner),
      knowledgeStore: () => getKnowledgeRepository(owner),
      models: () => getGenerationModelRepository(owner),
    };
    const profiles = new GenerationProfiles(stores);
    const trials = models(brandId, signal, request);
    return new GenerationProfileAdmin({
      ...stores, brand, label, translate, validateAnswers,
      admin: row => ref.roles.get().getAdmin(row),
      types: id => getReferenceRepositories(owner).recordTypes.listForBrand(id),
      forms: () => ref.forms.get(),
      workflow: () => owner.config.workflow,
      reusable: () => owner.config.reusableFormDefinitions,
      actor: async id => {
        const user = await getIdentityRepositories(owner).one('user', { id }, { populate: ['roles'] });
        if (!user || String(user.id) !== id || !user.roles?.some(role => {
          if (!role || typeof role !== 'object') return false;
          const branding: unknown = Reflect.get(role, 'branding');
          return String(branding && typeof branding === 'object' ? Reflect.get(branding, 'id') : branding) === brandId;
        })) return undefined;
        return { name: user.name };
      },
      runStore: () => getGenerationRunRepository(owner),
      profiles: () => profiles,
      schema: () => new GenerationSchema(() => config.provider.maxResponseBytes),
      prompt: () => new GenerationPrompt(translate),
      knowledge: () => ({ retrieve: (id, ids, tags, limits) =>
        retrieve(stores.knowledgeStore, id, ids, tags, limits, new Date(), config.context.maxChunkBytes) }),
      trials: () => trials,
      checkConnection: async row => { await trials.safeConnection(row); },
    });
  };
}
