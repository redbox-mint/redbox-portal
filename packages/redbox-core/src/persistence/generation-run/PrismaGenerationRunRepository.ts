import { ObjectId, type Db, type Filter } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import {
  GENERATION_RUN_TRANSITIONS,
  type GenerationRunAttributes as Run,
  type GenerationRunArtifactAttributes as Artifact,
} from '../../model/generation/GenerationRuns';
import type { GenerationRunRepository } from './GenerationRunRepository';
import { deadline, invalid, required, strings, validateDraft, validateChanges, validateEnvelope } from './validation';

type Stored<T> = Omit<T, 'id'> & { _id: ObjectId };
type Row = Stored<Run> & { submissionRevision?: number };
type ArtifactRow = Stored<Artifact> & {
  submissionRevision?: number;
  submissionToken?: string | null;
  submissionUntil?: Date;
};
const now = () => new Date().toISOString();
function stamp() {
  const createdAt = now();
  return { createdAt, updatedAt: createdAt };
}
function decode<T extends { _id: ObjectId }>({ _id, ...data }: T) {
  return { ...data, id: _id.toHexString() };
}
function oid(value: string) {
  required(value);
  if (!/^[0-9a-f]{24}$/.test(value)) invalid();
  return new ObjectId(value);
}
function scope({ brandId, id }: Pick<Run, 'brandId' | 'id'>) {
  required(brandId);
  return { brandId, _id: oid(id) };
}
function attempt(attemptCount: number) {
  if (!Number.isSafeInteger(attemptCount) || attemptCount < 0) invalid();
  return { attemptCount };
}
function owned(owner: { brandId: string; id: string; attemptCount: number; commitToken: string }) {
  required(owner.commitToken);
  return {
    ...scope(owner),
    ...attempt(owner.attemptCount),
    status: 'committing',
    commitToken: owner.commitToken,
  } as const;
}
function lease(run: Run) {
  for (const field of [run.commitToken, run.commitLeaseExpiresAt])
    if (field != null && typeof field !== 'string') invalid();
  return { commitToken: run.commitToken ?? null, commitLeaseExpiresAt: run.commitLeaseExpiresAt ?? null };
}
function key({ brandId, runId }: Pick<Artifact, 'brandId' | 'runId'>) {
  required(brandId, runId);
  return { brandId, runId };
}
function snapshot(input: Pick<Artifact, 'brandId' | 'runId' | 'id' | 'ciphertext'>) {
  required(input.ciphertext);
  return { ...key(input), _id: oid(input.id), ciphertext: input.ciphertext };
}
const unlocked = { submissionToken: null, submissionExpiresAt: null, admissionPending: false };
function submission(run: Run, token: string) {
  required(token, run.initiatedByUserId);
  if (run.status !== 'draft' && run.status !== 'failed') invalid();
  return {
    ...scope(run),
    ...attempt(run.attemptCount),
    initiatedByUserId: run.initiatedByUserId,
    status: run.status,
    submissionToken: token,
  };
}
const active: Run['status'][] = [
  'draft',
  'queued',
  'running',
  'validating',
  'cancelRequested',
  'completed',
  'committing',
];
export function prismaGenerationRunRepository(
  client: CorePrismaClient,
  db: Db,
  enabled: () => boolean
): GenerationRunRepository {
  const runs = db.collection<Row>('generationrun');
  const artifacts = db.collection<ArtifactRow>('generationrunartifact');
  // Raw plans retain BSON dates, embedded JSON, explicit null and absent legacy fields.
  async function read<T>(collection: 'generationrun' | 'generationrunartifact', match: object, count = false) {
    const plan = client.raw
      .collection(collection)
      .aggregate<T>([
        { $match: match },
        ...(count
          ? [{ $count: 'total' }]
          : collection === 'generationrunartifact'
            ? [{ $project: { submissionRevision: 0, submissionToken: 0, submissionUntil: 0 } }]
            : []),
      ])
      .build();
    return (await client.runtime()).query(plan).toArray();
  }
  async function count(match: object) {
    return (await read<{ total: number }>('generationrun', match, true))[0]?.total ?? 0;
  }
  // Keep the high-water mark even after release. A delayed claim cannot install
  // an old token after a successor finishes, or after a terminal transition.
  async function revoke(row: Row) {
    const revision = row.submissionRevision;
    if (!revision) return;
    await artifacts.updateOne(
      {
        brandId: row.brandId,
        runId: row._id.toHexString(),
        $or: [{ submissionRevision: { $exists: false } }, { submissionRevision: { $lte: revision } }],
      },
      {
        $set: { submissionRevision: revision },
        $unset: { submissionToken: '', submissionUntil: '' },
      }
    );
  }
  // Read-after-write cannot identify the winning delivery on standalone Mongo.
  async function update(filter: Filter<Row>, changes: Partial<Row> & { 'targetDescriptor.targetOid'?: string }) {
    const row = await runs.findOneAndUpdate(
      filter,
      {
        $set: { ...changes, updatedAt: now() },
        ...(changes.submissionToken ? { $inc: { submissionRevision: 1 } } : {}),
      },
      { returnDocument: 'after', includeResultMetadata: false, ignoreUndefined: true }
    );
    if (row && changes.submissionToken === null && changes.status !== 'queued') await revoke(row);
    return row ? decode(row) : null;
  }
  return {
    async draft(input) {
      validateDraft(input);
      const row: Row = {
        ...input,
        _id: new ObjectId(),
        ...stamp(),
        status: 'draft',
        phase: 'context',
        attemptCount: 0,
        retryable: false,
        admissionPending: false,
      };
      await runs.insertOne(row);
      return decode(row);
    },
    async run(input) {
      const match = scope(input);
      if ('initiatedByUserId' in input) required(input.initiatedByUserId);
      const row = (
        await read<Row>('generationrun', {
          ...match,
          ...('initiatedByUserId' in input ? { initiatedByUserId: input.initiatedByUserId } : {}),
        })
      )[0];
      return row ? decode(row) : null;
    },
    async abandon(input) {
      const removed = await runs.deleteOne({ ...scope(input), status: 'draft', attemptCount: 0 });
      if (removed.deletedCount) await artifacts.deleteOne({ brandId: input.brandId, runId: input.id });
      return !!removed.deletedCount;
    },
    async profileUsage(brandId, ids) {
      required(brandId);
      strings(ids);
      return count({ brandId, profileVersionId: { $in: ids } });
    },
    async count(brandId, userId, since) {
      required(brandId);
      if (userId !== undefined) required(userId);
      if (since !== undefined) required(since);
      return count({
        brandId,
        ...(userId === undefined ? {} : { initiatedByUserId: userId }),
        ...(since
          ? { createdAt: { $gte: since } }
          : {
              $or: [
                { status: { $in: active } },
                {
                  status: 'failed',
                  admissionPending: true,
                  $or: [{ submissionExpiresAt: null }, { submissionExpiresAt: { $gt: now() } }],
                },
              ],
            }),
      });
    },
    async transition(input, expected, next, inputChanges, expectedAttempt, submissionToken) {
      const changes = validateChanges(inputChanges);
      if (submissionToken !== undefined) {
        required(submissionToken);
        if (next !== 'queued' || expectedAttempt === undefined || changes.attemptCount === undefined) invalid();
      }
      const legal = expected.filter(
        status => Object.hasOwn(GENERATION_RUN_TRANSITIONS, status) && GENERATION_RUN_TRANSITIONS[status].includes(next)
      );
      // Lease transitions belong to claim, renew, finish and the expiry sweep.
      if (!legal.length || next === 'committing' || next === 'committed' || legal.includes('committing')) invalid();
      if (
        next !== 'queued' &&
        (changes.sourceRefs || changes.targetDescriptor || changes.admissionPending !== undefined)
      )
        invalid();
      if (changes.targetDescriptor?.targetOid !== undefined || changes.admissionPending === true) invalid();
      if (
        changes.attemptCount !== undefined &&
        (next !== 'queued' || expectedAttempt === undefined || changes.attemptCount !== expectedAttempt + 1)
      )
        invalid();
      return update(
        {
          ...scope(input),
          status: { $in: legal },
          ...(next === 'queued'
            ? submissionToken
              ? { submissionToken, submissionExpiresAt: { $gt: now() } }
              : { submissionToken: null, admissionPending: { $ne: true } }
            : {}),
          ...(expectedAttempt === undefined ? {} : attempt(expectedAttempt)),
          ...(['queued', 'running', 'validating', 'completed'].includes(next)
            ? { artifactExpiresAt: { $gt: now() } }
            : {}),
          ...(changes.targetDescriptor
            ? {
                'targetDescriptor.recordType': changes.targetDescriptor.recordType,
                'targetDescriptor.mode': changes.targetDescriptor.mode,
                'targetDescriptor.formName': changes.targetDescriptor.formName ?? null,
              }
            : {}),
        },
        {
          ...changes,
          status: next,
          ...(next === 'queued'
            ? { ...unlocked, queueJobId: '' }
            : next === 'cancelled' || next === 'expired'
              ? unlocked
              : {}),
        }
      );
    },
    async acknowledge(input, queueJobId) {
      required(queueJobId);
      await update({ ...scope(input), ...attempt(input.attemptCount), status: 'queued' }, { queueJobId });
    },
    async reserve(run, token, executing) {
      if (run.submissionToken != null) required(run.submissionToken);
      if (typeof executing !== 'boolean') invalid();
      const owner = submission(run, token);
      const current = now();
      const pending = executing && run.status === 'failed';
      // A dead process cannot hold retry capacity forever. Reclaim only an expired
      // lease. Legacy pending retries with no token remain protected until expiry.
      const claimed = await update(
        {
          ...owner,
          submissionToken: run.submissionToken ?? null,
          artifactExpiresAt: { $gt: current },
          ...(run.status === 'failed' ? { retryable: true } : {}),
          ...(run.submissionToken ? { submissionExpiresAt: { $lte: current } } : { admissionPending: { $ne: true } }),
        },
        {
          submissionToken: token,
          submissionExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          admissionPending: pending,
        }
      );
      if (!claimed) return false;
      const revision = claimed.submissionRevision;
      try {
        if (!revision || !claimed.submissionExpiresAt) invalid();
        // Only hand out a reservation after installing the physical write fence.
        // A newer run revision always wins, including when both callers see
        // identical ciphertext. The deadline uses Mongo time at write execution.
        const result = await artifacts.updateOne(
          {
            brandId: run.brandId,
            runId: run.id,
            $or: [{ submissionRevision: { $exists: false } }, { submissionRevision: { $lt: revision } }],
          },
          {
            $set: {
              submissionRevision: revision,
              submissionToken: token,
              submissionUntil: new Date(
                Math.min(Date.parse(claimed.submissionExpiresAt), Date.parse(claimed.artifactExpiresAt))
              ),
            },
          }
        );
        if (result.matchedCount) return true;
      } catch (error) {
        await update(owner, unlocked);
        throw error;
      }
      await update(owner, unlocked);
      return false;
    },
    async ownsSubmission(run, token) {
      const current = now();
      return !!(await count({
        ...submission(run, token),
        submissionExpiresAt: { $gt: current },
        artifactExpiresAt: { $gt: current },
      }));
    },
    async release(run, token) {
      await update(submission(run, token), unlocked);
    },
    async revokeCancelled(run) {
      required(run.initiatedByUserId);
      const [cancelled] = await read<Row>('generationrun', {
        ...scope(run),
        initiatedByUserId: run.initiatedByUserId,
        status: 'cancelled',
      });
      if (!cancelled) invalid();
      await revoke(cancelled);
    },
    async expired(before) {
      required(before);
      return (
        await read<Row>('generationrun', {
          artifactExpiresAt: { $lte: before },
          status: { $in: [...active, 'failed'] },
        })
      ).map(decode<Row>);
    },
    async settle(run, before, next) {
      required(before);
      if (
        !Number.isFinite(Date.parse(before)) ||
        Date.parse(before) > Date.now() ||
        new Date(before).toISOString() !== before
      )
        invalid();
      const requiredNext =
        run.status === 'committing'
          ? 'completed'
          : run.status === 'cancelRequested'
            ? 'cancelled'
            : run.status === 'running' || run.status === 'validating'
              ? 'failed'
              : 'expired';
      if (next !== requiredNext || !GENERATION_RUN_TRANSITIONS[run.status].includes(next)) invalid();
      if (
        run.status === 'committing' &&
        run.commitLeaseExpiresAt &&
        !(Date.parse(run.commitLeaseExpiresAt) <= Date.parse(before))
      )
        return null;
      return update(
        {
          ...scope(run),
          ...attempt(run.attemptCount),
          status: run.status,
          artifactExpiresAt: { $lte: before },
          ...(['committing', 'completed'].includes(run.status) ? lease(run) : {}),
        },
        {
          status: next,
          retryable: false,
          ...unlocked,
          ...(next === 'failed'
            ? { errorCode: 'GENERATION_ARTIFACT_EXPIRED', errorSummary: 'Generation context expired' }
            : {}),
        }
      );
    },
    async claim(run, receipt, targetOid) {
      required(targetOid, receipt.commitToken, receipt.commitStartedAt);
      deadline(receipt.commitLeaseExpiresAt);
      strings(receipt.commitReviewedFieldIds);
      strings(receipt.commitAppliedFieldIds);
      if (!['completed', 'committing'].includes(run.status)) invalid();
      if (
        run.status === 'committing' &&
        run.commitLeaseExpiresAt &&
        !(Date.parse(run.commitLeaseExpiresAt) <= Date.now())
      )
        return null;
      return update(
        {
          ...scope(run),
          ...attempt(run.attemptCount),
          status: run.status,
          ...lease(run),
          artifactExpiresAt: { $gt: now() },
        },
        {
          status: 'committing',
          phase: 'saveCommit',
          commitToken: receipt.commitToken,
          commitStartedAt: receipt.commitStartedAt,
          commitLeaseExpiresAt: receipt.commitLeaseExpiresAt,
          commitReviewedFieldIds: receipt.commitReviewedFieldIds,
          commitAppliedFieldIds: receipt.commitAppliedFieldIds,
          'targetDescriptor.targetOid': targetOid,
        }
      );
    },
    async renew(owner, commitLeaseExpiresAt) {
      deadline(commitLeaseExpiresAt);
      return update(owned(owner), { commitLeaseExpiresAt });
    },
    async finish(owner, committedAt) {
      if (committedAt !== undefined) required(committedAt);
      return update(
        owned(owner),
        committedAt ? { status: 'committed', committedAt } : { status: 'completed', phase: 'population' }
      );
    },
    async artifact(input) {
      const row = (await read<Stored<Artifact>>('generationrunartifact', key(input)))[0];
      return row ? decode(row) : null;
    },
    async createArtifact(input) {
      key(input);
      validateEnvelope(input, true);
      await artifacts.insertOne({
        ...input,
        _id: new ObjectId(),
        ...stamp(),
        expiresAtDate: deadline(input.expiresAt),
      });
    },
    async replace(input, envelope, submissionToken) {
      if (submissionToken !== undefined) required(submissionToken);
      validateEnvelope(envelope, false);
      const retention = envelope.expiresAt !== undefined;
      if (retention && (envelope.contentKinds.length !== 1 || envelope.contentKinds[0] !== 'candidate')) invalid();
      const changes = {
        ...envelope,
        ...(retention ? { expiresAtDate: deadline(envelope.expiresAt!) } : {}),
        updatedAt: now(),
      };
      return !!(
        await artifacts.updateOne(
          {
            ...snapshot(input),
            submissionToken: submissionToken ?? null,
            ...(submissionToken
              ? { $expr: { $and: [{ $gt: ['$submissionUntil', '$$NOW'] }, { $gt: ['$expiresAtDate', '$$NOW'] }] } }
              : {}),
            ...(retention ? {} : { expiresAtDate: { $gt: new Date() }, expiresAt: { $gt: now() } }),
          },
          { $set: changes, ...(submissionToken ? { $unset: { submissionToken: '', submissionUntil: '' } } : {}) },
          { ignoreUndefined: true }
        )
      ).matchedCount;
    },
    async remove(input) {
      await artifacts.deleteOne(snapshot(input));
    },
    async repairRetention() {
      if (!enabled()) return;
      // Convert on the server so a concurrent rewrite cannot be assigned an old deadline.
      const expiryDate = {
        $convert: {
          input: { $cond: [{ $eq: [{ $type: '$expiresAt' }, 'string'] }, '$expiresAt', null] },
          to: 'date',
          onError: null,
          onNull: null,
        },
      };
      await artifacts.updateMany({}, [{ $set: { expiresAtDate: expiryDate } }]);
      await artifacts.deleteMany({ $expr: { $eq: [expiryDate, null] } });
      for (const index of await artifacts.listIndexes().toArray()) {
        if (
          !index.name ||
          !['generation_artifact_expiry_ttl', 'expiresAt_1'].includes(index.name) ||
          index.key.expiresAt !== 1 ||
          Object.keys(index.key).length !== 1 ||
          index.expireAfterSeconds !== 0 ||
          index.hidden ||
          index.unique ||
          index.sparse ||
          index.partialFilterExpression ||
          index.collation
        )
          continue;
        try {
          await artifacts.dropIndex(index.name);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 27)) throw error;
        }
      }
    },
  };
}
