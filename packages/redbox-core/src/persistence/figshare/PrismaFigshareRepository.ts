import { mongoPreviews } from './previews.js';
import { MongoAndExpr, MongoExprFilter } from '@prisma/orm-mongo/query-ast';
import {
  bindingKeys,
  canonicalArticleId,
  canonicalNamespace,
  invalidArticleReason,
} from '../../services/figshare-v2/binding-identity.js';
import { FigshareRepairRequired } from '../../services/figshare-v2/execution.js';
import { FigshareBindingConflict } from '../../services/figshare-v2/sync-store.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaCommand } from '../prisma/documents.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { MongoAggFieldRef as Ref, MongoAggLiteral as Lit, MongoAggOperator as Op } from '@prisma/orm-mongo/query-ast';

import type {
  FigshareSyncModel,
  FigshareIntentKind,
  FigshareSourceIntent,
  FigshareWork,
} from '../../model/storage/FigshareSyncModel.js';
import type { FigshareSyncRepository } from './FigshareSyncRepository.js';
import { FigshareLeaseLost, nextAction } from '../../services/figshare-v2/sync-store.js';
import { assertJsonValue } from '../cache/validation.js';
import { PersistenceError } from '../errors.js';
function blockedBinding(duplicate = false) {
  const now = new Date().toISOString();
  return {
    bindingConflict: true,
    status: 'repair_required' as const,
    waitingReason: duplicate ? 'duplicate_binding' : 'invalid_article_id',
    error: {
      category: 'repair',
      message: duplicate ? new FigshareBindingConflict().message : invalidArticleReason,
      count: 1,
      firstAt: now,
      lastAt: now,
      terminal: true,
    },
  };
}

