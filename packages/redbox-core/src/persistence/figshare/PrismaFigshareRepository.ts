import { Decimal128, type Db, type Document, type WithId } from 'mongodb';
import { MongoAndExpr, MongoExprFilter } from '@prisma/orm-mongo/query-ast';
import { FigshareBindingConflict } from '../../services/figshare-v2/sync-store';
import { FigshareRepairRequired } from '../../services/figshare-v2/execution';
import {
  bindingKeys,
  canonicalArticleId,
  figshareArticleReference,
  invalidArticleReason,
} from '../../services/figshare-v2/binding-identity';
import { bindingDuplicate, blockedBinding, conflictMessage, readState, storedState, usable } from './bindings';
import type { CorePrismaClient } from '../prisma/client';
import { prismaCommand } from '../prisma/documents';
import { prismaModelValues } from '../prisma/modelValues';
import { prismaModelFilter } from '../prisma/modelFilter';
import { MongoAggFieldRef as Ref, MongoAggLiteral as Lit, MongoAggOperator as Op } from '@prisma/orm-mongo/query-ast';

import type {
  FigshareSyncModel,
  FigshareIntentKind,
  FigshareSourceIntent,
  FigshareWork,
} from '../../model/storage/FigshareSyncModel';
import type { FigshareSyncRepository } from './FigshareSyncRepository';
import { FigshareLeaseLost, nextAction } from '../../services/figshare-v2/sync-store';
import { assertJsonValue } from '../cache/validation';
import { PersistenceError } from '../errors';
const emptyWork = (): FigshareWork => ({
  requested: 0,
  processed: 0,
  sourceGeneration: 0,
  dueAt: null,
  policies: [],
  requestedBy: '',
});
/** All compound mutations use revision CAS; workers additionally match an unexpired owner. */
export function prismaFigshareRepository(client: CorePrismaClient, db: Db): FigshareSyncRepository {
  // Only physical BSON identity, server-side review and legacy reference predicates
  // need driver options unavailable through the model codecs.
  const physical = () => db.collection<FigshareSyncModel>('figsharesync');
  const legacyIds = new WeakSet<FigshareSyncModel>();
  const reviews = new WeakMap<FigshareSyncModel, WithId<FigshareSyncModel>>();
  const leaseFilter = (filter: Document, comparison: '$gt' | '$lte') =>
    MongoAndExpr.of([
      prismaModelFilter({ ...usable, ...filter }),
      MongoExprFilter.of(Op.of(comparison, [Ref.of('leaseUntil'), Op.of('$toLong', Ref.of('$NOW'))])),
    ]);
  const operation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      if (bindingDuplicate(error)) throw new FigshareBindingConflict();
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 11000 &&
        'keyPattern' in error &&
        error.keyPattern &&
        typeof error.keyPattern === 'object' &&
        'oid' in error.keyPattern &&
        Object.keys(error.keyPattern).length === 1
      )
        throw new PersistenceError('E_UNIQUE', 'Figshare duplicate key: OID already exists.');
      throw new PersistenceError(
        'figshare-operation',
        'Figshare durable state operation failed. Re-read durable state before retrying an unknown outcome.'
      );
    }
  };
  const plain = (value: unknown): void => {
    try {
      assertJsonValue(value);
    } catch {
      throw new PersistenceError(
        'invalid-figshare',
        'Figshare state requires plain JSON; inspect unsupported stored values without rewriting.'
      );
    }
  };
  const validateState = (state: FigshareSyncModel): void => {
    plain(state);
    const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
    if (
      typeof state.oid !== 'string' ||
      !state.oid ||
      typeof state.brandId !== 'string' ||
      !state.brandId ||
      !Number.isSafeInteger(state.revision) ||
      state.revision < 0 ||
      !Number.isSafeInteger(state.importedGeneration) ||
      state.importedGeneration < 0 ||
      !numeric(state.leaseUntil) ||
      !numeric(state.dispatchUntil) ||
      (state.nextActionAt !== null && !numeric(state.nextActionAt)) ||
      (state.leaseOwner !== null && typeof state.leaseOwner !== 'string') ||
      !Array.isArray(state.receipts) ||
      !state.checkpoints ||
      typeof state.checkpoints !== 'object' ||
      Array.isArray(state.checkpoints) ||
      !state.work ||
      ['sync', 'cleanup', 'observe'].some(kind => {
        const work = Reflect.get(state.work, kind);
        return (
          !work ||
          typeof work !== 'object' ||
          !numeric(work.requested) ||
          !numeric(work.processed) ||
          !numeric(work.sourceGeneration) ||
          (work.dueAt !== null && !numeric(work.dueAt)) ||
          !Array.isArray(work.policies) ||
          typeof work.requestedBy !== 'string'
        );
      })
    )
      throw new PersistenceError(
        'invalid-figshare',
        'Unsupported Figshare physical state. Inventory revision/generations and numeric millisecond leases without rewriting.'
      );
  };
  const identity = (value: unknown): void => {
    if (typeof value !== 'string' || !value)
      throw new PersistenceError('invalid-figshare', 'Figshare identifiers and owners require nonempty strings.');
  };
  const duration = (value: number): void => {
    if (!Number.isFinite(value) || value <= 0)
      throw new PersistenceError(
        'invalid-figshare',
        'Figshare lease and dispatch durations require positive milliseconds.'
      );
  };
  const initialState = (oid: string, brandId: string): FigshareSyncModel => ({
    oid,
    brandId,
    revision: 0,
    importedGeneration: 0,
    work: { sync: emptyWork(), cleanup: emptyWork(), observe: emptyWork() },
    nextActionAt: null,
    dispatchUntil: 0,
    leaseOwner: null,
    leaseUntil: 0,
    receipts: [],
    checkpoints: {},
    status: 'queued',
  });
  const repository: FigshareSyncRepository = {
    async assertReady() {},
    async initialise(oid: string, brandId: string): Promise<void> {
      const initial = initialState(oid, brandId);
      validateState(initial);
      try {
        await operation(() =>
          client.orm.figsharesync
            .where({ oid })
            .upsert({ create: { ...prismaModelValues({ ...initial }), revision: initial.revision }, update: {} })
        );
      } catch (e) {
        if (!(e instanceof Error && 'code' in e && (e.code === 11000 || e.code === 'E_UNIQUE'))) throw e;
      }
      const saved = await repository.get(oid);
      if (saved?.brandId !== brandId)
        throw new Error('Figshare record brand changed; administrative reconciliation required');
    },
    async get(oid: string, mode?: 'inspection'): Promise<FigshareSyncModel | null> {
      identity(oid);
      // Whole-state CAS needs the physical field presence; an ORM read would turn
      // absent optional fields into null and a replacement would store those nulls.
      const row = await operation(() =>
        prismaCommand<{ state: unknown } | undefined>(
          client,
          client.query
            .from('figsharesync')
            .match(f => f.oid.eq(oid))
            .limit(1)
            .project(() => ({
              state: {
                node: Op.of('$unsetField', { field: Lit.of('_id'), input: Ref.of('$ROOT') }),
                _field: { codecId: 'mongo/json@1', nullable: false },
              },
            }))
            .build()
        )
      );
      if (!row) return null;
      const state = row.state as FigshareSyncModel;
      if ([state.articleId, state.binding?.articleId].some(id => id != null && typeof id !== 'string'))
        legacyIds.add(state);
      readState(state);
      // Decimal128 cannot establish file identity. Preserve distinct evidence for the
      // snapshot while keeping the panel read-only and normal writes strictly JSON.
      if (mode === 'inspection' && Array.isArray(state.receipts)) {
        for (const receipt of state.receipts) {
          const id: unknown = receipt?.fileId;
          if (id instanceof Decimal128) receipt.fileId = JSON.stringify(id.toJSON());
        }
      }
      // Quarantine may retain non-JSON legacy BSON identifiers. Never write such a row.
      if (state.bindingConflict && legacyIds.has(state)) {
        // Only the quarantined ID fields may hold unsupported BSON.
        const copy = { ...state };
        delete copy.articleId;
        if (copy.binding) {
          copy.binding = { ...copy.binding };
          delete copy.binding.articleId;
        }
        validateState(copy);
      } else validateState(state);
      return state;
    },
    async change(
      oid: string,
      fn: (state: FigshareSyncModel) => void | Promise<void>,
      owner?: string,
      reviewed?: FigshareSyncModel
    ): Promise<FigshareSyncModel> {
      if (owner !== undefined) identity(owner);
      const snapshot = reviewed && reviews.get(reviewed);
      if (reviewed && (!owner || !snapshot || snapshot.oid !== oid || snapshot.leaseOwner !== owner))
        throw new FigshareLeaseLost();
      for (let attempt = 0; attempt < 30; attempt++) {
        const state = await repository.get(oid);
        if (reviewed) await repository.assertOwner(oid, owner!);
        if (state?.bindingConflict) throw new Error(conflictMessage);
        if (!state) throw new Error(`Missing Figshare state for ${oid}`);
        if (owner && (state.leaseOwner !== owner || state.leaseUntil <= Date.now())) throw new FigshareLeaseLost();
        const revision = state.revision;
        const brand = state.brandId;
        const previous = bindingKeys(state);
        if (previous.bindingConflict) throw new FigshareRepairRequired(invalidArticleReason);
        const original = legacyIds.has(state)
          ? await operation(() =>
              physical().findOne(
                { oid, revision },
                {
                  projection: { articleId: 1, 'binding.articleId': 1 },
                  promoteValues: false,
                }
              )
            )
          : null;
        if (legacyIds.has(state) && !original) continue;
        await fn(state);
        plain(state);
        if (state.oid !== oid || state.brandId !== brand || state.revision !== revision)
          throw new PersistenceError(
            'invalid-figshare',
            'Figshare identity, brand and revision are immutable during a state change.'
          );
        delete state.namespaceKey;
        delete state.articleKey;
        const keys = bindingKeys(state);
        if (
          keys.bindingConflict &&
          !keys.articleKey &&
          [state.articleId, state.binding?.articleId].some(id => id != null && !canonicalArticleId(id))
        )
          throw new FigshareRepairRequired(invalidArticleReason);
        if (
          keys.articleKey &&
          !keys.bindingConflict &&
          (previous.articleKey !== keys.articleKey || previous.namespaceKey !== keys.namespaceKey)
        ) {
          const ambiguous = await operation(() =>
            client.orm.figsharesync
              .where(
                prismaModelFilter({
                  oid: { $ne: oid },
                  bindingConflict: true,
                  waitingReason: 'invalid_article_id',
                  namespaceKey: { $in: [keys.namespaceKey, null] },
                  articleKey: null,
                })
              )
              .select('oid')
              .first()
          );
          if (ambiguous) throw new FigshareRepairRequired(invalidArticleReason);
        }
        Object.assign(state, keys, keys.bindingConflict ? blockedBinding() : {});
        state.nextActionAt = nextAction(state.work);
        state.revision++;
        const filter: Document = { ...usable, oid, revision };
        if (owner) {
          filter.leaseOwner = owner;
          filter.leaseUntil = { $gt: Date.now() };
        }
        // A typed replacement stage preserves _id and exact field absence. Model patches
        // alone cannot represent whole-state replacement (including deleted optional keys).
        validateState(state);
        if (snapshot || original) {
          const conditions: Document[] = [];
          if (owner) conditions.push({ $gt: ['$leaseUntil', { $toLong: '$$NOW' }] });
          if (snapshot) conditions.push({ $eq: ['$$ROOT', { $literal: snapshot }] });
          if (conditions.length) filter.$expr = { $and: conditions };
          const write = await operation(() => physical().replaceOne(filter, storedState(state, original)));
          if (write.matchedCount) return state;
          continue;
        }
        const result = await operation(() =>
          prismaCommand<Record<string, unknown> | null>(
            client,
            client.query
              .from('figsharesync')
              .match(owner ? leaseFilter(filter, '$gt') : prismaModelFilter(filter))
              .findOneAndUpdate(f => [
                f.stage.replaceRoot(
                  Op.of('$setField', { field: Lit.of('_id'), input: Lit.of(state), value: Ref.of('_id') })
                ),
              ])
          )
        );
        if (result) return state;
      }
      throw new Error('Figshare state contention; retry the operation');
    },
    async importSource(oid: string, brandId: string, intent: FigshareSourceIntent): Promise<void> {
      if (intent.readiness !== 'ready') return;
      await repository.initialise(oid, brandId);
      await repository.change(oid, state => {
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
          state.status = 'queued';
          delete state.error;
          if (state.auditClosed) {
            delete state.audit;
            state.auditClosed = false;
          }
        }
      });
    },
    async request(oid: string, kind: FigshareIntentKind, dueAt = Date.now(), onlyIfIdle = false): Promise<void> {
      await repository.change(oid, state => {
        const work = state.work[kind];
        if (onlyIfIdle && work.requested > work.processed) return;
        work.requested++;
        work.dueAt = work.dueAt == null ? dueAt : Math.min(work.dueAt, dueAt);
      });
    },
    async claim(oid: string, brandId: string, owner: string, leaseMs: number): Promise<FigshareSyncModel | null> {
      identity(oid);
      identity(owner);
      duration(leaseMs);
      const now = Date.now();
      const row = await operation(() =>
        client.orm.figsharesync
          .where(
            leaseFilter({ oid, brandId, leaseUntil: { $lte: now }, nextActionAt: { $ne: null, $lte: now } }, '$lte')
          )
          .update(f => [
            f.leaseOwner.set(owner),
            f.leaseUntil.set(now + leaseMs),
            f.status.set('running'),
            f.revision.inc(1),
          ])
      );
      if (!row) return null;
      const state = await repository.get(oid);
      return state?.leaseOwner === owner && !state.bindingConflict ? state : null;
    },
    async renew(oid: string, owner: string, leaseMs: number): Promise<void> {
      identity(oid);
      identity(owner);
      duration(leaseMs);
      const result = await operation(() =>
        client.orm.figsharesync
          .where(leaseFilter({ oid, leaseOwner: owner, leaseUntil: { $gt: Date.now() } }, '$gt'))
          .update(f => [f.leaseUntil.set(Date.now() + leaseMs), f.revision.inc(1)])
      );
      if (!result) throw new FigshareLeaseLost();
    },
    async assertOwner(oid: string, owner: string): Promise<void> {
      identity(oid);
      identity(owner);
      if (
        !(await operation(() =>
          client.orm.figsharesync
            .where(leaseFilter({ oid, leaseOwner: owner, leaseUntil: { $gt: Date.now() } }, '$gt'))
            .first()
        ))
      )
        throw new FigshareLeaseLost();
    },
    async release(oid: string, owner: string): Promise<void> {
      identity(oid);
      identity(owner);
      await operation(() =>
        client.orm.figsharesync
          .where({ oid, leaseOwner: owner })
          .update(f => [f.leaseOwner.set(null), f.leaseUntil.set(0), f.revision.inc(1)])
      );
    },
    async due(limit = 100, excludeOids: Iterable<string> = []): Promise<Array<{ oid: string; brandId: string }>> {
      const now = Date.now();
      const rows = await operation(async () => {
        let query = client.orm.figsharesync
          .where(
            prismaModelFilter({
              ...usable,
              oid: { $nin: [...excludeOids] },
              nextActionAt: { $ne: null, $lte: now },
              dispatchUntil: { $lte: now },
              leaseUntil: { $lte: now },
            })
          )
          .orderBy({ nextActionAt: 1 });
        if (limit) query = query.limit(Math.abs(limit));
        return query.select('oid', 'brandId').all().toArray();
      });
      for (const row of rows) {
        identity(row.oid);
        identity(row.brandId);
      }
      return rows.map(row => ({ oid: row.oid!, brandId: row.brandId! }));
    },
    async dispatchClaim(oid: string, cooldownMs = 10000, extend = false): Promise<boolean> {
      identity(oid);
      duration(cooldownMs);
      const now = Date.now();
      const result = await operation(() =>
        client.orm.figsharesync
          .where(
            prismaModelFilter(
              extend
                ? { ...usable, oid }
                : {
                    ...usable,
                    oid,
                    dispatchUntil: { $lte: now },
                    leaseUntil: { $lte: now },
                    nextActionAt: { $ne: null, $lte: now },
                  }
            )
          )
          .update(f => [f.dispatchUntil.set(Date.now() + cooldownMs), f.revision.inc(1)])
      );
      return !!result;
    },
    async claimAdmin(oid, brandId, revision, owner, leaseMs) {
      identity(oid);
      identity(brandId);
      identity(owner);
      duration(leaseMs);
      const now = Date.now();
      const lease = { leaseOwner: owner, leaseUntil: now + leaseMs };
      let locked: WithId<FigshareSyncModel> | null;
      if (revision === null) {
        const initial = { ...initialState(oid, brandId), ...lease, revision: 1 };
        try {
          const { insertedId } = await operation(() => physical().insertOne(initial));
          locked = { _id: insertedId, ...initial };
        } catch (error) {
          if (error instanceof PersistenceError && error.code === 'E_UNIQUE') return null;
          throw error;
        }
      } else {
        locked = await operation(() =>
          physical().findOneAndUpdate(
            {
              ...usable,
              oid,
              brandId,
              revision,
              leaseUntil: { $lte: now },
              $expr: { $lte: ['$leaseUntil', { $toLong: '$$NOW' }] },
            },
            { $set: lease, $inc: { revision: 1 } },
            { returnDocument: 'after', promoteLongs: false }
          )
        );
      }
      if (!locked) return null;
      const { _id, ...fields } = locked;
      const state = readState({ ...fields, ...(fields.binding ? { binding: { ...fields.binding } } : {}) });
      validateState(state);
      const reviewed = structuredClone(state);
      reviews.set(reviewed, locked);
      return reviewed;
    },
    async bindingReferences(namespace, articleId, exceptOid, limit) {
      return operation(() =>
        physical()
          .find(
            {
              oid: { $ne: exceptOid },
              $or: [
                figshareArticleReference('articleId', articleId, namespace),
                figshareArticleReference('binding.articleId', articleId, namespace),
              ],
            },
            { projection: { _id: 0, namespace: 1, 'binding.namespace': 1 }, maxTimeMS: 5000 }
          )
          .limit(limit)
          .toArray()
      );
    },
    async findOtherBinding(namespace: string, articleId: string, exceptOid: string): Promise<{ oid: string } | null> {
      const row = await operation(() =>
        client.orm.figsharesync
          .where(prismaModelFilter({ namespace, articleId, oid: { $ne: exceptOid } }))
          .select('oid')
          .first()
      );
      if (row) identity(row.oid);
      return row ? { oid: row.oid! } : null;
    },
  };
  return repository;
}
