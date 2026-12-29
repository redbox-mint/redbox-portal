import { ObjectId, type Db } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import { canonicalHash, GenerationError } from '../../model/generation';
import {
  normalizeStableEntity,
  normalizeVersion,
  rejectPublishedUpdate,
} from '../../model/generation/generation-model-helpers';
import {
  normalizeBinding,
  type GenerationProfileAttributes as Profile,
  type GenerationProfileVersionAttributes as Version,
  type GenerationBindingAttributes as Binding,
} from '../../model/generation/GenerationProfiles';
import type { GenerationProfileRepository } from './GenerationProfileRepository';

type Stored<T> = Omit<T, 'id'> & { _id: ObjectId };
type Parent = Stored<Profile> & { mutationClaim?: string | null };
const after = { returnDocument: 'after', includeResultMetadata: false } as const;
const now = () => new Date().toISOString();
function stamp() {
  const createdAt = now();
  return { createdAt, updatedAt: createdAt };
}
function decode<T extends { _id: ObjectId }>({ _id, ...row }: T) {
  return { ...row, id: _id.toHexString() };
}
function invalid(): never {
  throw new GenerationError('GENERATION_PROFILE_INVALID', 'Invalid generation profile or binding');
}
function conflict(): never {
  throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Profile changed concurrently or requires recovery');
}
function required(...values: string[]) {
  if (values.some(v => typeof v !== 'string' || !v.trim())) invalid();
}
function validate(error?: Error) {
  if (error) throw error;
}
function id(value: string) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) invalid();
  return new ObjectId(value);
}
function text(value?: string) {
  if (value !== undefined && typeof value !== 'string') invalid();
  return value ?? '';
}
function draft(
  brandId: string,
  profileId: string,
  version: number,
  schemaVersion: number,
  definition: Version['definition'],
  createdBy: string
) {
  required(brandId, createdBy);
  id(profileId);
  if (
    !definition ||
    typeof definition !== 'object' ||
    Array.isArray(definition) ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 1
  )
    invalid();
  const row = {
    _id: new ObjectId(),
    brandId,
    profileId,
    version,
    schemaVersion,
    definition,
    createdBy,
    status: 'draft',
    contentHash: '',
    publishedBy: '',
    publishedAt: '',
    retiredBy: '',
    retiredAt: '',
    ...stamp(),
  };
  normalizeVersion(row, validate, 'definition');
  return row;
}
function unique(error: unknown): never {
  if (error instanceof Error && 'code' in error && error.code === 11000) conflict();
  throw error;
}

