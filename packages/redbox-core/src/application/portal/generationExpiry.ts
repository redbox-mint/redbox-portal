import { getGenerationRunRepository, type GenerationOwner } from '../../persistence/generation-run/runtime';
import { runAcceptedPersistenceWork } from '../../persistence/runtime';
import { expireAbandonedRuns } from '../../services/generation/expireAbandonedRuns';

export function portalGenerationExpiry(owner: GenerationOwner) {
  async function deliver(operation: () => Promise<void>) {
    try {
      await runAcceptedPersistenceWork(owner, operation);
    } catch {
      // Agenda persists failure messages. Never attach the driver exception.
      throw new Error('Generation maintenance failed');
    }
  }
  return {
    async bootstrap() {
      if (owner.config.generation.enabled)
        await deliver(() => getGenerationRunRepository(owner).repairRetention());
    },
    jobs: {
      // Disabled generation still needs to settle work admitted before the switch.
      'generationrunservice.expireAbandonedRuns': async () => {
        await deliver(() => expireAbandonedRuns(getGenerationRunRepository(owner)));
      },
    },
  };
}
