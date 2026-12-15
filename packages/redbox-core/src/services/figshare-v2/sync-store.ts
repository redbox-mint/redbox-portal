import type { Collection, Db, Document, Filter } from 'mongodb';
import { bindingKeys, canonicalArticleId, invalidArticleReason } from './binding-identity';
import { FigshareRepairRequired } from './execution';
import type { FigshareSyncModel, FigshareIntentKind, FigshareSourceIntent, FigshareWork } from '../../model/storage/FigshareSyncModel';

export class FigshareLeaseLost extends Error {
  constructor() { super('Figshare worker lease was lost'); this.name = 'FigshareLeaseLost'; }
}
export class FigshareBindingConflict extends FigshareRepairRequired {
  constructor() { super('Figshare duplicate key for the API and article. Reconcile the conflicting bindings.'); }
}

// Sails and core may have different MongoDB drivers. Only the two binding indexes prove a conflict.
function bindingDuplicate(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 11000 || !('keyPattern' in error)) return false;
  const keys = error.keyPattern;
  return keys && typeof keys === 'object' && Object.keys(keys).length === 2 &&
    (('namespaceKey' in keys && 'articleKey' in keys) || ('namespace' in keys && 'articleId' in keys));
}

function blockedBinding(duplicate = false) {
  const now = new Date().toISOString();
  return {
    bindingConflict: true, status: 'repair_required' as const,
    waitingReason: duplicate ? 'duplicate_binding' : 'invalid_article_id',
    error: { category: 'repair', message: duplicate ? new FigshareBindingConflict().message : invalidArticleReason,
      count: 1, firstAt: now, lastAt: now, terminal: true }
  };
}

/** Present safe historical numbers to the worker and admin as canonical strings. */
function readState<T extends FigshareSyncModel | null>(row: T): T {
  if (row?.articleId != null) row.articleId = canonicalArticleId(row.articleId) ?? row.articleId;
  if (row?.binding?.articleId != null) row.binding.articleId = canonicalArticleId(row.binding.articleId) ?? row.binding.articleId;
  return row;
}

/** Restore the exact BSON values for unchanged IDs, including the admin's full-document CAS. */
function storedState(row: FigshareSyncModel, original: FigshareSyncModel | null) {
  if (!original) return row;
  const stored = { ...row };
  if (row.articleId && canonicalArticleId(original.articleId) === row.articleId) stored.articleId = original.articleId;
  if (row.binding?.articleId && canonicalArticleId(original.binding?.articleId) === row.binding.articleId)
    stored.binding = { ...row.binding, articleId: original.binding?.articleId };
  return stored;
}
const kinds: FigshareIntentKind[] = ['sync', 'cleanup', 'observe'];
const usable = { bindingConflict: { $ne: true } };
const unindexed: Document = {
  namespaceKey: null, bindingConflict: null,
  $or: [{ articleId: { $exists: true } }, { 'binding.articleId': { $exists: true } }]
};
const conflictMessage = 'Figshare binding conflict. Processing blocked. Inspect figsharesync rows with bindingConflict=true and reconcile under a maintenance pause.';
const emptyWork = (): FigshareWork => ({ requested: 0, processed: 0, sourceGeneration: 0, dueAt: null, policies: [], requestedBy: '' });
export function nextAction(work: FigshareSyncModel['work']): number | null {
  const times = kinds.map(k => work[k].dueAt).filter((t): t is number => t != null);
  return times.length ? Math.min(...times) : null;
}