export function prismaGenerationProfileRepository(client: CorePrismaClient, db: Db): GenerationProfileRepository {
  const parents = db.collection<Parent>('generationprofile');
  const versions = db.collection<Stored<Version> & { rollbackDeploymentId?: string }>('generationprofileversion');
  const bindings = db.collection<Stored<Binding>>('generationbinding');
  // Raw Prisma projections preserve missing fields and explicit BSON null in optional JSON.
  async function read<T extends Profile | Version | Binding>(
    name: 'generationprofile' | 'generationprofileversion' | 'generationbinding',
    brandId: string,
    match: object
  ) {
    required(brandId);
    const plan = client.raw
      .collection(name)
      .aggregate<Stored<T>>([
        { $match: { ...match, brandId } },
        { $project: { mutationClaim: 0, rollbackDeploymentId: 0 } },
      ])
      .build();
    return (await (await client.runtime()).query(plan).toArray()).map(decode<Stored<T>>);
  }
  async function version(brandId: string, value: string) {
    return (await read<Version>('generationprofileversion', brandId, { _id: id(value) }))[0] ?? null;
  }
  // Standalone Mongo has no cross-document transactions. Serialize every change
  // on the parent. Only its owner can release it, never a timeout or a reader.
  async function mutate<T>(
    brandId: string,
    profileId: string,
    work: (
      parent: Parent,
      owner: { _id: ObjectId; brandId: string; mutationClaim: string },
      retain: () => void
    ) => Promise<T>,
    publication?: string
  ) {
    required(brandId);
    const scope = { brandId, _id: id(profileId) };
    const owner = {
      ...scope,
      mutationClaim: (publication ? 'publish:' + publication + ':' : '') + new ObjectId().toHexString(),
    };
    let release = true;
    try {
      const parent = await parents.findOneAndUpdate(
        { ...scope, mutationClaim: null },
        { $set: { mutationClaim: owner.mutationClaim } },
        after
      );
      if (!parent) conflict();
      return await work(parent, owner, () => {
        release = false;
      });
    } finally {
      if (release) await retry(() => parents.updateOne(owner, { $unset: { mutationClaim: '' } }));
    }
  }
  // Retry only idempotent, owner-scoped completion or compensation. A lost
  // acknowledgement cannot undo a successful publication or a newer writer.
  async function retry<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch {
      return operation();
    }
  }
  function draftFilter(saved: Version) {
    required(saved.brandId, saved.contentHash);
    id(saved.profileId);
    if (saved.status !== 'draft') conflict();
    return {
      _id: id(saved.id),
      brandId: saved.brandId,
      profileId: saved.profileId,
      status: 'draft',
      contentHash: saved.contentHash,
    };
  }
  return {
    async referencingModels(brandId, ids) {
      required(brandId);
      ids.forEach(id);
      // Until an edit passes its attachment check, both models must survive.
      const plan = client.raw
        .collection('generationprofileversion')
        .aggregate<{ profileId: string }>([
          {
            $match: {
              brandId,
              $or: [{ 'definition.modelDeploymentId': { $in: ids } }, { rollbackDeploymentId: { $in: ids } }],
            },
          },
          { $project: { profileId: 1 } },
        ])
        .build();
      return (await (await client.runtime()).query(plan).toArray()).map(row => row.profileId);
    },
    async usesPublishedModel(brandId, modelId) {
      required(brandId);
      id(modelId);
      // Retirement claims the deployment before taking this snapshot. A publisher
      // must reserve it here before rechecking the deployment's published status.
      const plan = client.raw
        .collection('generationprofile')
        .aggregate<Pick<Parent, 'publishedVersionId' | 'mutationClaim'>>([
          { $match: { brandId } },
          { $project: { publishedVersionId: 1, mutationClaim: 1 } },
        ])
        .build();
      const profiles = await (await client.runtime()).query(plan).toArray();
      if (profiles.some(p => p.mutationClaim?.startsWith('publish:' + modelId + ':'))) return true;
      const ids = profiles.flatMap(p => (p.publishedVersionId ? [id(p.publishedVersionId)] : []));
      return (
        !!ids.length &&
        (
          await read<Version>('generationprofileversion', brandId, {
            _id: { $in: ids },
            status: 'published',
            'definition.modelDeploymentId': modelId,
          })
        ).length > 0
      );
    },
    async profile(brandId, value) {
      return (await read<Profile>('generationprofile', brandId, { _id: id(value) }))[0] ?? null;
    },
    async byKey(brandId, key) {
      required(key);
      return (await read<Profile>('generationprofile', brandId, { key }))[0] ?? null;
    },
    profiles: brandId => read<Profile>('generationprofile', brandId, {}),
    version,
    versions(brandId, profileId) {
      if (profileId !== undefined) id(profileId);
      return read<Version>('generationprofileversion', brandId, profileId === undefined ? {} : { profileId });
    },
    async binding(brandId, value) {
      return (await read<Binding>('generationbinding', brandId, { _id: id(value) }))[0] ?? null;
    },
    async enabledBinding(brandId, key) {
      required(key);
      return (await read<Binding>('generationbinding', brandId, { key, enabled: true }))[0] ?? null;
    },
    bindings(brandId, filter) {
      if ('profileId' in filter) {
        id(filter.profileId);
        return read<Binding>('generationbinding', brandId, { profileId: filter.profileId });
      }
      if ('sourceRecordType' in filter) {
        required(filter.sourceRecordType);
        return read<Binding>('generationbinding', brandId, {
          sourceRecordType: filter.sourceRecordType,
          enabled: true,
        });
      }
      required(filter.targetRecordType);
      return read<Binding>('generationbinding', brandId, { targetRecordType: filter.targetRecordType, enabled: true });
    },
    async saveBinding(brandId, input, publishedId, insertOnly = false) {
      const {
        key,
        name,
        enabled,
        profileId,
        sourceWorkflowStages,
        sourceModes,
        targetRecordType,
        targetStartingWorkflowStage,
        targetMode,
        allowedRoles,
        action,
        sourceRelationship,
        sourceValueMappings,
        allowMultipleTargetsPerSource,
        maxSuccessfulRunsPerIntent,
        createdBy,
        updatedBy,
      } = input;
      required(brandId, key, name, createdBy, updatedBy, targetRecordType, targetStartingWorkflowStage);
      id(publishedId);
      if (
        (enabled !== undefined && typeof enabled !== 'boolean') ||
        !Array.isArray(allowedRoles) ||
        !allowedRoles.length ||
        !action ||
        typeof action !== 'object' ||
        Array.isArray(action)
      )
        invalid();
      required(...allowedRoles);
      for (const list of [sourceWorkflowStages, sourceModes])
        if (list != null && (!Array.isArray(list) || list.some(v => typeof v !== 'string'))) invalid();
      // Omitted settings must stay out of $set, even if an administrator changes
      // the binding between the lookup and the update. Only inserts get defaults.
      const fields = {
        key,
        name,
        nameLower: '',
        ...(enabled !== undefined ? { enabled } : {}),
        profileId,
        targetRecordType,
        targetStartingWorkflowStage,
        ...(targetMode !== undefined ? { targetMode } : {}),
        allowedRoles,
        action,
        ...(allowMultipleTargetsPerSource !== undefined ? { allowMultipleTargetsPerSource } : {}),
        ...(maxSuccessfulRunsPerIntent !== undefined ? { maxSuccessfulRunsPerIntent } : {}),
        createdBy,
        updatedBy,
      };
      normalizeBinding(
        { ...fields, sourceWorkflowStages, sourceModes, sourceRelationship, sourceValueMappings },
        validate
      );
      normalizeStableEntity(fields, validate);
      return mutate(brandId, profileId, async parent => {
        if (
          !parent.enabled ||
          parent.publishedVersionId !== publishedId ||
          !(await versions.findOne({ _id: id(publishedId), brandId, profileId, status: 'published' }))
        )
          conflict();
        const existing = await bindings.findOne({ brandId, key: fields.key });
        const optional = {
          description: input.description,
          sourceRecordType: input.sourceRecordType,
          targetFormName: input.targetFormName,
          sourceWorkflowStages,
          sourceModes,
          sourceRelationship,
          sourceValueMappings,
        };
        for (const value of [input.description, input.sourceRecordType, input.targetFormName]) text(value);
        const values = Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined));
        if (existing) {
          if (insertOnly) {
            if (existing.profileId !== profileId) conflict();
            return decode(existing);
          }
          const row = await bindings.findOneAndUpdate(
            { _id: existing._id, brandId, key: fields.key },
            { $set: { ...fields, ...values, updatedAt: now() } },
            after
          );
          if (!row) conflict();
          return decode(row);
        }
        const row = {
          _id: new ObjectId(),
          brandId,
          enabled: true,
          targetMode: 'create',
          allowMultipleTargetsPerSource: true,
          maxSuccessfulRunsPerIntent: 1,
          ...fields,
          description: '',
          sourceRecordType: '',
          targetFormName: '',
          sourceWorkflowStages: null,
          sourceModes: null,
          sourceRelationship: null,
          sourceValueMappings: null,
          ...values,
          ...stamp(),
        };
        await bindings.insertOne(row).catch(unique);
        return decode(row);
      });
    },
    async create(brandId, { key, name, description }, definition, actor, check) {
      required(brandId, key, name, actor);
      const parent = {
        _id: new ObjectId(),
        brandId,
        key,
        name,
        nameLower: '',
        description: text(description),
        createdBy: actor,
        updatedBy: actor,
        enabled: true,
        latestVersionId: '',
        publishedVersionId: '',
        ...stamp(),
      };
      normalizeStableEntity(parent, validate);
      const row = draft(brandId, parent._id.toHexString(), 1, 1, definition, actor);
      const owner = { _id: parent._id, brandId, mutationClaim: new ObjectId().toHexString() };
      try {
        await parents.insertOne({ ...parent, ...owner });
        await versions.insertOne(row);
        await check();
      } catch (error) {
        await retry(() => versions.deleteOne({ _id: row._id, brandId, profileId: row.profileId, status: 'draft' }));
        await retry(() => parents.deleteOne(owner));
        unique(error);
      }
      parent.latestVersionId = row._id.toHexString();
      const completed = await retry(() =>
        parents.updateOne(owner, { $set: { latestVersionId: parent.latestVersionId }, $unset: { mutationClaim: '' } })
      );
      if (
        !completed.matchedCount &&
        !(await parents.findOne({ _id: parent._id, brandId, latestVersionId: parent.latestVersionId }))
      )
        conflict();
      return { profile: decode(parent), version: decode(row) };
    },
    async copy(source, actor, check) {
      const { brandId, profileId } = source;
      return mutate(brandId, profileId, async (_, owner, retain) => {
        const all = await versions.find({ brandId, profileId }).toArray();
        const saved = all.find(v => v._id.equals(id(source.id)) && v.contentHash === source.contentHash);
        if (!saved || saved.rollbackDeploymentId !== undefined || all.some(v => v.status === 'draft')) conflict();
        const row = draft(
          brandId,
          profileId,
          Math.max(...all.map(v => v.version)) + 1,
          saved.schemaVersion,
          saved.definition,
          actor
        );
        try {
          await versions.insertOne(row);
          await check();
        } catch (error) {
          await retry(() => versions.deleteOne({ _id: row._id, brandId, profileId, status: 'draft' })).catch(e => {
            retain();
            throw e;
          });
          throw error;
        }
        try {
          if (
            !(
              await retry(() =>
                parents.updateOne(owner, {
                  $set: { latestVersionId: row._id.toHexString(), updatedBy: actor, updatedAt: now() },
                })
              )
            ).matchedCount
          )
            conflict();
        } catch (error) {
          retain();
          throw error;
        }
        return decode(row);
      });
    },
    async edit(saved, definition, check, rename) {
      const filter = draftFilter(saved);
      if (!definition || typeof definition !== 'object' || Array.isArray(definition)) invalid();
      return mutate(saved.brandId, saved.profileId, async (parent, owner, retain) => {
        const current = await versions.findOne(filter);
        if (!current || current.rollbackDeploymentId !== undefined) conflict();
        const contentHash = canonicalHash(definition);
        const fields = {
          name: rename?.name ?? parent.name,
          nameLower: parent.nameLower,
          updatedBy: rename?.actor ?? parent.updatedBy,
        };
        required(fields.name, fields.updatedBy);
        normalizeStableEntity(fields, validate);
        // Reserve the unique name before touching the draft, including competing renames.
        if (rename) {
          try {
            if (!(await parents.updateOne(owner, { $set: fields })).matchedCount) conflict();
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 11000) unique(error);
            // An interrupted rename may have been applied. Restore only our reservation.
            await retry(() =>
              parents.updateOne(
                { ...owner, nameLower: fields.nameLower },
                { $set: { name: parent.name, nameLower: parent.nameLower, updatedBy: parent.updatedBy } }
              )
            ).catch(failure => {
              retain();
              throw failure;
            });
            throw error;
          }
        }
        let row;
        try {
          row = await versions.findOneAndUpdate(
            filter,
            {
              $set: {
                definition,
                contentHash,
                updatedAt: now(),
                rollbackDeploymentId: current.definition.modelDeploymentId,
              },
            },
            after
          );
          if (!row) conflict();
          await check();
          if (rename && !(await retry(() => parents.updateOne(owner, { $set: { updatedAt: now() } }))).matchedCount)
            conflict();
        } catch (error) {
          try {
            await retry(() =>
              versions.replaceOne(
                { ...filter, contentHash, rollbackDeploymentId: current.definition.modelDeploymentId },
                current
              )
            );
            if (rename)
              await retry(() =>
                parents.updateOne(owner, {
                  $set: { name: parent.name, nameLower: parent.nameLower, updatedBy: parent.updatedBy },
                })
              );
          } catch (failure) {
            retain();
            throw failure;
          }
          throw error;
        }
        // This is the commit point. Never roll back after dropping the old
        // reference, even if the driver loses the acknowledgement.
        try {
          const result = await retry(() =>
            versions.updateOne({ ...filter, contentHash }, { $unset: { rollbackDeploymentId: '' } })
          );
          if (!result.matchedCount) conflict();
        } catch (error) {
          retain();
          throw error;
        }
        delete row.rollbackDeploymentId;
        return decode(row);
      });
    },
    async publish(saved, actor, check) {
      const filter = draftFilter(saved);
      required(actor);
      id(saved.definition.modelDeploymentId);
      return mutate(
        saved.brandId,
        saved.profileId,
        async (parent, owner, retain) => {
          if (parent.publishedVersionId === saved.id || canonicalHash(saved.definition) !== saved.contentHash)
            conflict();
          await check();
          const actual = await versions.findOne(filter);
          if (
            !actual ||
            actual.rollbackDeploymentId !== undefined ||
            canonicalHash(actual.definition) !== saved.contentHash
          )
            conflict();
          const fields = { status: 'published', publishedAt: now(), publishedBy: actor };
          rejectPublishedUpdate(fields, validate);
          const row = await versions
            .findOneAndUpdate(filter, { $set: { ...fields, updatedAt: fields.publishedAt } }, after)
            .catch(async error => {
              const actual = await versions.findOne({ ...filter, ...fields }).catch(failure => {
                retain();
                throw failure;
              });
              if (!actual) throw error;
              return actual;
            });
          if (!row) conflict();
          try {
            if (
              !(
                await retry(() =>
                  parents.updateOne(owner, {
                    $set: { publishedVersionId: saved.id, updatedBy: actor, updatedAt: now() },
                  })
                )
              ).matchedCount
            )
              conflict();
          } catch (error) {
            retain();
            throw error;
          }
          return decode(row);
        },
        saved.definition.modelDeploymentId
      );
    },
    async retire(brandId, value, actor) {
      required(actor);
      const saved = await version(brandId, value);
      if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Published profile version was not found');
      return mutate(brandId, saved.profileId, async () => {
        const row = await versions.findOneAndUpdate(
          { _id: id(value), brandId, profileId: saved.profileId, status: 'published' },
          { $set: { status: 'retired', retiredBy: actor, retiredAt: now(), updatedAt: now() } },
          after
        );
        if (!row) throw new GenerationError('GENERATION_INVALID_STATE', 'Published profile version was not found');
        return decode(row);
      });
    },
    async discard(saved) {
      const filter = draftFilter(saved);
      await mutate(saved.brandId, saved.profileId, async (parent, owner, retain) => {
        const next = await versions.findOne(
          { brandId: saved.brandId, profileId: saved.profileId, _id: { $ne: filter._id } },
          { sort: { version: -1 } }
        );
        if (!next || parent.publishedVersionId === saved.id || !(await versions.findOne(filter))) conflict();
        const latestVersionId = next._id.toHexString();
        try {
          if (
            !(await retry(() => parents.updateOne(owner, { $set: { latestVersionId, updatedAt: now() } }))).matchedCount
          )
            conflict();
          await retry(() => versions.deleteOne(filter));
          if (await versions.findOne({ _id: filter._id, brandId: saved.brandId })) conflict();
        } catch (error) {
          retain();
          throw error;
        }
      });
    },
    async remove(profile, snapshot, checkRuns) {
      const { brandId, id: profileId, key } = profile;
      required(key);
      await mutate(brandId, profileId, async (parent, owner, retain) => {
        const rows = await versions.find({ brandId, profileId }).toArray();
        if (
          parent.key !== key ||
          parent.publishedVersionId ||
          !rows.length ||
          rows.length !== snapshot.length ||
          rows.some(
            v =>
              v.status !== 'draft' ||
              v.publishedAt ||
              !snapshot.some(x => x.id === v._id.toHexString() && x.contentHash === v.contentHash)
          ) ||
          (await bindings.findOne({ brandId, profileId })) ||
          (await checkRuns(rows.map(v => v._id.toHexString())))
        )
          conflict();
        try {
          if (!(await retry(() => parents.updateOne(owner, { $set: { latestVersionId: '' } }))).matchedCount)
            conflict();
          await retry(() =>
            versions.deleteMany({ brandId, profileId, _id: { $in: rows.map(v => v._id) }, status: 'draft' })
          );
          if (await versions.findOne({ brandId, profileId })) conflict();
          await retry(() => parents.deleteOne({ ...owner, key }));
          if (await parents.findOne(owner)) conflict();
        } catch (error) {
          retain();
          throw error;
        }
      });
    },
  };
}
