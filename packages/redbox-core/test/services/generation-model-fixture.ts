import { repositoryFixtures } from '../helpers/repositoryFixtures';
import { requireRepositoryRows } from '../../src/services/generation/require-service';
import sinon from 'sinon';
import * as runtime from '../../src/persistence/generation-model/runtime';
import type { GenerationModelRepository } from '../../src/persistence/generation-model/GenerationModelRepository';
import { canonicalHash } from '../../src/model/generation';
import { generationDeploymentContent } from '../../src/model/generation/generation-model-helpers';

// Reuse the suites' scoped in-memory tables, including their race interceptors.
export function installModelFixture(owner?: import('../../src/services/generation/require-service').GenerationOwner) {
  const provider = () => repositoryFixtures.GenerationModelConnection;
  const version = () => repositoryFixtures.GenerationModelDeployment;
  const scope = ({ brandId, id }: { brandId: string; id: string }) => ({ brandId, id });
  const repository: GenerationModelRepository = {
    connection: async (brandId, id, enabled) =>
      provider().findOne({ brandId, id, ...(enabled ? { enabled: true } : {}) }),
    provider: async (brandId, key) => provider().findOne({ brandId, key }),
    connections: async brandId => requireRepositoryRows(await provider().find({ brandId }), 'connection'),
    createConnection: async (input, reservation) =>
      provider()
        .create({ ...input, deletionClaim: reservation, nameLower: input.name.toLowerCase() })
        .fetch(),
    saveConnection: async (saved, input, updatedBy, claim) =>
      provider()
        .updateOne({ ...scope(saved), deletionClaim: claim ?? null })
        .set({
          ...input,
          updatedBy,
          deletionClaim: null,
          lastHealthStatus: '',
          lastHealthCheckedAt: '',
        }),
    async recordHealth(saved, lastHealthStatus, lastHealthCheckedAt) {
      await provider()
        .updateOne({ ...scope(saved), updatedAt: saved.updatedAt })
        .set({ lastHealthStatus, lastHealthCheckedAt });
    },
    async cancelReservation(saved, deletionClaim) {
      return !!(await provider().destroyOne({ ...scope(saved), enabled: false, deletionClaim }));
    },
    claimConnection: async (saved, deletionClaim) =>
      provider()
        .updateOne({ ...scope(saved), deletionClaim: null })
        .set({ deletionClaim }),
    async releaseConnection(saved, deletionClaim) {
      await provider()
        .updateOne({ ...scope(saved), deletionClaim })
        .set({ deletionClaim: null });
    },
    async deleteConnection(saved, deletionClaim) {
      return !!(await provider().destroyOne({ ...scope(saved), deletionClaim }));
    },
    deployment: async (brandId, id, published) =>
      version().findOne({ brandId, id, ...(published ? { status: 'published' } : {}) }),
    deployments: async (brandId, filter) =>
      requireRepositoryRows(
        await version().find({ brandId, ...(filter && 'published' in filter ? { status: 'published' } : filter) }),
        'deployment'
      ),
    createDeployment: async input =>
      version()
        .create({ ...input, contentHash: canonicalHash(generationDeploymentContent(input)) })
        .fetch(),
    async undoCreation(saved) {
      await version().destroyOne({ ...scope(saved), contentHash: saved.contentHash });
    },
    editDraft: async (saved, { name, modelId, parameters, routingPolicy, connectionId }) => {
      const fields = { name, modelId, parameters: parameters ?? {}, routingPolicy: routingPolicy ?? {}, connectionId };
      return version()
        .updateOne({ ...scope(saved), status: 'draft', contentHash: saved.contentHash })
        .set({ ...fields, contentHash: canonicalHash(generationDeploymentContent({ ...saved, ...fields })) });
    },
    publish: async (saved, capabilitySnapshot, publishedBy) =>
      version()
        .updateOne({
          ...scope(saved),
          status: 'draft',
          contentHash: saved.contentHash,
        })
        .set({ status: 'published', capabilitySnapshot, publishedBy, publishedAt: new Date().toISOString() }),
    retire: async saved =>
      version()
        .updateOne({ ...scope(saved), status: 'published', contentHash: saved.contentHash })
        .set({ status: 'retired' }),
    claimDeployment: async saved =>
      version()
        .updateOne({ ...scope(saved), status: saved.status, contentHash: saved.contentHash })
        .set({ status: 'deleting' }),
    async releaseDeployment(saved, status) {
      return version()
        .updateOne({ ...scope(saved), status: 'deleting' })
        .set({ status });
    },
    async deleteClaimed(brandId, rows) {
      await version().destroy({ brandId, id: { in: rows.map(row => row.id) }, status: 'deleting' });
      return true;
    },
  };
  sinon.stub(runtime, 'getGenerationModelRepository').callsFake(application => {
    if (owner && application !== owner.persistence) throw new Error('Unexpected generation persistence owner');
    return repository;
  });
}