/** Present safe historical numbers to the worker and admin as canonical strings. */
function readState<T extends FigshareSyncModel | null>(row: T): T {
  if (row?.articleId != null) row.articleId = canonicalArticleId(row.articleId) ?? row.articleId;
  if (row?.binding?.articleId != null)
    row.binding.articleId = canonicalArticleId(row.binding.articleId) ?? row.binding.articleId;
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
const usable = { bindingConflict: { $ne: true } };
const emptyWork = (): FigshareWork => ({
  requested: 0,
  processed: 0,
  sourceGeneration: 0,
  dueAt: null,
  policies: [],
  requestedBy: '',
});
type Values = Record<string, unknown>;
interface FigshareDocuments {
  previews: FigshareSyncRepository['previews'];
  insert(initial: FigshareSyncModel): Promise<unknown>;
  initialise(oid: string, initial: FigshareSyncModel): Promise<unknown>;
  get(oid: string): Promise<FigshareSyncModel | null>;
  replace(where: Values, state: FigshareSyncModel, reviewed?: FigshareSyncModel): Promise<unknown>;
  update(where: Values, values: Partial<FigshareSyncModel>): Promise<Values | null>;
  list(
    where: Values,
    page?: Omit<PostgresqlDocumentPage, 'select'> & { select?: readonly ('oid' | 'brandId')[] }
  ): Promise<Values[]>;
}
export function prismaFigshareRepository(client: CorePrismaClient): FigshareSyncRepository {
  const model = client.orm.figsharesync;
  return figshareRepository({
    previews: mongoPreviews(client),
    insert: initial => model.create({ ...prismaModelValues({ ...initial }), revision: initial.revision }),
    initialise: (oid, initial) =>
      model.where({ oid }).upsert({
        create: { ...prismaModelValues({ ...initial }), revision: initial.revision },
        update: {},
      }),
    async get(oid) {
      const row = await prismaCommand<{ state: unknown } | undefined>(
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
      );
      return row ? (row.state as FigshareSyncModel) : null;
    },
    replace: (where, state, reviewed) =>
      prismaCommand<Record<string, unknown> | null>(
        client,
        client.query
          .from('figsharesync')
          .match(
            reviewed
              ? MongoAndExpr.of([
                  prismaModelFilter(where),
                  MongoExprFilter.of(
                    Op.of('$eq', [
                      Op.of('$unsetField', { field: Lit.of('_id'), input: Ref.of('$ROOT') }),
                      Lit.of(reviewed),
                    ])
                  ),
                  MongoExprFilter.of(Op.of('$gt', [Ref.of('leaseUntil'), Op.of('$toLong', Ref.of('$NOW'))])),
                ])
              : prismaModelFilter(where)
          )
          .findOneAndUpdate(f => [
            f.stage.replaceRoot(
              Op.of('$setField', { field: Lit.of('_id'), input: Lit.of(state), value: Ref.of('_id') })
            ),
          ])
      ),
    update: (where, values) =>
      model.where(prismaModelFilter(where)).update(f => [
        ...Object.entries(values).map(([field, value]) => {
          switch (field) {
            case 'leaseOwner':
              return f.leaseOwner.set(value as string | null);
            case 'leaseUntil':
              return f.leaseUntil.set(value as number);
            case 'status':
              return f.status.set(value as string);
            case 'dispatchUntil':
              return f.dispatchUntil.set(value as number);
            default:
              throw new PersistenceError('invalid-figshare', 'Unsupported Figshare lease update.');
          }
        }),
        f.revision.inc(1),
      ]),
    async list(where, page = {}) {
      let query = model.where(prismaModelFilter(where));
      if (page.sort) query = query.orderBy(page.sort);
      if (page.rows) query = query.limit(page.rows);
      if (page.select?.length) query = query.select(...page.select);
      return query.all().toArray();
    },
  });
}

/** All compound mutations use revision CAS; workers additionally match an unexpired owner. */
export function figshareRepository(documents: FigshareDocuments): FigshareSyncRepository {
  const operation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
        throw new PersistenceError(
          'E_UNIQUE',
          'Figshare duplicate key: OID or exclusive namespace/article binding conflict.'
        );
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
  const emptyState = (oid: string, brandId: string) => {
    const initial: FigshareSyncModel = {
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
    };
    validateState(initial);
    return initial;
  };
  const unique = (error: unknown) => error instanceof PersistenceError && error.code === 'E_UNIQUE';
  const block = async (state: FigshareSyncModel, duplicate: boolean, namespaceKey?: string) => {
    if (namespaceKey) state.namespaceKey = namespaceKey;
    const revision = state.revision++;
    Object.assign(state, blockedBinding(duplicate));
    await operation(() => documents.replace({ oid: state.oid, revision }, state));
  };
  const needsKeys = {
    namespaceKey: null,
    bindingConflict: null,
    $or: [{ articleId: { $ne: null } }, { 'binding.articleId': { $ne: null } }],
  };
  const repository: FigshareSyncRepository = {
    previews: documents.previews,
    async indexBindings() {
      // One bounded page at a time. Run before accepting work. Keep the incumbent reservation on duplicate rows.
      let after = '';
      for (;;) {
        const rows = await operation(() =>
          documents.list({ oid: { $gt: after }, ...needsKeys }, { rows: 100, sort: { oid: 1 }, select: ['oid'] })
        );
        for (const row of rows) {
          after = String(row.oid);
          const state = await operation(() => documents.get(after));
          if (!state || state.namespaceKey || state.bindingConflict) continue;
          const keys = bindingKeys(state);
          if (!keys.articleKey && !keys.bindingConflict) continue;
          const revision = state.revision;
          const updated = {
            ...state,
            ...keys,
            ...(keys.bindingConflict ? blockedBinding() : {}),
            revision: revision + 1,
          };
          try {
            await operation(() => documents.replace({ oid: after, revision }, updated));
          } catch (error) {
            if (!unique(error) || !keys.namespaceKey || !keys.articleKey) throw error;
            const other = await repository.findOtherBinding(keys.namespaceKey, keys.articleKey, after);
            const incumbent = other && (await operation(() => documents.get(other.oid)));
            if (!incumbent) throw error;
            if (!incumbent.bindingConflict) await block(incumbent, true);
            await block(state, true, keys.namespaceKey);
          }
        }
        if (rows.length < 100) break;
      }
    },
    async claimAdmin(oid, brandId, revision, owner, leaseMs) {
      identity(oid);
      identity(brandId);
      identity(owner);
      duration(leaseMs);
      const now = Date.now();
      const lease = { leaseOwner: owner, leaseUntil: now + leaseMs };
      if (revision === null) {
        const state = { ...emptyState(oid, brandId), ...lease, revision: 1 };
        try {
          await operation(() => documents.insert(state));
          return state;
        } catch (error) {
          if (unique(error)) return null;
          throw error;
        }
      }
      const result = await operation(() =>
        documents.update({ ...usable, oid, brandId, revision, leaseUntil: { $lte: now } }, lease)
      );
      if (!result) return null;
      const locked = await repository.get(oid);
      if (!locked || locked.leaseOwner !== owner || locked.revision !== revision + 1) return null;
      return locked;
    },
    async assertReady() {
      const rows = await operation(() => documents.list(needsKeys, { rows: 1, select: ['oid'] }));
      if (rows.length)
        throw new PersistenceError(
          'index-readiness',
          'Run indexes:ensure with Figshare writers stopped to reserve existing article IDs.'
        );
    },
    async initialise(oid: string, brandId: string): Promise<void> {
      const initial = emptyState(oid, brandId);
      try {
        await operation(() => documents.initialise(oid, initial));
      } catch (e) {
        if (!(e instanceof Error && 'code' in e && (e.code === 11000 || e.code === 'E_UNIQUE'))) throw e;
      }
      const saved = await repository.get(oid);
      if (saved?.brandId !== brandId)
        throw new Error('Figshare record brand changed; administrative reconciliation required');
    },
    async get(oid: string): Promise<FigshareSyncModel | null> {
      identity(oid);
      const state = await operation(() => documents.get(oid));
      if (state) validateState(state);
      return readState(state);
    },
    async change(
      oid: string,
      fn: (state: FigshareSyncModel) => void | Promise<void>,
      owner?: string,
      reviewed?: FigshareSyncModel
    ): Promise<FigshareSyncModel> {
      if (owner !== undefined) identity(owner);
      for (let attempt = 0; attempt < 30; attempt++) {
        const original = await operation(() => documents.get(oid));
        if (original) validateState(original);
        const state = readState(structuredClone(original));
        if (state?.bindingConflict) throw new FigshareBindingConflict();
        if (!state) throw new Error(`Missing Figshare state for ${oid}`);
        if (owner && (state.leaseOwner !== owner || state.leaseUntil <= Date.now())) throw new FigshareLeaseLost();
        const revision = state.revision;
        const brand = state.brandId;
        const prior = bindingKeys(state);
        if (prior.bindingConflict) throw new FigshareRepairRequired(invalidArticleReason);
        await fn(state);
        delete state.namespaceKey;
        delete state.articleKey;
        const keys = bindingKeys(state);
        if (keys.bindingConflict) throw new FigshareRepairRequired(invalidArticleReason);
        if (keys.articleKey && (keys.namespaceKey !== prior.namespaceKey || keys.articleKey !== prior.articleKey)) {
          const ambiguous = await operation(() =>
            documents.list(
              {
                oid: { $ne: oid },
                bindingConflict: true,
                waitingReason: 'invalid_article_id',
                articleKey: null,
                $or: [{ namespaceKey: keys.namespaceKey }, { namespaceKey: null }],
              },
              { rows: 1, select: ['oid'] }
            )
          );
          if (ambiguous.length) throw new FigshareRepairRequired(invalidArticleReason);
        }
        Object.assign(state, keys);
        if (state.oid !== oid || state.brandId !== brand || state.revision !== revision)
          throw new PersistenceError(
            'invalid-figshare',
            'Figshare identity, brand and revision are immutable during a state change.'
          );
        state.nextActionAt = nextAction(state.work);
        state.revision++;
        const filter: Record<string, unknown> = { oid, revision };
        if (owner) {
          filter.leaseOwner = owner;
          filter.leaseUntil = { $gt: Date.now() };
        }
        validateState(state);
        const result = await operation(() =>
          documents.replace(
            filter,
            storedState(state, original),
            reviewed ? storedState(reviewed, original) : undefined
          )
        ).catch(error => {
          if (unique(error)) throw new FigshareBindingConflict();
          throw error;
        });
        if (result) return state;
        if (reviewed) throw new FigshareLeaseLost();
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
        documents.update(
          { ...usable, oid, brandId, leaseUntil: { $lte: now }, nextActionAt: { $ne: null, $lte: now } },
          {
            leaseOwner: owner,
            leaseUntil: now + leaseMs,
            status: 'running',
          }
        )
      );
      if (!row) return null;
      // Read the physical row so absent JSON fields stay absent for worker evidence comparisons.
      const state = await repository.get(oid);
      return state?.leaseOwner === owner ? state : null;
    },
    async renew(oid: string, owner: string, leaseMs: number): Promise<void> {
      identity(oid);
      identity(owner);
      duration(leaseMs);
      const result = await operation(() =>
        documents.update(
          { oid, leaseOwner: owner, leaseUntil: { $gt: Date.now() } },
          { leaseUntil: Date.now() + leaseMs }
        )
      );
      if (!result) throw new FigshareLeaseLost();
    },
    async assertOwner(oid: string, owner: string): Promise<void> {
      identity(oid);
      identity(owner);
      const rows = await operation(() =>
        documents.list({ oid, leaseOwner: owner, leaseUntil: { $gt: Date.now() } }, { rows: 1 })
      );
      if (!rows.length) throw new FigshareLeaseLost();
    },
    async release(oid: string, owner: string): Promise<void> {
      identity(oid);
      identity(owner);
      await operation(() => documents.update({ oid, leaseOwner: owner }, { leaseOwner: null, leaseUntil: 0 }));
    },
    async due(limit = 100, excludeOids: Iterable<string> = []): Promise<Array<{ oid: string; brandId: string }>> {
      const now = Date.now();
      const rows = await operation(() =>
        documents.list(
          {
            ...usable,
            oid: { $nin: [...excludeOids] },
            nextActionAt: { $ne: null, $lte: now },
            dispatchUntil: { $lte: now },
            leaseUntil: { $lte: now },
          },
          { sort: { nextActionAt: 1 }, rows: limit ? Math.abs(limit) : undefined, select: ['oid', 'brandId'] }
        )
      );
      for (const row of rows) {
        identity(row.oid);
        identity(row.brandId);
      }
      return rows.map(row => ({ oid: String(row.oid), brandId: String(row.brandId) }));
    },
    async dispatchClaim(oid: string, cooldownMs = 10000, extend = false): Promise<boolean> {
      identity(oid);
      duration(cooldownMs);
      const now = Date.now();
      const result = await operation(() =>
        documents.update(
          extend
            ? { oid }
            : { oid, dispatchUntil: { $lte: now }, leaseUntil: { $lte: now }, nextActionAt: { $ne: null, $lte: now } },
          {
            dispatchUntil: now + cooldownMs,
          }
        )
      );
      return !!result;
    },
    async claimAdministration(oid: string, owner: string, leaseMs: number): Promise<boolean> {
      identity(oid);
      identity(owner);
      duration(leaseMs);
      const row = await operation(() =>
        documents.update(
          { oid, leaseUntil: { $lte: Date.now() } },
          { leaseOwner: owner, leaseUntil: Date.now() + leaseMs }
        )
      );
      return !!row && row.leaseOwner === owner && typeof row.leaseUntil === 'number' && row.leaseUntil > Date.now();
    },
    async findOtherBinding(namespace: string, articleId: string, exceptOid: string): Promise<{ oid: string } | null> {
      const [row] = await operation(() =>
        documents.list(
          {
            $or: [
              { namespace, articleId },
              { namespaceKey: canonicalNamespace(namespace), articleKey: articleId },
            ],
            oid: { $ne: exceptOid },
          },
          { select: ['oid'], rows: 1 }
        )
      );
      if (row) identity(row.oid);
      return row ? { oid: String(row.oid) } : null;
    },
  };
  return repository;
}
