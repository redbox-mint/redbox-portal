import { ObjectId, type Db } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import { buildInvalidNewRecordError } from '../../persistence/validationErrors';
import { canonicalHash } from '../../model/generation';
import { generationDeploymentContent, normalizedSlug } from '../../model/generation/generation-model-helpers';
import {
  normalizeConnection,
  DEFAULT_CONNECTION_TIMEOUT_MS,
  normalizeDeployment,
  type ProviderSettings,
  type DraftSettings,
  type NewConnection,
  type GenerationModelConnectionAttributes as Connection,
  type GenerationModelDeploymentAttributes as Deployment,
} from '../../model/generation/GenerationModels';
import type { GenerationModelRepository } from './GenerationModelRepository';

type Provider = Omit<Connection, 'id'> & { _id: ObjectId };
type Version = Omit<Deployment, 'id'> & { _id: ObjectId };
const after = { returnDocument: 'after', includeResultMetadata: false } as const;
function decode<T extends { _id: ObjectId }>({ _id, ...row }: T) {
  return { ...row, id: _id.toHexString() };
}
function validate(error?: Error) {
  if (error) throw error;
}
function required(...values: string[]) {
  if (values.some(value => typeof value !== 'string' || !value.trim()))
    throw buildInvalidNewRecordError('Generation model requires non-empty string fields');
}
function settings(brandId: string, input: ProviderSettings | NewConnection) {
  const {
    key,
    name,
    adapterId,
    enabled = true,
    endpoint = '',
    authStrategy,
    secretRef = '',
    nonSecretHeaders,
    dataPolicy,
    timeoutMs = DEFAULT_CONNECTION_TIMEOUT_MS,
  } = input;
  required(key, name, adapterId, authStrategy);
  if (
    typeof enabled !== 'boolean' ||
    typeof endpoint !== 'string' ||
    typeof secretRef !== 'string' ||
    (secretRef && !/^[^:\s]+:\S/.test(secretRef)) ||
    (/^appconfig:/i.test(secretRef) && secretRef !== `appconfig:${brandId}:${normalizedSlug(key)}`)
  )
    throw buildInvalidNewRecordError('Invalid generation provider settings or secret reference');
  const fields = {
    key,
    name,
    nameLower: '',
    adapterId,
    enabled,
    endpoint,
    authStrategy,
    secretRef,
    nonSecretHeaders,
    ...(dataPolicy !== undefined ? { dataPolicy } : {}),
    timeoutMs,
  };
  normalizeConnection(fields, validate);
  return fields;
}
// Mongo accepts uppercase hex aliases, but deployment and profile references
// are exact strings. Never convert an alias to a different stored identity.
function canonicalId(id: string): boolean {
  return typeof id === 'string' && /^[0-9a-f]{24}$/.test(id);
}
function configuration({ name, connectionId, modelId, parameters, routingPolicy }: DraftSettings) {
  required(name, connectionId, modelId);
  if (!canonicalId(connectionId)) throw buildInvalidNewRecordError('Invalid generation connection ID');
  return { name, connectionId, modelId, parameters, routingPolicy };
}
function stamp(saved: Connection | Deployment) {
  // An edit can change just a label, leaving the canonical content hash unchanged.
  const previous = typeof saved.updatedAt === 'number' ? saved.updatedAt : Date.parse(saved.updatedAt ?? '');
  return new Date(Math.max(Date.now(), (previous || 0) + 1)).toISOString();
}
function identity(brandId: string, id: string) {
  required(brandId, id);
  if (!canonicalId(id)) throw buildInvalidNewRecordError('Invalid generation model ID');
  return { brandId, _id: new ObjectId(id) };
}
function revision(saved: Connection | Deployment) {
  return { ...identity(saved.brandId, saved.id), updatedAt: saved.updatedAt ?? null };
}
function fence(saved: Deployment, status: string) {
  return { ...revision(saved), status, contentHash: saved.contentHash };
}
function duplicate(error: unknown): never {
  if (error instanceof Error && 'code' in error && error.code === 11000)
    throw Object.assign(new Error('Generation model key already exists'), { code: 'E_UNIQUE' });
  throw error;
}

