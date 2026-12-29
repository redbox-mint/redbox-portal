import type { GenerationOwner } from './generation/require-service';
import { getIdentityRepositories } from '../persistence/runtime';
import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getKnowledgeRepository as knowledgeStore } from '../persistence/knowledge/runtime';
import { getGenerationModelRepository as modelRepository } from '../persistence/generation-model/runtime';
import { getReferenceRepositories } from '../persistence/runtime';
import { GenerationProfileAdmin } from './generation/GenerationProfileAdmin';
import { Services as services } from '../CoreService';
import { requireService } from './generation/require-service';
export { profileCopySchema, profileCreateSchema, profileSaveSchema } from './generation/profile-admin-validation';
import type { Services as Profiles } from './GenerationProfileService';
import type { Services as Models } from './GenerationModelService';
import type { Services as Schemas } from './GenerationSchemaService';
import type { Services as Prompts } from './GenerationPromptService';
import type { Services as Context } from './GenerationContextService';
import type { Services as Knowledge } from './GenerationKnowledgeService';

export namespace Services {
  export class GenerationProfileAdminService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['overview', 'create', 'save', 'publish', 'newVersion', 'duplicate', 'discard', 'remove', 'retire', 'runTests', 'validate', 'catalog'];
    private readonly domain = new GenerationProfileAdmin({
      config: () => this.owner.config.generation, workflow: () => this.owner.config.workflow,
      reusable: () => this.owner.config.reusableFormDefinitions,
      models: () => modelRepository(this.owner.persistence), knowledgeStore: () => knowledgeStore(this.owner.persistence),
      profileStore: () => profileStore(this.owner.persistence), runStore: () => runStore(this.owner.persistence),
      brand: id => this.owner.brand(id),
      admin: brand => this.owner.admin(brand),
      translate: (_id, key) => this.owner.translate(key),
      label: (key, name) => this.owner.translate(key, name),
      types: id => getReferenceRepositories(this.owner.persistence).recordTypes.listForBrand(id),
      forms: () => this.owner.forms,
      actor: id => getIdentityRepositories(this.owner.persistence).one('user', { id }),
      dispatch: () => this,
      profiles: () => requireService<Profiles.GenerationProfileService>(this.owner, 'generationprofileservice', ['validateDefinition']),
      schema: full => requireService<Schemas.GenerationSchemaService>(this.owner, 'generationschemaservice', full ? ['buildProviderSchema', 'validateCandidate'] : ['validateCandidate']),
      prompt: () => requireService<Prompts.GenerationPromptService>(this.owner, 'generationpromptservice', ['build']),
      knowledge: () => requireService<Knowledge.GenerationKnowledgeService>(this.owner, 'generationknowledgeservice', ['retrieve']),
      validateAnswers: (definition, answers) => requireService<Context.GenerationContextService>(this.owner, 'generationcontextservice', ['validateAnswers']).validateAnswers(definition, answers),
      trials: () => requireService<Models.GenerationModelService>(this.owner, 'generationmodelservice', ['testProfileRequests']),
    });
    public catalog(...args: Parameters<GenerationProfileAdmin['catalog']>): ReturnType<GenerationProfileAdmin['catalog']> {
      return this.domain.catalog(...args);
    }
    public validate(...args: Parameters<GenerationProfileAdmin['validate']>): ReturnType<GenerationProfileAdmin['validate']> {
      return this.domain.validate(...args);
    }
    public overview(...args: Parameters<GenerationProfileAdmin['overview']>): ReturnType<GenerationProfileAdmin['overview']> {
      return this.domain.overview(...args);
    }
    public create(...args: Parameters<GenerationProfileAdmin['create']>): ReturnType<GenerationProfileAdmin['create']> {
      return this.domain.create(...args);
    }
    public save(...args: Parameters<GenerationProfileAdmin['save']>): ReturnType<GenerationProfileAdmin['save']> {
      return this.domain.save(...args);
    }
    public publish(...args: Parameters<GenerationProfileAdmin['publish']>): ReturnType<GenerationProfileAdmin['publish']> {
      return this.domain.publish(...args);
    }
    public newVersion(...args: Parameters<GenerationProfileAdmin['newVersion']>): ReturnType<GenerationProfileAdmin['newVersion']> {
      return this.domain.newVersion(...args);
    }
    public duplicate(...args: Parameters<GenerationProfileAdmin['duplicate']>): ReturnType<GenerationProfileAdmin['duplicate']> {
      return this.domain.duplicate(...args);
    }
    public discard(...args: Parameters<GenerationProfileAdmin['discard']>): ReturnType<GenerationProfileAdmin['discard']> {
      return this.domain.discard(...args);
    }
    public remove(...args: Parameters<GenerationProfileAdmin['remove']>): ReturnType<GenerationProfileAdmin['remove']> {
      return this.domain.remove(...args);
    }
    public retire(...args: Parameters<GenerationProfileAdmin['retire']>): ReturnType<GenerationProfileAdmin['retire']> {
      return this.domain.retire(...args);
    }
    public runTests(...args: Parameters<GenerationProfileAdmin['runTests']>): ReturnType<GenerationProfileAdmin['runTests']> {
      return this.domain.runTests(...args);
    }
  }
}
