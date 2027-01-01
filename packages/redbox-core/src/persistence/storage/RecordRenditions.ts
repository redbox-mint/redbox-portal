import type {
  RecordRenditionJobKey,
  RecordRenditionJobRow,
  RecordRenditionRepository,
} from '../../record-rendition-job.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { prismaDatabase } from '../runtime.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { prismaRecordFieldOperations } from '../prisma/recordOperations.js';

type Values = Record<string, unknown>;
interface Documents {
  create(row: Values): Promise<unknown>;
  list(where: Values, sort: Record<string, 1 | -1>, rows: number): Promise<Values[]>;
  update(where: Values, values: Values, increment?: string): Promise<Values | null>;
}

export async function recordRenditions(owner: PersistenceOwner): Promise<RecordRenditionRepository> {
  const url = postgresqlRepositoryUrl(owner, 'record');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlDocuments } = await import('../prisma/postgresqlDocuments.js');
    const prisma = await postgresqlPrismaDatabase(owner, url);
    const table = 'recordrenditionjob';
    const { documents } = postgresqlDocuments(
      prisma,
      {
        [table]: {
          brandId: { type: 'string' },
          oid: { type: 'string' },
          revision: { type: 'number' },
          rendition: { type: 'string' },
          status: { type: 'string' },
          fileId: { type: 'string' },
          attempts: { type: 'number' },
          renderOptions: { type: 'json' },
          artifactId: { type: 'string' },
          retiredArtifactIds: { type: 'json' },
          leaseId: { type: 'string' },
          leaseUntil: { type: 'number' },
        },
      },
      { [table]: row => prisma.orm.redbox.RecordRenditionJob.create(row) },
      { [table]: ['recordrenditionjob_scope_key'] },
      'Rendition already registered.'
    );
    return renditionRepository({
      create: row => documents.create(table, row),
      list: (where, sort, rows) => documents.list(table, where, { sort, rows }),
      update: (where, values, increment) => documents.update(table, where, values, increment),
    });
  }
  const model = (await prismaDatabase(owner, 'redboxStorage')).orm.recordrenditionjob;
  return renditionRepository({
    create: row => model.create(row),
    list: (where, sort, rows) => model.where(prismaModelFilter(where)).orderBy(sort).limit(rows).all().toArray(),
    update: (where, values, increment) =>
      model.where(prismaModelFilter(where)).update(() => {
        const set = Object.entries(values).filter(([, value]) => value !== null);
        const unset = Object.keys(values).filter(key => values[key] === null);
        return prismaRecordFieldOperations({
          ...(set.length ? { $set: Object.fromEntries(set) } : {}),
          ...(unset.length ? { $unset: Object.fromEntries(unset.map(key => [key, ''])) } : {}),
          ...(increment ? { $inc: { [increment]: 1 } } : {}),
        });
      }),
  });
}

const leaseMs = 120_000;
function row(value: Values): RecordRenditionJobRow {
  const { brandId, oid, revision, rendition, status, ...optional } = value;
  if (
    typeof brandId !== 'string' ||
    typeof oid !== 'string' ||
    typeof revision !== 'number' ||
    typeof rendition !== 'string' ||
    (status !== 'queued' &&
      status !== 'running' &&
      status !== 'retrying' &&
      status !== 'ready' &&
      status !== 'failed' &&
      status !== 'superseded')
  )
    throw new Error('Invalid rendition job.');
  return {
    brandId,
    oid,
    revision,
    rendition,
    status,
    ...Object.fromEntries(Object.entries(optional).filter(([key, v]) => key !== '_id' && v != null)),
  };
}

function renditionRepository(db: Documents): RecordRenditionRepository {
  async function get(key: RecordRenditionJobKey) {
    const [result] = await db.list({ ...key }, { revision: -1 }, 1);
    return result ? row(result) : undefined;
  }
  return {
    get,
    async register(key, renderOptions) {
      try {
        await db.create({ ...key, status: 'queued', attempts: 0, leaseUntil: 0, renderOptions });
        return true;
      } catch (error) {
        // Also reconcile a lost response from a successful insert.
        if (await get(key)) return false;
        throw error;
      }
    },
    async previous({ revision, ...scope }) {
      return (await db.list({ ...scope, revision: { $lt: revision }, status: 'ready' }, { revision: -1 }, 5)).map(row);
    },
    async claim(worker, leaseId) {
      if (!/^[a-zA-Z0-9_-]+$/.test(worker)) throw new Error('Invalid rendition worker name.');
      const due = { status: { $in: ['queued', 'running', 'retrying'] }, leaseUntil: { $lte: Date.now() } };
      const candidates = await db.list({ ...due, rendition: { $regex: '^' + worker + ':' } }, { leaseUntil: 1 }, 5);
      for (const candidate of candidates) {
        const { brandId, oid, revision, rendition } = row(candidate);
        // Repeat the due predicate under the update lock. Only one contender can win.
        const claimed = await db.update(
          { brandId, oid, revision, rendition, ...due },
          { status: 'running', leaseId, leaseUntil: Date.now() + leaseMs }
        );
        if (claimed) return row(claimed);
      }
      return undefined;
    },
    async change(key, leaseId, change) {
      const owned = { ...key, status: 'running', leaseId, leaseUntil: { $gt: Date.now() } };
      switch (change.kind) {
        case 'renew':
          return !!(await db.update(owned, { leaseUntil: Date.now() + leaseMs }));
        case 'start':
          return !!(await db.update(owned, {}, 'attempts'));
        case 'reserve':
          return !!(await db.update(owned, {
            artifactId: change.fileId,
            retiredArtifactIds: change.retiredArtifactIds,
          }));
        case 'retry':
          return !!(await db.update(owned, { status: 'retrying', leaseUntil: change.at, leaseId: null }));
        case 'finish': {
          if (change.status === 'ready' && !change.fileId) throw new Error('Rendition artifact is required.');
          const fileId = change.status === 'ready' ? change.fileId : undefined;
          return !!(await db.update(
            { ...owned, ...(fileId ? { artifactId: fileId } : {}) },
            {
              status: change.status,
              ...(fileId ? { fileId } : {}),
              leaseUntil: null,
              leaseId: null,
              renderOptions: null,
              artifactId: null,
              retiredArtifactIds: null,
            }
          ));
        }
      }
    },
  };
}
