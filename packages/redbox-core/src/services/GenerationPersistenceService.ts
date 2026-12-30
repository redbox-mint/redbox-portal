import type { GenerationRunStatus } from '@researchdatabox/sails-ng-common';
import type { GenerationRepository } from '../persistence/generation/GenerationRepository.js';
import { canonicalHash, canonicalJson, GenerationError } from '../model/generation/index.js';
import type { GenerationRunAttributes } from '../model/storage/GenerationRun.js';

type ScopedModel<T> = {
  findOne(criteria: Record<string, unknown>): Promise<T | null>;
};

export const GENERATION_RUN_TRANSITIONS: Readonly<Record<GenerationRunStatus, readonly GenerationRunStatus[]>> = {
  draft: ['queued', 'cancelled', 'expired'],
  queued: ['running', 'cancelRequested', 'failed', 'expired'],
  running: ['validating', 'cancelRequested', 'failed'],
  validating: ['completed', 'failed', 'cancelRequested'],
  completed: ['committing', 'expired'],
  failed: ['queued', 'expired'],
  cancelRequested: ['cancelled', 'failed'],
  cancelled: [],
  committing: ['committed', 'completed'],
  committed: [],
  expired: [],
};

export namespace Services {
  export class GenerationPersistenceService {
    constructor(private readonly repository: Pick<GenerationRepository, 'GenerationRun'>) {}

    public canonicalJson(value: unknown): string {
      return canonicalJson(value);
    }
    public canonicalHash(value: unknown): string {
      return canonicalHash(value);
    }

    public async findOneScoped<T>(
      model: ScopedModel<T>,
      brandId: string,
      criteria: Record<string, unknown>
    ): Promise<T | null> {
      if (!brandId.trim()) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'A generation brand scope is required');
      }
      return model.findOne({ ...criteria, brandId });
    }

    public async transitionRun(
      brandId: string,
      runId: string,
      expectedStatus: GenerationRunStatus | GenerationRunStatus[],
      nextStatus: GenerationRunStatus,
      changes: Partial<GenerationRunAttributes> = {},
      expectedAttemptCount?: number
    ): Promise<GenerationRunAttributes> {
      const expected = (Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus]).filter(status =>
        GENERATION_RUN_TRANSITIONS[status]?.includes(nextStatus)
      );
      if (!expected.length) {
        throw new GenerationError('GENERATION_INVALID_STATE', `Generation transition to ${nextStatus} is not allowed`);
      }
      const criteria: Record<string, unknown> = {
        id: runId,
        brandId,
        status: expected.length === 1 ? expected[0] : { in: expected },
      };
      if (expectedAttemptCount !== undefined) criteria.attemptCount = expectedAttemptCount;
      const updated = await this.repository.GenerationRun.updateOne(criteria, { ...changes, status: nextStatus });
      if (!updated) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation run state changed concurrently');
      }
      return updated;
    }
  }
}