export function prismaGenerationModelRepository(client: CorePrismaClient, db: Db): GenerationModelRepository {
  const providers = db.collection<Provider>('generationmodelconnection');
  const versions = db.collection<Version>('generationmodeldeployment');
  // Raw Prisma plans retain absent fields and nested JSON. Conditional writes
  // need the physical post-image or matched count from the same managed pool.
  async function read<T extends Provider | Version>(
    collection: 'generationmodelconnection' | 'generationmodeldeployment',
    brandId: string,
    match = {}
  ) {
    required(brandId);
    const plan = client.raw
      .collection(collection)
      .aggregate<T>([{ $match: { ...match, brandId } }])
      .build();
    return (await (await client.runtime()).query(plan).toArray()).map(decode<T>);
  }
  async function transition(saved: Deployment, status: string, changes: Partial<Version>) {
    const row = await versions.findOneAndUpdate(
      fence(saved, status),
      { $set: { ...changes, updatedAt: stamp(saved) } },
      after
    );
    return row && decode(row);
  }
  return {
    async connection(brandId, id, enabledOnly) {
      if (!canonicalId(id)) return null;
      return (
        (
          await read<Provider>('generationmodelconnection', brandId, {
            _id: new ObjectId(id),
            ...(enabledOnly ? { enabled: true } : {}),
          })
        )[0] ?? null
      );
    },
    async provider(brandId, key) {
      return (await read<Provider>('generationmodelconnection', brandId, { key: normalizedSlug(key) }))[0] ?? null;
    },
    connections: brandId => read<Provider>('generationmodelconnection', brandId),
    async createConnection(input, reservation) {
      const { brandId, createdBy, updatedBy } = input;
      required(brandId, createdBy, updatedBy);
      const now = new Date().toISOString();
      const row = {
        _id: new ObjectId(),
        brandId,
        ...settings(brandId, input),
        dataPolicy: input.dataPolicy ?? null,
        nonSecretHeaders: input.nonSecretHeaders ?? null,
        createdBy,
        updatedBy,
        createdAt: now,
        updatedAt: now,
        deletionClaim: reservation ?? null,
        lastHealthStatus: '',
        lastHealthCheckedAt: '',
      };
      await providers.insertOne(row).catch(duplicate);
      return decode(row);
    },
    async saveConnection(saved, input, actor, claim) {
      required(actor);
      const row = await providers.findOneAndUpdate(
        { ...revision(saved), deletionClaim: claim ?? null },
        {
          $set: {
            ...settings(saved.brandId, input),
            deletionClaim: null,
            updatedBy: actor,
            updatedAt: stamp(saved),
            lastHealthStatus: '',
            lastHealthCheckedAt: '',
          },
        },
        after
      );
      return row && decode(row);
    },
    async recordHealth(saved, status, checkedAt) {
      const { key, name, adapterId, enabled, endpoint, authStrategy, timeoutMs, secretRef, nonSecretHeaders } = saved;
      await providers.updateOne(
        {
          ...revision(saved),
          deletionClaim: null,
          key,
          name,
          adapterId,
          enabled,
          endpoint,
          authStrategy,
          timeoutMs,
          secretRef,
          nonSecretHeaders: { $eq: nonSecretHeaders },
        },
        { $set: { lastHealthStatus: status, lastHealthCheckedAt: checkedAt, updatedAt: stamp(saved) } }
      );
    },
    async cancelReservation(saved, claim) {
      const result = await providers.deleteOne({ ...revision(saved), enabled: false, secretRef: '', deletionClaim: claim });
      return result.deletedCount === 1;
    },
    async claimConnection(saved, claim) {
      const row = await providers.findOneAndUpdate(
        { ...revision(saved), deletionClaim: null },
        { $set: { deletionClaim: claim, updatedAt: stamp(saved) } },
        after
      );
      return row && decode(row);
    },
    async releaseConnection(saved, claim) {
      await providers.updateOne(
        { ...revision(saved), deletionClaim: claim },
        { $set: { deletionClaim: null, updatedAt: stamp(saved) } }
      );
    },
    async deleteConnection(saved, claim) {
      return (await providers.deleteOne({ ...revision(saved), deletionClaim: claim })).deletedCount === 1;
    },
    async deployment(brandId, id, publishedOnly) {
      if (!canonicalId(id)) return null;
      return (
        (
          await read<Version>('generationmodeldeployment', brandId, {
            _id: new ObjectId(id),
            ...(publishedOnly ? { status: 'published' } : {}),
          })
        )[0] ?? null
      );
    },
    deployments(brandId, scope) {
      const match = !scope
        ? {}
        : 'key' in scope
          ? { key: { $eq: scope.key } }
          : 'connectionId' in scope
            ? { connectionId: { $eq: scope.connectionId } }
            : { status: 'published' };
      return read<Version>('generationmodeldeployment', brandId, match);
    },
    async createDeployment(input) {
      const {
        brandId,
        key,
        version,
        status = 'draft',
        requiredCapabilities,
        createdBy,
        publishedAt = '',
        publishedBy = '',
        capabilitySnapshot,
      } = input;
      required(brandId, key, createdBy);
      if (!requiredCapabilities) throw buildInvalidNewRecordError('Required capabilities are missing');
      const now = new Date().toISOString();
      const row = {
        _id: new ObjectId(),
        ...configuration(input),
        brandId,
        key,
        version: Number(version),
        status,
        parameters: input.parameters ?? null,
        routingPolicy: input.routingPolicy ?? null,
        requiredCapabilities,
        createdAt: now,
        updatedAt: now,
        createdBy,
        publishedAt,
        publishedBy,
        capabilitySnapshot: capabilitySnapshot ?? null,
        contentHash: '',
      };
      normalizeDeployment(row, validate);
      await versions.insertOne(row).catch(duplicate);
      return decode(row);
    },
    async undoCreation(created) {
      await versions.deleteOne(fence(created, created.status));
    },
    async editDraft(saved, draft) {
      const fields = configuration(draft);
      const contentHash = canonicalHash(
        generationDeploymentContent({ ...fields, requiredCapabilities: saved.requiredCapabilities })
      );
      // Compensation must restore a missing field as missing, independently of BSON null.
      const { parameters, routingPolicy, ...rest } = fields;
      const row = await versions.findOneAndUpdate(
        fence(saved, 'draft'),
        {
          $set: {
            ...rest,
            contentHash,
            updatedAt: stamp(saved),
            ...(parameters !== undefined ? { parameters } : {}),
            ...(routingPolicy !== undefined ? { routingPolicy } : {}),
          },
          $unset: {
            ...(parameters === undefined ? { parameters: '' } : {}),
            ...(routingPolicy === undefined ? { routingPolicy: '' } : {}),
          },
        },
        after
      );
      return row && decode(row);
    },
    publish: (saved, capabilitySnapshot, publishedBy) =>
      transition(saved, 'draft', {
        status: 'published',
        capabilitySnapshot,
        publishedBy,
        publishedAt: new Date().toISOString(),
      }),
    retire: saved => transition(saved, 'published', { status: 'retired' }),
    claimDeployment: saved => transition(saved, saved.status, { status: 'deleting' }),
    async releaseDeployment(claimed, status) {
      return transition(claimed, 'deleting', { status });
    },
    async deleteClaimed(brandId, claimed) {
      if (!claimed.length || claimed.some(row => row.brandId !== brandId)) return false;
      return (
        (await versions.deleteMany({ brandId, $or: claimed.map(row => fence(row, 'deleting')) })).deletedCount ===
        claimed.length
      );
    },
  };
}
