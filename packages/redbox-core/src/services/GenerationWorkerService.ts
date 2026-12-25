import type { GenerationOwner } from './generation/require-service';
import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getGenerationModelRepository as models } from '../persistence/generation-model/runtime';
import { authorizeRun } from './generation/authorize-run';
import { Services as services } from '../CoreService';
import { executeQueuedRun, type QueueJob, type WorkerInputs } from './generation/worker';
import { requireService } from './generation/require-service';
import type { GenerationProviderAdapter } from '../model/generation';

export namespace Services {
  export class GenerationWorkerService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['executeQueuedRun'];

    public async executeQueuedRun(job: QueueJob): Promise<void> {
      await executeQueuedRun(job, {
        runs: () => runStore(this.owner.persistence), profiles: () => profileStore(this.owner.persistence),
        models: () => models(this.owner.persistence), authorize: run => authorizeRun(this.owner, run),
        config: this.owner.config.generation,
        enabled: this.owner.config.generation.enabled,
        crypto: () => requireService<ReturnType<WorkerInputs['crypto']>>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']),
        knowledge: () => requireService<ReturnType<WorkerInputs['knowledge']>>(this.owner, 'generationknowledgeservice', ['retrieve']),
        schema: () => requireService<ReturnType<WorkerInputs['schema']>>(this.owner, 'generationschemaservice', ['buildProviderSchema', 'validateCandidate']),
        prompt: () => requireService<ReturnType<WorkerInputs['prompt']>>(this.owner, 'generationpromptservice', ['build']),
        provider: connection => requireService<{ get(id: string): GenerationProviderAdapter }>(this.owner,
          'generationproviderregistryservice', ['get']).get(connection.adapterId),
        resolve: ref => requireService<{ resolve(ref: string): Promise<string> }>(this.owner, 'generationsecretresolverservice', ['resolve']).resolve(ref),
      });
    }
  }
}
