import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getKnowledgeRepository as knowledgeStore } from '../persistence/knowledge/runtime';
import { getGenerationModelRepository as models } from '../persistence/generation-model/runtime';
import path from 'node:path';
import { Services as services } from '../CoreService';
import type { BrandingModel } from '../model';
import { requireService } from './generation/require-service';
import { GenerationBootstrap, type BootstrapInputs } from './generation/GenerationBootstrap';
import type { BindingInput } from '../persistence/generation-profile/GenerationProfileRepository';

export namespace Services {
  export class GenerationBootstrapService extends services.Core.Service {
    protected override _exportedMethods = ['bootstrap'];

    public async bootstrap(brand: BrandingModel): Promise<void> {
      const config = sails.config.generation;
      if (!config.enabled || !config.bootstrap.enabled) return;
      const domain = new GenerationBootstrap({
        config: () => config, models: () => models(), knowledgeStore: () => knowledgeStore(), profileStore: () => profileStore(),
        modelService: () => requireService<ReturnType<BootstrapInputs['modelService']>>('generationmodelservice',
          ['createConnection', 'createDeployment', 'publishDeployment']),
        knowledge: () => requireService<ReturnType<BootstrapInputs['knowledge']>>('generationknowledgeservice',
          ['createCollection', 'createVersion', 'publish']),
        profiles: () => requireService<ReturnType<BootstrapInputs['profiles']>>('generationprofileservice',
          ['create', 'createDraft', 'updateDraft', 'publish']),
        bind: (id, input) => requireService<{ createOrUpdate(brandId: string, value: BindingInput): Promise<unknown> }>(
          'generationbindingservice', ['createOrUpdate']).createOrUpdate(id, input),
        warn: () => this.logger.warn('Skipped generation bootstrap item'),
      });
      await domain.bootstrap(String(brand.id), path.resolve(String(sails.config.bootstrap.bootstrapDataPath ?? 'bootstrap-data'), config.bootstrap.directory));
    }
  }
}
