import sinon from 'sinon';
import * as runtime from '../../src/persistence/generation-profile/runtime';
import type { GenerationProfileRepository } from '../../src/persistence/generation-profile/GenerationProfileRepository';
import { canonicalHash, GenerationError } from '../../src/model/generation';
import { requireWaterlineRows } from '../../src/services/generation/require-service';

// Existing service fixtures own these in-memory rows and their race interceptors.
// The independent Mongo suite exercises physical writes and claim ownership.
export function installProfileFixture() {
  function conflict(): never {
    throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Changed');
  }
  const repository: GenerationProfileRepository = {
    profile: async (brandId, id) => GenerationProfile.findOne({ brandId, id }),
    byKey: async (brandId, key) => GenerationProfile.findOne({ brandId, key }),
    profiles: async brandId => requireWaterlineRows(await GenerationProfile.find({ brandId }), 'profile'),
    version: async (brandId, id) => GenerationProfileVersion.findOne({ brandId, id }),
    versions: async (brandId, profileId) =>
      requireWaterlineRows(
        await GenerationProfileVersion.find({ brandId, ...(profileId ? { profileId } : {}) }),
        'version'
      ),
    binding: async (brandId, id) => GenerationBinding.findOne({ brandId, id }),
    enabledBinding: async (brandId, key) => GenerationBinding.findOne({ brandId, key, enabled: true }),
    bindings: async (brandId, filter) =>
      requireWaterlineRows(
        await GenerationBinding.find({ brandId, ...filter, ...('profileId' in filter ? {} : { enabled: true }) }),
        'binding'
      ),
    async referencingModels(brandId, ids) {
      return (await repository.versions(brandId))
        .filter(v => ids.includes(v.definition.modelDeploymentId))
        .map(v => v.profileId);
    },
    async usesPublishedModel(brandId, modelId) {
      const ids = (await repository.profiles(brandId)).map(p => p.publishedVersionId);
      return (await repository.versions(brandId)).some(
        v => ids.includes(v.id) && v.status === 'published' && v.definition.modelDeploymentId === modelId
      );
    },
    async saveBinding(brandId, input) {
      const existing = await GenerationBinding.findOne({ brandId, key: input.key });
      const values = { ...input, brandId, nameLower: input.name.trim().toLowerCase() };
      return existing
        ? ((await GenerationBinding.updateOne({ brandId, id: existing.id }).set(values)) ?? conflict())
        : GenerationBinding.create({ ...values, enabled: input.enabled ?? true }).fetch();
    },
    async create(brandId, { key, name, description }, definition, actor, check) {
      const profile = await GenerationProfile.create({
        brandId,
        key,
        name,
        nameLower: name.toLowerCase(),
        description,
        enabled: true,
        createdBy: actor,
        updatedBy: actor,
      }).fetch();
      const version = await GenerationProfileVersion.create({
        brandId,
        profileId: profile.id,
        version: 1,
        schemaVersion: 1,
        status: 'draft',
        definition,
        contentHash: canonicalHash(definition),
        createdBy: actor,
      }).fetch();
      try {
        await check();
      } catch (error) {
        await GenerationProfileVersion.destroyOne({ brandId, id: version.id });
        await GenerationProfile.destroyOne({ brandId, id: profile.id });
        throw error;
      }
      await GenerationProfile.updateOne({ brandId, id: profile.id }).set({ latestVersionId: version.id });
      return { profile: { ...profile, latestVersionId: version.id }, version };
    },
    async copy({ brandId, profileId, definition, schemaVersion }, actor, check) {
      const version = Math.max(...(await repository.versions(brandId, profileId)).map(v => v.version)) + 1;
      const row = await GenerationProfileVersion.create({
        brandId,
        profileId,
        definition,
        schemaVersion,
        version,
        status: 'draft',
        contentHash: canonicalHash(definition),
        createdBy: actor,
      }).fetch();
      try {
        await check();
      } catch (error) {
        await GenerationProfileVersion.destroyOne({ brandId, id: row.id });
        throw error;
      }
      await GenerationProfile.updateOne({ brandId, id: profileId }).set({ latestVersionId: row.id });
      return row;
    },
    async edit(saved, definition, check, rename) {
      const { brandId, id, profileId } = saved;
      const row = await GenerationProfileVersion.updateOne({
        brandId,
        id,
        status: 'draft',
        contentHash: saved.contentHash,
      }).set({ definition, contentHash: canonicalHash(definition) });
      if (!row) conflict();
      try {
        await check();
      } catch (error) {
        await GenerationProfileVersion.updateOne({ brandId, id }).set({
          definition: saved.definition,
          contentHash: saved.contentHash,
        });
        throw error;
      }
      if (rename)
        await GenerationProfile.updateOne({ brandId, id: profileId }).set({
          name: rename.name,
          updatedBy: rename.actor,
        });
      return row;
    },
    async publish({ brandId, id, profileId, contentHash }, publishedBy, check) {
      const parent = await repository.profile(brandId, profileId);
      if (!parent) conflict();
      await check();
      if (
        !(await GenerationProfile.updateOne({
          brandId,
          id: profileId,
          publishedVersionId: parent.publishedVersionId ?? null,
        }).set({ publishedVersionId: id }))
      )
        conflict();
      const row = await GenerationProfileVersion.updateOne({ brandId, id, contentHash, status: 'draft' }).set({
        status: 'published',
        publishedBy,
        publishedAt: new Date().toISOString(),
      });
      if (!row) {
        await GenerationProfile.updateOne({ brandId, id: profileId }).set({
          publishedVersionId: parent.publishedVersionId || '',
        });
        conflict();
      }
      return row;
    },
    retire: async (brandId, id, retiredBy) =>
      (await GenerationProfileVersion.updateOne({ brandId, id, status: 'published' }).set({
        status: 'retired',
        retiredBy,
      })) ?? conflict(),
    async discard({ brandId, id, profileId, contentHash }) {
      await GenerationProfileVersion.destroyOne({ brandId, id, contentHash, status: 'draft' });
      const latest = (await repository.versions(brandId, profileId)).sort((a, b) => b.version - a.version)[0];
      await GenerationProfile.updateOne({ brandId, id: profileId }).set({ latestVersionId: latest.id });
    },
    async remove({ brandId, id }) {
      if (
        !(await GenerationProfile.destroyOne({
          brandId,
          id,
          or: [{ publishedVersionId: null }, { publishedVersionId: '' }],
        }))
      )
        conflict();
      await GenerationProfileVersion.destroy({ brandId, profileId: id });
    },
  };
  sinon.stub(runtime, 'getGenerationProfileRepository').returns(repository);
}
