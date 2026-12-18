import { ObjectId, type Db } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import { prismaModelFilter } from '../prisma/modelFilter';
import { prismaModelValues } from '../prisma/modelValues';
import type {
  EmailRepository,
  DraftRow,
  EmailLifecycleHead,
  EmailHistoryRow,
  EmailReconciliation,
  Live,
} from './EmailRepository';

type Collection =
  | 'emailtemplate'
  | 'emailtemplatedraft'
  | 'emailtemplatehistory'
  | 'emailtemplatelifecyclehead'
  | 'emailtemplatereconciliation';
type Fields = Record<string, unknown>;
type PhysicalLive = Omit<Live, 'id'> & { _id: ObjectId | string };
function decode({ _id, ...fields }: PhysicalLive): Live {
  return { ...fields, id: String(_id) };
}

export function prismaEmailRepository(client: CorePrismaClient, db: Db): EmailRepository {
  // The model API fills missing optional fields with null. Read physical rows
  // through Prisma to retain absent legacy fields and audit malformed overrides.
  const rows = async <T>(collection: Collection, scope: Fields, first: boolean): Promise<T[]> => {
    const plan = client.raw
      .collection(collection)
      .aggregate<T>([
        { $match: scope },
        ...(collection === 'emailtemplatehistory' ? [{ $sort: { version: -1 } }] : []),
        ...(first ? [{ $limit: 1 }] : []),
        ...(collection === 'emailtemplate' ? [] : [{ $project: { _id: 0 } }]),
      ])
      .build();
    return (await client.runtime()).query(plan).toArray();
  };
  const counters = db.collection<{ _id: string; revision: number }>('emailtemplatedraftrevision');
  return emailOperations({
    async one<T>(name: Collection, scope: Fields) {
      return (await rows<T>(name, scope, true))[0] ?? null;
    },
    many: (name, scope) => rows(name, scope, false),
    create: (name, row) => client.orm[name].create(prismaModelValues(row)),
    // Model update and delete retain the complete predicate in findAndModify.
    updateHead: (scope, values) => client.orm.emailtemplatelifecyclehead.where(prismaModelFilter(scope)).update(values),
    updateDraft: async (scope, values) =>
      (await client.orm.emailtemplatedraft.where(prismaModelFilter(scope)).update(values)) as DraftRow | null,
    // A live post-image must retain undeclared legacy fields, even when another
    // writer immediately replaces it. Never emulate this with a second read.
    updateLive: (scope, values) =>
      db
        .collection<Omit<Live, 'id'>>('emailtemplate')
        .findOneAndUpdate(scope, { $set: values }, { returnDocument: 'after' }),
    remove: async (name, scope) => Boolean(await client.orm[name].where(prismaModelFilter(scope)).delete()),
    async prune(scope) {
      await client.orm.emailtemplatehistory.where(prismaModelFilter(scope)).deleteAndCount();
    },
    async increment(key) {
      // Atomic increment with upsert and post-image, including the very first allocation.
      const row = await counters.findOneAndUpdate(
        { _id: key },
        { $inc: { revision: 1 } },
        { returnDocument: 'after', upsert: true }
      );
      return row!.revision;
    },
  });
}

interface EmailDocuments {
  one<T>(name: Collection, scope: Fields): Promise<T | null>;
  many<T>(name: Collection, scope: Fields): Promise<T[]>;
  create(name: Collection, row: Fields): Promise<unknown>;
  updateHead(scope: Fields, values: Fields): Promise<unknown>;
  updateDraft(scope: Fields, values: Fields): Promise<DraftRow | null>;
  updateLive(scope: Fields, values: Omit<Live, 'id' | 'createdAt'>): Promise<PhysicalLive | null>;
  remove(name: 'emailtemplate' | 'emailtemplatedraft', scope: Fields): Promise<boolean>;
  prune(scope: Fields): Promise<void>;
  increment(key: string): Promise<number>;
}

export function emailOperations(documents: EmailDocuments): EmailRepository {
  // Only a confirmed duplicate is a lost insert. An uncertain outcome must
  // leave the reservation intact for reconciliation by a quiesced operator.
  async function insert(name: Collection, row: Fields) {
    try {
      await documents.create(name, row);
      return true;
    } catch (error) {
      if (error instanceof Error && Reflect.get(error, 'code') === 11000) return false;
      throw error;
    }
  }
  return {
    async newLiveId() {
      return new ObjectId().toHexString();
    },
    async live(scope) {
      const row = await documents.one<PhysicalLive>('emailtemplate', scope);
      return row && decode(row);
    },
    async listLive(scope) {
      return (await documents.many<PhysicalLive>('emailtemplate', scope)).map(decode);
    },
    insertLive: ({ id, ...row }) => insert('emailtemplate', { ...row, _id: new ObjectId(id) }),
    async replaceLive({ id, ...scope }, values) {
      const row = await documents.updateLive({ ...scope, _id: new ObjectId(id) }, values);
      return row && decode(row);
    },
    removeLive: ({ id, ...scope }) => documents.remove('emailtemplate', { ...scope, _id: new ObjectId(id) }),
    draft: scope => documents.one<DraftRow>('emailtemplatedraft', scope),
    nextDraftRevision: ({ brandId, templateId }) => documents.increment(JSON.stringify([brandId, templateId])),
    insertDraft: row => insert('emailtemplatedraft', { ...row }),
    replaceDraft: (scope, values) => documents.updateDraft(scope, values),
    discardDraft: scope => documents.remove('emailtemplatedraft', scope),
    head: scope => documents.one<EmailLifecycleHead>('emailtemplatelifecyclehead', scope),
    heads: scope => documents.many<EmailLifecycleHead>('emailtemplatelifecyclehead', scope),
    initializeHead: row => insert('emailtemplatelifecyclehead', { ...row }),
    async reserve(scope, version) {
      return Boolean(await documents.updateHead({ ...scope, reservation: null }, { version, reservation: version }));
    },
    async finish(scope, committedVersion, liveToken) {
      return Boolean(
        await documents.updateHead(
          { ...scope, reservation: scope.version },
          { committedVersion, liveToken, reservation: null }
        )
      );
    },
    history: scope => documents.many<EmailHistoryRow>('emailtemplatehistory', scope),
    historyEntry: scope => documents.one<EmailHistoryRow>('emailtemplatehistory', scope),
    appendHistory: row => insert('emailtemplatehistory', { ...row }),
    prune: (scope, versions) => documents.prune({ ...scope, version: { $in: versions } }),
    audit: scope => documents.one<EmailReconciliation>('emailtemplatereconciliation', scope),
    audits: scope => documents.many<EmailReconciliation>('emailtemplatereconciliation', scope),
    appendAudit: row => insert('emailtemplatereconciliation', { ...row }),
  };
}
