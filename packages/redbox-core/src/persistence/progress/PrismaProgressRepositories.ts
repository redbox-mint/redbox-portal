import { persistenceQueryFields } from '../scalars.js';
import { assertPersistencePage } from '../pagination.js';
import type { CorePrismaClient } from '../prisma/client.js';
import type { Contract } from '../prisma/generated/contract.js';
import type { MongoCollection } from '@prisma/orm-mongo/orm';
import { prismaModelValues } from '../prisma/modelValues.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import type { ProgressRepositories, ProgressRow, ProgressQuery, WorkspaceStatus } from './ProgressRepositories.js';
import { progressId as id, encodeProgress, decodeProgress, progressOperation, progressFields } from './physical.js';
import { namedQueryCriteria, namedQueryScalar, namedQueryFieldType } from '../reference/NamedQueryExecution.js';
import { PersistenceError } from '../errors.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';

type ProgressCollection = 'asynchprogress' | 'workspaceasync';
type Values = Record<string, unknown>;
export interface ProgressDocuments {
  create(collection: ProgressCollection, values: Values): Promise<Values>;
  list(collection: ProgressCollection, where: Values, page?: PostgresqlDocumentPage): Promise<Values[]>;
  update(collection: ProgressCollection, where: Values, values: Values): Promise<Values | null>;
  updateAll(collection: ProgressCollection, where: Values, values: Values): Promise<Values[]>;
  delete(collection: ProgressCollection, where: Values, many: boolean): Promise<void | Values | null>;
}

/** Private translation of the existing progress-screen dialect. */
export function progressCriteria(criteria: ProgressQuery): Record<string, unknown> {
  // Validate the loaded-query dialect before generating private native predicates.
  const validated = namedQueryCriteria(criteria, false, true);
  const translate = (where: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(where)
        .map(([field, value]) => {
          if (field === '$and' || field === '$or') return [field, (value as Record<string, unknown>[]).map(translate)];
          if (field === 'id' || field === 'branding') {
            const convert = (value: unknown) => (value === null ? null : id(value));
            value =
              value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(
                    Object.entries(value).map(([op, v]) => [op, Array.isArray(v) ? v.map(convert) : convert(v)])
                  )
                : convert(value);
          }
          value = namedQueryScalar(value, namedQueryFieldType(field, progressFields.asynchprogress));
          if (value && typeof value === 'object' && Object.hasOwn(value, '$regex'))
            value = Object.fromEntries(Object.entries(value).filter(([op]) => op !== '$options'));
          return [field === 'id' ? '_id' : field, value];
        })
        .filter(
          ([, value]) =>
            !(value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)
        )
    );
  return translate(namedQueryCriteria(validated, true));
}
/** Validate the write envelope before extracting where; no write option may be discarded. */
function progressWriteCriteria(criteria: ProgressQuery): Record<string, unknown> {
  const clauses = ['where', 'limit', 'skip', 'sort', 'select', 'omit'];
  const invalid = (): never => {
    throw new PersistenceError(
      'E_INVALID_CRITERIA',
      'Progress writes require criteria without pagination, ordering or projection clauses. Put predicates inside where or use a direct predicate.'
    );
  };
  if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria)) invalid();
  if (clauses.slice(1).some(key => criteria[key] !== undefined)) invalid();
  const wrapped = Object.keys(criteria).some(key => clauses.includes(key));
  if (wrapped && Object.entries(criteria).some(([key, value]) => !clauses.includes(key) && value !== undefined))
    invalid();
  let where: unknown = wrapped ? criteria.where : criteria;
  if (where === null || where === undefined) where = {};
  if (Array.isArray(where) || typeof where === 'string' || typeof where === 'number') where = { id: where };
  return progressCriteria(where as ProgressQuery);
}
export function prismaProgressRepositories(client: CorePrismaClient): ProgressRepositories {
  const model = (collection: ProgressCollection) =>
    client.orm[collection] as MongoCollection<Contract, 'AsynchProgress' | 'WorkspaceAsync'>;
  return progressRepositories({
    create: (collection, values) => model(collection).create(prismaModelValues(values)),
    async list(collection, where, page = {}) {
      let query = model(collection).where(prismaModelFilter(where));
      if (page.sort && Object.keys(page.sort).length) query = query.orderBy(page.sort);
      if (page.start !== undefined) query = query.offset(page.start);
      if (page.rows !== undefined) query = query.limit(page.rows);
      return query.all().toArray();
    },
    update: (collection, where, values) =>
      model(collection).where(prismaModelFilter(where)).update(prismaModelValues(values)),
    async updateAll(collection, criteria, values) {
      const rows = model(collection);
      const where = prismaModelFilter(criteria);
      const patch = prismaModelValues(values);
      // Repeat the original predicate on each write so an intervening state change wins.
      const ids = await rows.where(where).select('_id').all().toArray();
      const result: Values[] = [];
      for (const row of ids) {
        const updated = await rows.where(where).where({ _id: row._id }).update(patch);
        if (updated) result.push(updated);
      }
      return result;
    },
    async delete(collection, where, many) {
      const query = model(collection).where(prismaModelFilter(where));
      if (!many) return query.delete();
      await query.deleteAndCount();
      return undefined;
    },
  });
}