/** All compound mutations use revision CAS; workers additionally match an unexpired owner. */
export class FigshareSyncStore {
  readonly collection: Collection<FigshareSyncModel>;
  constructor(db: Db) { this.collection = db.collection<FigshareSyncModel>('figsharesync'); }
  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ oid: 1 }, { unique: true });
    await this.collection.createIndex({ namespace: 1, articleId: 1 }, {
      unique: true, partialFilterExpression: { articleId: { $type: 'string' }, namespace: { $type: 'string' } }
    });
    await this.collection.createIndex({ nextActionAt: 1, dispatchUntil: 1 });
    await this.collection.createIndex({ namespaceKey: 1, articleKey: 1 }, {
      unique: true, partialFilterExpression: { namespaceKey: { $type: 'string' }, articleKey: { $type: 'string' } }
    });
    // Keep subsequent worker checks bounded once the upgrade has indexed existing rows.
    await this.collection.createIndex({ oid: 1, namespaceKey: 1 }, { partialFilterExpression: unindexed });
    await this.indexExistingBindings();
  }

  private async indexExistingBindings() {
    const cursor = this.collection.find(unindexed, {
      projection: { oid: 1, revision: 1, namespace: 1, articleId: 1, 'binding.namespace': 1, 'binding.articleId': 1 },
      promoteLongs: false, hint: { oid: 1, namespaceKey: 1 }
    });
    for await (const row of cursor) {
      const keys = bindingKeys(row);
      const filter = { ...unindexed, _id: row._id, revision: row.revision };
      if (!keys.namespaceKey && !keys.bindingConflict) continue;
      try {
        const fields = keys.bindingConflict ? { ...keys, ...blockedBinding() } : keys;
        const result = await this.collection.updateOne(filter, { $set: fields, $inc: { revision: 1 } });
        if (result.modifiedCount && keys.bindingConflict) sails.log.error(conflictMessage);
      } catch (error) {
        if (!bindingDuplicate(error) || !keys.namespaceKey || !keys.articleKey) throw error;
        // Keep the incumbent key reserved. Neither historical binding may run until reconciled.
        const { namespaceKey, articleKey } = keys;
        const block = { $set: { namespaceKey, ...blockedBinding(true) }, $inc: { revision: 1 } };
        await this.collection.updateOne({ namespaceKey, articleKey, ...usable }, block);
        await this.collection.updateOne(filter, block);
        sails.log.error(conflictMessage);
      }
    }
  }
  private initial(oid: string, brandId: string): FigshareSyncModel {
    return {
      oid, brandId, revision: 0, importedGeneration: 0,
      work: { sync: emptyWork(), cleanup: emptyWork(), observe: emptyWork() },
      nextActionAt: null, dispatchUntil: 0, leaseOwner: null, leaseUntil: 0,
      receipts: [], checkpoints: {}, status: 'queued'
    };
  }
  async initialise(oid: string, brandId: string): Promise<void> {
    const initial = this.initial(oid, brandId);
    try { await this.collection.updateOne({ oid }, { $setOnInsert: initial }, { upsert: true }); }
    catch (e) { if (!(e instanceof Error && 'code' in e && e.code === 11000)) throw e; }
    const saved = await this.get(oid);
    if (saved?.brandId !== brandId) throw new Error('Figshare record brand changed; administrative reconciliation required');
  }
  async get(oid: string) { return readState(await this.collection.findOne({ oid }, { promoteLongs: false })); }
  /** An admin may review idle work or explicit absence. Never adopt a competing insert.
   * Failed first corrections leave only the normal empty initial row after release.
   * No binding, request, policy or due time is installed by acquisition.
   */
  async claimAdmin(oid: string, brandId: string, revision: number | null, owner: string, leaseMs: number) {
    const now = Date.now();
    const lease = { leaseOwner: owner, leaseUntil: now + leaseMs };
    if (revision !== null) {
      return readState(await this.collection.findOneAndUpdate({
        ...usable, oid, brandId, revision, leaseUntil: { $lte: now }, $expr: { $lte: ['$leaseUntil', { $toLong: '$$NOW' }] }
      },
        { $set: lease, $inc: { revision: 1 } }, { returnDocument: 'after', includeResultMetadata: false, promoteLongs: false }));
    }
    const initial = { ...this.initial(oid, brandId), ...lease, revision: 1 };
    try {
      const { insertedId } = await this.collection.insertOne(initial);
      return { _id: insertedId, ...initial };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 11000) return null;
      throw error;
    }
  }

  async change(oid: string, fn: (state: FigshareSyncModel) => void | Promise<void>, owner?: string,
    reviewed?: FigshareSyncModel): Promise<FigshareSyncModel> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const state = await this.collection.findOne(reviewed ? {
        oid, leaseOwner: owner, $expr: { $gt: ['$leaseUntil', { $toLong: '$$NOW' }] }
      } : { oid }, { promoteLongs: false });
      if (reviewed && !state) throw new FigshareLeaseLost();
      if (!state) throw new Error(`Missing Figshare state for ${oid}`);
      if (state.bindingConflict) throw new Error(conflictMessage);
      if (owner && (state.leaseOwner !== owner || state.leaseUntil <= Date.now())) throw new FigshareLeaseLost();
      const revision = state.revision;
      const numeric = [state.articleId, state.binding?.articleId].some(id => id != null && typeof id !== 'string');
      const original = numeric ? await this.collection.findOne({ oid, revision }, {
        projection: { articleId: 1, 'binding.articleId': 1 }, promoteValues: false
      }) : null;
      if (numeric && !original) continue;
      readState(state);
      const previous = bindingKeys(state);
      if (previous.bindingConflict) throw new FigshareRepairRequired(invalidArticleReason);
      const pending = fn(state);
      if (pending) await pending;
      delete state.namespaceKey;
      delete state.articleKey;
      const keys = bindingKeys(state);
      if (keys.bindingConflict && !keys.articleKey && [state.articleId, state.binding?.articleId].some(
        id => id != null && !canonicalArticleId(id))) throw new FigshareRepairRequired(invalidArticleReason);
      if (keys.articleKey && !keys.bindingConflict && (previous.articleKey !== keys.articleKey || previous.namespaceKey !== keys.namespaceKey)) {
        // A malformed historical ID with no possible reservation cannot establish exclusivity.
        const ambiguous = await this.collection.findOne({
          oid: { $ne: oid }, bindingConflict: true, waitingReason: 'invalid_article_id',
          namespaceKey: { $in: [keys.namespaceKey, null] }, articleKey: null
        } as Document, { projection: { _id: 1 }, maxTimeMS: 5000 });
        if (ambiguous) throw new FigshareRepairRequired(invalidArticleReason);
      }
      Object.assign(state, keys, keys.bindingConflict ? blockedBinding() : {});
      state.nextActionAt = nextAction(state.work);
      state.revision++;
      const filter: Filter<FigshareSyncModel> = { oid, revision };
      if (owner) { filter.leaseOwner = owner; filter.leaseUntil = { $gt: Date.now() }; }
      // Guard the reviewed document even against an unversioned edit during provider reads.
      if (reviewed) filter.$expr = { $and: [
        { $eq: ['$$ROOT', { $literal: storedState(reviewed, original) }] },
        { $gt: ['$leaseUntil', { $toLong: '$$NOW' }] }
      ] };
      // Preserve Mongo's _id and unset optional fields by replacing under CAS.
      const result = await this.collection.replaceOne(filter, storedState(state, original)).catch(error => {
        if (bindingDuplicate(error)) throw new FigshareBindingConflict();
        throw error;
      });
      if (result.matchedCount) {
        if (state.bindingConflict) sails.log.error(conflictMessage);
        return state;
      }
    }
    throw new Error('Figshare state contention; retry the operation');
  }
  async importSource(oid: string, brandId: string, intent: FigshareSourceIntent): Promise<void> {
    if (intent.readiness !== 'ready') return;
    await this.initialise(oid, brandId);
    await this.change(oid, state => {
      if (state.importedGeneration >= intent.generation) return;
      state.importedGeneration = intent.generation;
      for (const kind of ['sync', 'cleanup'] as const) {
        const policies = intent.intents.filter(i => i.kind === kind);
        if (!policies.length) continue;
        const work = state.work[kind];
        work.requested++;
        work.sourceGeneration = intent.generation;
        work.requestedBy = policies[policies.length - 1].requestedBy ?? intent.requestedBy;
        work.policies = policies;
        work.dueAt = Date.now();
      }
      if (state.status === 'failed' || state.status === 'synced') {
        state.status = 'queued'; delete state.error;
        if (state.auditClosed) { delete state.audit; state.auditClosed = false; }
      }
    });
  }
  async request(oid: string, kind: FigshareIntentKind, dueAt = Date.now(), onlyIfIdle = false): Promise<void> {
    await this.change(oid, state => {
      const work = state.work[kind];
      if (onlyIfIdle && work.requested > work.processed) return;
      work.requested++;
      work.dueAt = work.dueAt == null ? dueAt : Math.min(work.dueAt, dueAt);
    });
  }
  async claim(oid: string, brandId: string, owner: string, leaseMs: number): Promise<FigshareSyncModel | null> {
    const now = Date.now();
    return readState(await this.collection.findOneAndUpdate({ ...usable, oid, brandId, leaseUntil: { $lte: now }, nextActionAt: { $ne: null, $lte: now } }, {
      $set: { leaseOwner: owner, leaseUntil: now + leaseMs, status: 'running' }, $inc: { revision: 1 }
    }, { returnDocument: 'after', includeResultMetadata: false, promoteLongs: false }));
  }
  async renew(oid: string, owner: string, leaseMs: number): Promise<void> {
    const result = await this.collection.updateOne({ ...usable, oid, leaseOwner: owner, leaseUntil: { $gt: Date.now() } }, {
      $set: { leaseUntil: Date.now() + leaseMs }, $inc: { revision: 1 }
    });
    if (!result.matchedCount) throw new FigshareLeaseLost();
  }
  async assertOwner(oid: string, owner: string): Promise<void> {
    if (!await this.collection.findOne({ ...usable, oid, leaseOwner: owner, leaseUntil: { $gt: Date.now() } })) throw new FigshareLeaseLost();
  }
  async release(oid: string, owner: string): Promise<void> {
    await this.collection.updateOne({ oid, leaseOwner: owner }, { $set: { leaseOwner: null, leaseUntil: 0 }, $inc: { revision: 1 } });
  }
  async due(limit = 100, excludeOids: Iterable<string> = []): Promise<Array<{ oid: string; brandId: string }>> {
    const now = Date.now();
    return this.collection.find({ ...usable, oid: { $nin: [...excludeOids] }, nextActionAt: { $ne: null, $lte: now }, dispatchUntil: { $lte: now }, leaseUntil: { $lte: now } })
      .sort({ nextActionAt: 1 }).limit(limit).project<{ oid: string; brandId: string }>({ oid: 1, brandId: 1 }).toArray();
  }
  async dispatchClaim(oid: string, cooldownMs = 10000, extend = false): Promise<boolean> {
    const now = Date.now();
    const result = await this.collection.updateOne(extend ? { ...usable, oid } : { ...usable, oid, dispatchUntil: { $lte: now }, leaseUntil: { $lte: now }, nextActionAt: { $ne: null, $lte: now } }, {
      $set: { dispatchUntil: Date.now() + cooldownMs }, $inc: { revision: 1 }
    });
    return result.matchedCount === 1;
  }
}
