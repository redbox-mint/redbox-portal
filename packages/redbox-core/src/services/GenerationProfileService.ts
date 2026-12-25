import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getKnowledgeRepository as knowledgeStore } from '../persistence/knowledge/runtime';
import { getGenerationModelRepository as models } from '../persistence/generation-model/runtime';
import { Services as services } from '../CoreService';
import { GenerationProfiles, checkProfileModel } from './generation/GenerationProfiles';

const stores = { profileStore: () => profileStore(), knowledgeStore: () => knowledgeStore(), models: () => models(), config: () => sails.config.generation };
export function requireProfileModel(brandId: string, id: string): Promise<void> {
  return checkProfileModel(stores, brandId, id);
}

export namespace Services {
  export class GenerationProfileService extends services.Core.Service {
    protected override _exportedMethods = [
      'validateDefinition', 'create', 'createDraft', 'updateDraft', 'publish', 'retire', 'resolvePublished',
    ];

    private readonly domain = new GenerationProfiles(stores);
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