export function progressRepositories(documents: ProgressDocuments): ProgressRepositories {
  return {
    progress: {
      startProgress: values =>
        progressOperation(async () => {
          return decodeProgress<ProgressRow>(
            'asynchprogress',
            await documents.create('asynchprogress', encodeProgress('asynchprogress', values)),
            true
          )!;
        }),
      listProgress: criteria =>
        progressOperation(async () => {
          const { where, sort, skip, limit, ...direct } = criteria;
          if (
            Object.hasOwn(criteria, 'select') ||
            Object.hasOwn(criteria, 'omit') ||
            (where !== undefined && Object.keys(direct).length)
          )
            throw new PersistenceError(
              'progress-query',
              'Unsupported progress query option. Use where, sort, skip and limit.'
            );
          if (where !== undefined && (!where || typeof where !== 'object' || Array.isArray(where)))
            throw new PersistenceError('progress-query', 'Progress where must be a plain expression.');
          const criteriaWhere = progressCriteria((where ?? direct) as ProgressQuery);
          const order: Record<string, 1 | -1> = {};
          if (sort !== undefined) {
            const entries = typeof sort === 'string' ? [sort] : Array.isArray(sort) ? sort : [sort];
            for (const entry of entries) {
              if (
                typeof entry !== 'string' &&
                (!entry ||
                  typeof entry !== 'object' ||
                  Array.isArray(entry) ||
                  ![Object.prototype, null].includes(Object.getPrototypeOf(entry)))
              )
                throw new PersistenceError(
                  'progress-query',
                  'Progress ordering requires string or plain object terms.'
                );
              const terms = typeof entry === 'string' ? [entry.trim().split(/\s+/)] : Object.entries(entry);
              if (terms.length > 1 || terms.some(term => term.length > 2))
                throw new PersistenceError('progress-query', 'Progress ordering requires one attribute per term.');
              for (const [field, direction = 'ASC'] of terms) {
                namedQueryFieldType(field, progressFields.asynchprogress);
                const canonicalDirection = typeof direction === 'string' ? direction.toUpperCase() : direction;
                if (
                  !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field) ||
                  Object.hasOwn(order, field === 'id' ? '_id' : field) ||
                  !(
                    canonicalDirection === 'ASC' ||
                    canonicalDirection === 'DESC' ||
                    canonicalDirection === 1 ||
                    canonicalDirection === -1
                  )
                )
                  throw new PersistenceError('progress-query', 'Unsupported progress ordering.');
                order[field === 'id' ? '_id' : field] =
                  canonicalDirection === 'DESC' || canonicalDirection === -1 ? -1 : 1;
              }
            }
          }
          assertPersistencePage(
            [skip, limit].filter(value => value !== undefined),
            'progress-query'
          );
          if (limit === 0) return [];
          const rows = await documents.list('asynchprogress', criteriaWhere, {
            sort: order,
            start: skip === undefined ? undefined : Number(skip),
            rows: limit === undefined ? undefined : Number(limit),
          });
          return rows.map(row => decodeProgress<ProgressRow>('asynchprogress', row, true)!);
        }),
      reviseProgress: (criteria, values) =>
        progressOperation(async () => {
          const where = progressWriteCriteria(criteria);
          const patch = encodeProgress('asynchprogress', values, true);
          const rows = await documents.updateAll('asynchprogress', where, patch);
          return rows.map(row => decodeProgress<ProgressRow>('asynchprogress', row, true)!);
        }),
      removeProgress: criteria =>
        progressOperation(async () => {
          await documents.delete('asynchprogress', progressWriteCriteria(criteria), true);
        }),
    },
    workspaces: {
      registerWork: values =>
        progressOperation(async () => {
          return decodeProgress<WorkspaceStatus>(
            'workspaceasync',
            await documents.create('workspaceasync', encodeProgress('workspaceasync', values)),
            true
          )!;
        }),
      reviseStatus: (identity, values) =>
        progressOperation(async () => {
          const row = await documents.update(
            'workspaceasync',
            { _id: id(identity) },
            encodeProgress('workspaceasync', values, true)
          );
          return row ? [decodeProgress<WorkspaceStatus>('workspaceasync', row, true)!] : [];
        }),
      listStatus: (status, recordType) =>
        progressOperation(async () =>
          (await documents.list('workspaceasync', persistenceQueryFields({ status, recordType }))).map(row =>
            decodeProgress<WorkspaceStatus>('workspaceasync', row, true)!
          )
        ),
      removeWork: identity =>
        progressOperation(async () => {
          await documents.delete('workspaceasync', { _id: id(identity) }, false);
        }),
    },
  };
}
