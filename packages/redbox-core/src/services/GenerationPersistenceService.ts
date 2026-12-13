import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import type { Db } from 'mongodb';
import type { GenerationRunStatus } from '@researchdatabox/sails-ng-common';
import { Services as services } from '../CoreService';
import { canonicalHash, canonicalJson, GenerationError } from '../model/generation';
import { GENERATION_RUN_TRANSITIONS, type GenerationRunAttributes } from '../model/generation/GenerationRuns';
import type { RunChanges } from '../persistence/generation-run/GenerationRunRepository';

type ScopedModel<T> = {
  findOne(criteria: Record<string, unknown>): Promise<T | null>;
};

export { GENERATION_RUN_TRANSITIONS };

export namespace Services {
  export class GenerationPersistenceService extends services.Core.Service {
    protected override _exportedMethods = [
      'bootstrap', 'canonicalJson', 'canonicalHash', 'findOneScoped', 'transitionRun', 'ensureIndexes',
    ];

    public canonicalJson(value: unknown): string { return canonicalJson(value); }
    public canonicalHash(value: unknown): string { return canonicalHash(value); }

    public async bootstrap(): Promise<void> {
      if (sails.config.generation.enabled) {
        await this.ensureIndexes();
      }
    }

    public async findOneScoped<T>(model: ScopedModel<T>, brandId: string, criteria: Record<string, unknown>): Promise<T | null> {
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
      changes: RunChanges = {},
      expectedAttemptCount?: number,
      submissionToken?: string,
    ): Promise<GenerationRunAttributes> {
      const expected = (Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus])
        .filter(status => Object.hasOwn(GENERATION_RUN_TRANSITIONS, status) && GENERATION_RUN_TRANSITIONS[status].includes(nextStatus));
      if (!expected.length) {
        throw new GenerationError('GENERATION_INVALID_STATE', `Generation transition to ${nextStatus} is not allowed`);
      }
      const updated = await runStore().transition({ id: runId, brandId }, expected, nextStatus, changes, expectedAttemptCount, submissionToken);
      if (!updated) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation run state changed concurrently');
      }
      return updated;
    }

    public async ensureIndexes(): Promise<void> {
      if (!sails.config.generation.enabled) return;
      await runStore().repairRetention();
      const manager = GenerationFieldProvenance.getDatastore().manager as unknown as Db;
      const provenance = manager.collection(GenerationFieldProvenance.tableName);
      await provenance.createIndex(
        { brandId: 1, runId: 1, profileFieldId: 1 },
        { unique: true, name: 'generation_provenance_run_field' },
      );
    }
  }
}
