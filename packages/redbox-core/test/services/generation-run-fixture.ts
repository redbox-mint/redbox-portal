import { repositoryFixtures } from '../helpers/repositoryFixtures';
import sinon from 'sinon';
import * as runtime from '../../src/persistence/generation-run/runtime';
import type { GenerationRunRepository } from '../../src/persistence/generation-run/GenerationRunRepository';
import { requireRepositoryRows } from '../../src/services/generation/require-service';

import type { GenerationOwner } from '../../src/services/generation/require-service';
import { generationDefaults } from '../../src/config/generationDefaults';
import { BrandingModel } from '../../src/model/storage/BrandingModel';

export function generationOwner(): GenerationOwner & { services: Record<string, object> } {
  const log = {
    crit: sinon.stub(), error: sinon.stub(), warn: sinon.stub(), debug: sinon.stub(), info: sinon.stub(),
    verbose: sinon.stub(), silly: sinon.stub(), blank: sinon.stub(), trace: sinon.stub(), log: sinon.stub(),
    fatal: sinon.stub(), silent: sinon.stub(),
  };
  const config: GenerationOwner['config'] = {
    generation: generationDefaults(), bootstrap: {}, workflow: {}, reusableFormDefinitions: {},
  };
  const unexpected = (): never => { throw new Error('Unexpected generation fixture dependency'); };
  return {
    log, config, persistence: { config, log }, services: {},
    forms: { getFormByName: unexpected, listForms: unexpected, buildClientFormConfig: unexpected },
    brand: id => Object.assign(new BrandingModel(), { id, name: 'default' }),
    admin: unexpected, translate: key => key, readKey: unexpected, writeKey: unexpected,
  };
}

// Preserve the original in-memory race hooks. Physical predicates are tested separately on Mongo.
export function installRunFixture(owner?: import('../../src/services/generation/require-service').GenerationOwner) {
  const active = ['draft', 'queued', 'running', 'validating', 'cancelRequested', 'completed', 'committing'];
  const repo: GenerationRunRepository = {
    draft: async input =>
      repositoryFixtures.GenerationRun.create({
        ...input,
        status: 'draft',
        phase: 'context',
        attemptCount: 0,
        admissionPending: false,
        retryable: false,
      }).fetch(),
    run: async input => repositoryFixtures.GenerationRun.findOne(input),
    async abandon({ id, brandId }) {
      const row = await repositoryFixtures.GenerationRun.destroyOne({ id, brandId, status: 'draft', attemptCount: 0 });
      if (row) await repositoryFixtures.GenerationRunArtifact.destroyOne({ brandId, runId: id });
      return !!row;
    },
    profileUsage: async (brandId, profileVersionId) => repositoryFixtures.GenerationRun.count({ brandId, profileVersionId }),
    count: async (brandId, user, since) =>
      repositoryFixtures.GenerationRun.count({
        brandId,
        ...(user ? { initiatedByUserId: user } : {}),
        ...(since
          ? { createdAt: { '>=': since } }
          : { or: [{ status: { in: active } }, { status: 'failed', admissionPending: true }] }),
      }),
    transition: async (scope, expected, status, changes, attemptCount, submissionToken) =>
      repositoryFixtures.GenerationRun.updateOne({
        ...scope,
        ...(submissionToken ? { submissionToken } : {}),
        status: expected.length === 1 ? expected[0] : { in: expected },
        ...(attemptCount === undefined ? {} : { attemptCount }),
      }).set({
        ...changes,
        status,
        ...(['queued', 'cancelled', 'expired'].includes(status)
          ? { submissionToken: null, admissionPending: false }
          : {}),
      }),
    async acknowledge(scope, queueJobId) {
      await repositoryFixtures.GenerationRun.updateOne({ ...scope, status: 'queued' }).set({ queueJobId });
    },
    reserve: async ({ id, brandId, status, attemptCount }, submissionToken, executing) =>
      !!(await repositoryFixtures.GenerationRun.updateOne({
        id,
        brandId,
        status,
        attemptCount,
        submissionToken: null,
      }).set({ submissionToken, admissionPending: executing && status === 'failed' })),
    ownsSubmission: async ({ id, brandId, status, attemptCount }, submissionToken) =>
      !!(await repositoryFixtures.GenerationRun.findOne({ id, brandId, status, attemptCount, submissionToken })),
    async release({ id, brandId, status, attemptCount }, submissionToken) {
      await repositoryFixtures.GenerationRun.updateOne({ id, brandId, status, attemptCount, submissionToken }).set({
        submissionToken: null,
        admissionPending: false,
      });
    },
    async revokeCancelled() {
      /* The in-memory fixture has no separate artifact lease. */
    },
    expired: async before =>
      requireRepositoryRows(
        await repositoryFixtures.GenerationRun.find({ artifactExpiresAt: { '<=': before }, status: { in: [...active, 'failed'] } }),
        'GenerationRun'
      ),
    settle: async (run, before, status) =>
      repositoryFixtures.GenerationRun.updateOne({
        id: run.id,
        brandId: run.brandId,
        status: run.status,
        attemptCount: run.attemptCount,
        artifactExpiresAt: { '<=': before },
        ...(['committing', 'completed'].includes(run.status)
          ? { commitToken: run.commitToken ?? null, commitLeaseExpiresAt: run.commitLeaseExpiresAt ?? null }
          : {}),
      }).set({
        status,
        retryable: false,
        admissionPending: false,
        ...(status === 'failed'
          ? { errorCode: 'GENERATION_ARTIFACT_EXPIRED', errorSummary: 'Generation context expired' }
          : {}),
      }),
    claim: async (run, receipt, targetOid) =>
      repositoryFixtures.GenerationRun.updateOne({
        id: run.id,
        brandId: run.brandId,
        status: run.status,
        attemptCount: run.attemptCount,
        commitToken: run.commitToken ?? null,
        commitLeaseExpiresAt: run.commitLeaseExpiresAt ?? null,
      }).set({
        ...receipt,
        status: 'committing',
        phase: 'saveCommit',
        targetDescriptor: { ...run.targetDescriptor, targetOid },
      }),
    renew: async (owner, commitLeaseExpiresAt) =>
      repositoryFixtures.GenerationRun.updateOne({ ...owner, status: 'committing' }).set({ commitLeaseExpiresAt }),
    finish: async (owner, committedAt) =>
      repositoryFixtures.GenerationRun.updateOne({ ...owner, status: 'committing' }).set(
        committedAt ? { status: 'committed', committedAt } : { status: 'completed', phase: 'population' }
      ),
    artifact: async input => repositoryFixtures.GenerationRunArtifact.findOne(input),
    async createArtifact(input) {
      await repositoryFixtures.GenerationRunArtifact.create(input).fetch();
    },
    replace: async ({ id, brandId, runId, ciphertext }, input) =>
      !!(await repositoryFixtures.GenerationRunArtifact.updateOne({ id, brandId, runId, ciphertext }).set(input)),
    async remove(input) {
      await repositoryFixtures.GenerationRunArtifact.destroy(input);
    },
    async repairRetention() {
      throw new Error('Use the real database for retention');
    },
  };
  sinon.stub(runtime, 'getGenerationRunRepository').callsFake(application => {
    if (owner && application !== owner.persistence) throw new Error('Unexpected generation persistence owner');
    return repo;
  });
}
