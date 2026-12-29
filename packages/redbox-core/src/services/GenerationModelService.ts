import type { GenerationOwner } from './generation/require-service';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getGenerationModelRepository as models } from '../persistence/generation-model/runtime';
import { Services as services } from '../CoreService';
import { GenerationModels, type RegistryLike, type SecretResolverLike } from './generation/GenerationModels';
import { requireService } from './generation/require-service';

export namespace Services {
  export class GenerationModelService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = [
      'createConnection', 'safeConnection', 'createDeployment', 'testDeployment', 'publishDeployment',
      'testProfileRequests', 'adminOverview', 'saveAdminConnection', 'testConnectionDraft', 'createModel', 'newDeploymentVersion',
      'updateDeploymentDraft', 'retireDeployment', 'tryPrompt', 'deleteConnection', 'discardDeployment', 'deleteModel',
    ];

    private readonly domain = new GenerationModels({
      config: () => this.owner.config.generation,
      models: () => models(this.owner.persistence),
      profiles: () => profileStore(this.owner.persistence),
      registry: full => requireService<RegistryLike>(this.owner, 'generationproviderregistryservice', full ? ['get', 'list'] : ['get']),
      resolver: full => requireService<SecretResolverLike>(this.owner, 'generationsecretresolverservice', full ? ['resolve', 'status', 'schemes'] : ['resolve', 'status']),
      writeKey: (brand, key, value) => this.owner.writeKey(brand, key, value),
      cooldown: new Map(),
      retain: action => Promise.resolve().then(action),
    });

    public createConnection(...args: Parameters<GenerationModels['createConnection']>): ReturnType<GenerationModels['createConnection']> {
      return this.domain.createConnection(...args);
    }

    public safeConnection(...args: Parameters<GenerationModels['safeConnection']>): ReturnType<GenerationModels['safeConnection']> {
      return this.domain.safeConnection(...args);
    }

    public createDeployment(...args: Parameters<GenerationModels['createDeployment']>): ReturnType<GenerationModels['createDeployment']> {
      return this.domain.createDeployment(...args);
    }

    public testDeployment(...args: Parameters<GenerationModels['testDeployment']>): ReturnType<GenerationModels['testDeployment']> {
      return this.domain.testDeployment(...args);
    }

    public publishDeployment(...args: Parameters<GenerationModels['publishDeployment']>): ReturnType<GenerationModels['publishDeployment']> {
      return this.domain.publishDeployment(...args);
    }

    public saveAdminConnection(...args: Parameters<GenerationModels['saveAdminConnection']>): ReturnType<GenerationModels['saveAdminConnection']> {
      return this.domain.saveAdminConnection(...args);
    }

    public testConnectionDraft(...args: Parameters<GenerationModels['testConnectionDraft']>): ReturnType<GenerationModels['testConnectionDraft']> {
      return this.domain.testConnectionDraft(...args);
    }

    public createModel(...args: Parameters<GenerationModels['createModel']>): ReturnType<GenerationModels['createModel']> {
      return this.domain.createModel(...args);
    }

    public newDeploymentVersion(...args: Parameters<GenerationModels['newDeploymentVersion']>): ReturnType<GenerationModels['newDeploymentVersion']> {
      return this.domain.newDeploymentVersion(...args);
    }

    public updateDeploymentDraft(...args: Parameters<GenerationModels['updateDeploymentDraft']>): ReturnType<GenerationModels['updateDeploymentDraft']> {
      return this.domain.updateDeploymentDraft(...args);
    }

    public retireDeployment(...args: Parameters<GenerationModels['retireDeployment']>): ReturnType<GenerationModels['retireDeployment']> {
      return this.domain.retireDeployment(...args);
    }

    public deleteConnection(...args: Parameters<GenerationModels['deleteConnection']>): ReturnType<GenerationModels['deleteConnection']> {
      return this.domain.deleteConnection(...args);
    }

    public discardDeployment(...args: Parameters<GenerationModels['discardDeployment']>): ReturnType<GenerationModels['discardDeployment']> {
      return this.domain.discardDeployment(...args);
    }

    public deleteModel(...args: Parameters<GenerationModels['deleteModel']>): ReturnType<GenerationModels['deleteModel']> {
      return this.domain.deleteModel(...args);
    }

    public adminOverview(...args: Parameters<GenerationModels['adminOverview']>): ReturnType<GenerationModels['adminOverview']> {
      return this.domain.adminOverview(...args);
    }

    public testProfileRequests(...args: Parameters<GenerationModels['testProfileRequests']>): ReturnType<GenerationModels['testProfileRequests']> {
      return this.domain.testProfileRequests(...args);
    }

    public tryPrompt(...args: Parameters<GenerationModels['tryPrompt']>): ReturnType<GenerationModels['tryPrompt']> {
      return this.domain.tryPrompt(...args);
    }
  }
}
