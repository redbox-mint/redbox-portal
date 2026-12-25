import type { GenerationOwner } from './generation/require-service';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getKnowledgeRepository as knowledgeStore } from '../persistence/knowledge/runtime';
import { getGenerationModelRepository as models } from '../persistence/generation-model/runtime';
import { Services as services } from '../CoreService';
import { GenerationProfiles, checkProfileModel } from './generation/GenerationProfiles';

const stores = (owner: GenerationOwner) => ({ profileStore: () => profileStore(owner.persistence), knowledgeStore: () => knowledgeStore(owner.persistence), models: () => models(owner.persistence), config: () => owner.config.generation });
export function requireProfileModel(owner: GenerationOwner, brandId: string, id: string): Promise<void> {
  return checkProfileModel(stores(owner), brandId, id);
}

export namespace Services {
  export class GenerationProfileService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); this.domain = new GenerationProfiles(stores(owner)); }

    protected override _exportedMethods = [
      'validateDefinition', 'create', 'createDraft', 'updateDraft', 'publish', 'retire', 'resolvePublished',
    ];

    private readonly domain: GenerationProfiles;
    public validateDefinition(...args: Parameters<GenerationProfiles['validateDefinition']>): ReturnType<GenerationProfiles['validateDefinition']> {
      return this.domain.validateDefinition(...args);
    }
    public create(...args: Parameters<GenerationProfiles['create']>): ReturnType<GenerationProfiles['create']> {
      return this.domain.create(...args);
    }
    public createDraft(...args: Parameters<GenerationProfiles['createDraft']>): ReturnType<GenerationProfiles['createDraft']> {
      return this.domain.createDraft(...args);
    }
    public updateDraft(...args: Parameters<GenerationProfiles['updateDraft']>): ReturnType<GenerationProfiles['updateDraft']> {
      return this.domain.updateDraft(...args);
    }
    public publish(...args: Parameters<GenerationProfiles['publish']>): ReturnType<GenerationProfiles['publish']> {
      return this.domain.publish(...args);
    }
    public retire(...args: Parameters<GenerationProfiles['retire']>): ReturnType<GenerationProfiles['retire']> {
      return this.domain.retire(...args);
    }
    public resolvePublished(...args: Parameters<GenerationProfiles['resolvePublished']>): ReturnType<GenerationProfiles['resolvePublished']> {
      return this.domain.resolvePublished(...args);
    }
  }
}
