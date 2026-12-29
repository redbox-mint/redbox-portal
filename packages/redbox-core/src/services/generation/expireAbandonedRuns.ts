import type { GenerationRunRepository } from '../../persistence/generation-run/GenerationRunRepository';

export async function expireAbandonedRuns(store: Pick<GenerationRunRepository, 'expired' | 'settle'>): Promise<void> {
  const expiredAt = new Date().toISOString();
  for (const run of await store.expired(expiredAt)) {
    // Preserve the closed graph and the observed lease across both writes.
    if (run.status === 'committing') {
      if (run.commitLeaseExpiresAt && !(Date.parse(run.commitLeaseExpiresAt) <= Date.parse(expiredAt))) continue;
      const released = await store.settle(run, expiredAt, 'completed');
      if (released) await store.settle(released, expiredAt, 'expired');
    } else if (run.status === 'running' || run.status === 'validating') {
      const failed = await store.settle(run, expiredAt, 'failed');
      if (failed) await store.settle(failed, expiredAt, 'expired');
    } else {
      await store.settle(run, expiredAt, run.status === 'cancelRequested' ? 'cancelled' : 'expired');
    }
  }
}
