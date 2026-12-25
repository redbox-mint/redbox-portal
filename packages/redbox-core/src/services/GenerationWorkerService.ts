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
    protected override _exportedMethods = ['executeQueuedRun'];

    public async executeQueuedRun(job: QueueJob): Promise<void> {
      await executeQueuedRun(job, {
        runs: runStore, profiles: profileStore, models, authorize: authorizeRun,
        config: sails.config.generation,
        // The comparison host historically accepts already queued work.
        enabled: true,
        crypto: () => requireService<ReturnType<WorkerInputs['crypto']>>('generationcryptoservice', ['encrypt', 'decrypt']),
        knowledge: () => requireService<ReturnType<WorkerInputs['knowledge']>>('generationknowledgeservice', ['retrieve']),
        schema: () => requireService<ReturnType<WorkerInputs['schema']>>('generationschemaservice', ['buildProviderSchema', 'validateCandidate']),
        prompt: () => requireService<ReturnType<WorkerInputs['prompt']>>('generationpromptservice', ['build']),
        provider: connection => requireService<{ get(id: string): GenerationProviderAdapter }>(
          'generationproviderregistryservice', ['get']).get(connection.adapterId),
        resolve: ref => requireService<{ resolve(ref: string): Promise<string> }>('generationsecretresolverservice', ['resolve']).resolve(ref),
      });
    }
  }
}
