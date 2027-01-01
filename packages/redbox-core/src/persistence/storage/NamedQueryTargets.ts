import type { PersistenceOwner } from '../owner.js';
import { projectNamedQueryRecords } from '../reference/projection.js';
import type { NamedQueryRequest, NamedQueryPage } from '../reference/NamedQueryExecution.js';
import { namedQueryCriteria, namedQueryFieldType, namedQueryScalar } from '../reference/NamedQueryExecution.js';
import type { DefinitionValues } from '../reference/ReferenceRepositories.js';
import { persistenceObjectId } from '../mongodb/identity.js';
import { ObjectId } from 'mongodb';
import { mongoDatabase, prismaDatabase, persistenceOperation } from '../runtime.js';
import { getStorageRepositories } from './runtime.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { PersistenceError } from '../errors.js';
import {
  MongoProjectStage,
  MongoAndExpr,
  MongoExprFilter,
  MongoAggFieldRef as Ref,
  MongoAggLiteral as Lit,
  MongoAggOperator as Op,
} from '@prisma/orm-mongo/query-ast';
import { extractRecordDates } from './recordDateFilters.js';
import { recordFields } from '../prisma/storage-contract.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { previewMilliseconds, recordPreviewRuntime } from './recordPreview.js';
import { NAMED_QUERY_PREVIEW_LIMITS, NamedQueryAssistanceError } from '../../utilities/NamedQueryPreview.js';

const counterFields = {
  name: { type: 'string' },
  branding: { type: 'id' },
  value: { type: 'number' },
};

function projectPostgresqlRecord(record: DefinitionValues, select: readonly string[]): DefinitionValues {
  const project = (value: unknown, paths: string[][]): unknown => {
    if (paths.some(path => path.length === 0)) return value;
    if (Array.isArray(value))
      return value.filter(item => item && typeof item === 'object').map(item => project(item, paths));
    if (!value || typeof value !== 'object') return undefined;
    const groups = Object.groupBy(paths, path => path[0]);
    return Object.fromEntries(
      Object.entries(groups).flatMap(([field, group]) => {
        if (!Object.hasOwn(value, field)) return [];
        const nested = project(
          Reflect.get(value, field),
          group!.map(path => path.slice(1))
        );
        return nested === undefined ? [] : [[field, nested]];
      })
    );
  };
  return {
    ...(project(
      record,
      select.map(field => field.split('.'))
    ) as DefinitionValues),
    _id: record._id,
  };
}

/** Counter retains the Waterline model dialect; Record retains its native Mongo dialect. */
function counterCriteria(criteria: DefinitionValues): DefinitionValues {
  return Object.fromEntries(
    Object.entries(criteria)
      .map(([field, supplied]) => {
        if (field === '$and' || field === '$or') return [field, (supplied as DefinitionValues[]).map(counterCriteria)];
        const type = namedQueryFieldType(field, counterFields);
        let value = supplied;
        if (type === 'id') {
          const convert = (item: unknown): unknown =>
            item === null || item instanceof ObjectId ? item : persistenceObjectId(item, true);
          value =
            value && typeof value === 'object' && !(value instanceof ObjectId) && !Array.isArray(value)
              ? Object.fromEntries(
                  Object.entries(value).map(([operator, operand]) => [
                    operator,
                    Array.isArray(operand) ? operand.map(convert) : convert(operand),
                  ])
                )
              : convert(value);
        }
        value = namedQueryScalar(value, type);
        // Only Counter's generated text modifiers lose the case-insensitive flag.
        // Public Counter requests reject native regex/options before reaching here.
        if (value && typeof value === 'object' && Object.hasOwn(value, '$regex'))
          value = Object.fromEntries(Object.entries(value).filter(([operator]) => operator !== '$options'));
        return [field === 'id' ? '_id' : field, value];
      })
      .filter(([, value]) => !(value && typeof value === 'object' && Object.keys(value).length === 0))
  );
}

/** Model predicates/counts and typed projection preserve the stored-query dialect.
 * The typed inclusion stage retains nested-array projection and physical absence,
 * which the model's root-only select/decoded optional fields cannot express.
 */
export async function executeStorageQuery(
  app: PersistenceOwner,
  request: NamedQueryRequest,
  count: boolean
): Promise<NamedQueryPage> {
  if (!['record', 'counter'].includes(request.target))
    throw new PersistenceError('named-query-compatibility', 'Unsupported storage named-query target.');
  const { previewBudget, rows = 0 } = request;
  if (previewBudget) {
    if (
      request.target !== 'record' ||
      !Number.isSafeInteger(rows) ||
      rows < 1 ||
      rows > NAMED_QUERY_PREVIEW_LIMITS.rows
    )
      throw new NamedQueryAssistanceError('PREVIEW_DEADLINE_UNSUPPORTED', 400);
    previewMilliseconds(previewBudget);
  }
  getStorageRepositories(app);
  const where = namedQueryCriteria(request.expression, request.target === 'record' ? 'record' : true);
  const sort: Record<string, 1 | -1> = Object.assign(
    {},
    ...(request.sort ?? []).map(entry =>
      Object.fromEntries(Object.entries(entry).map(([field, order]) => [field, order === 'DESC' ? -1 : 1]))
    )
  );
  if (request.target === 'record') {
    const refuse = () => {
      throw new PersistenceError(
        'named-query-compatibility',
        'Record named queries use redboxOid for identity filters, projections and ordering. Mongo id/_id access needs an explicit storage-owned query target with ID normalization; migrate the stored definition before execution.'
      );
    };
    const check = (value: Record<string, unknown>) => {
      for (const [key, item] of Object.entries(value)) {
        if (key.split('.')[0] === 'savedRevisionHookIntent')
          throw new PersistenceError(
            'named-query-compatibility',
            'Internal hook state is unavailable to record queries.'
          );
        if (['id', '_id'].includes(key.split('.')[0])) refuse();
        if ((key === '$and' || key === '$or') && Array.isArray(item)) item.forEach(check);
      }
    };
    check(where);
    if ([...(request.select ?? []), ...Object.keys(sort)].some(field => ['id', '_id'].includes(field.split('.')[0])))
      refuse();
    if (Object.keys(sort).some(field => field.split('.')[0] === 'savedRevisionHookIntent'))
      throw new PersistenceError('named-query-compatibility', 'Internal hook state is unavailable to record queries.');
    const fields = Object.keys(recordFields).filter(field => field !== 'savedRevisionHookIntent');
    for (const path of request.select ?? [])
      if (!fields.includes(path.split('.')[0]))
        throw new PersistenceError(
          'named-query-compatibility',
          'Declare record extension fields before querying them.'
        );
    const dates = extractRecordDates(where, request.datePaths ?? []);
    if (postgresqlRepositoryUrl(app, 'record')) {
      const sql = await (await import('./postgresqlRecords.js')).postgresqlRecords(app);
      return persistenceOperation(app, async () => {
        const total = count ? await sql!.active.count(where, dates, previewBudget) : 0;
        const rows =
          count && !total
            ? []
            : await sql!.active.list<DefinitionValues>(where, {
                sort,
                skip: request.start,
                limit: request.rows,
                snapshot: true,
                dates,
                previewBudget,
              });
        return { total, records: rows.map(row => projectPostgresqlRecord(row, request.select ?? fields)) };
      });
    }
    const client = await prismaDatabase(app, 'redboxStorage');
    return persistenceOperation(app, async () => {
      const runtime = previewBudget
        ? await recordPreviewRuntime(client, await mongoDatabase(app, 'redboxStorage'), previewBudget)
        : await client.runtime();
      const filters = [prismaModelFilter(where, ['_id'])];
      for (const { field, operator, instant } of dates) {
        const stored = Op.of('$convert', {
          input: Ref.of(field),
          to: Lit.of('date'),
          onNull: Lit.of(null),
          onError: Lit.of(null),
        });
        // Failed conversions never match, including upper bounds and inequality.
        filters.push(
          MongoExprFilter.of(
            instant === null
              ? Lit.of(false)
              : Op.of('$and', [
                  Op.of('$ne', [stored, Lit.of(null)]),
                  Op.of(operator, [stored, Op.of('$toDate', Lit.of(instant))]),
                ])
          )
        );
      }
      const filtered = client.query.from('record').match(filters.length === 1 ? filters[0] : MongoAndExpr.of(filters));
      const total = count ? Number((await runtime.query(filtered.count('total').build()).toArray())[0]?.total ?? 0) : 0;
      const sorted = Object.keys(sort).length ? filtered.sort(sort) : filtered;
      const skipped = request.start ? sorted.skip(request.start) : sorted;
      const bounded = request.rows ? skipped.limit(request.rows) : skipped;
      const plan = bounded
        .pipe(new MongoProjectStage(Object.fromEntries((request.select ?? fields).map(field => [field, 1]))))
        .project(f => ({
          _id: f._id,
          record: {
            node: Op.of('$unsetField', { field: Lit.of('_id'), input: Ref.of('$ROOT') }),
            _field: { codecId: 'mongo/json@1', nullable: false },
          },
        }))
        .build();
      const records =
        count && !total
          ? []
          : (await runtime.query(plan).toArray()).map(row => {
              const document: unknown = row.record;
              if (!document || typeof document !== 'object' || Array.isArray(document))
                throw new PersistenceError('storage-codec', 'Record query returned an invalid document.');
              return { ...document, _id: row._id };
            });
      return { total, records };
    });
  }
  for (const entry of request.sort ?? [])
    for (const field of Object.keys(entry)) namedQueryFieldType(field, counterFields);
  for (const field of request.select ?? []) namedQueryFieldType(field, counterFields);
  const counterWhere = counterCriteria(where);
  const counterSort = Object.fromEntries(
    Object.entries(sort).map(([field, order]) => [field === 'id' ? '_id' : field, order])
  );
  const counterUrl = postgresqlRepositoryUrl(app, 'counter');
  if (counterUrl) {
    return persistenceOperation(app, async () => {
      const { postgresqlCounterDocuments } = await import('./PostgresqlCounterRepository.js');
      const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
      const counter = postgresqlCounterDocuments(await postgresqlPrismaDatabase(app, counterUrl));
      const total = count ? await counter.count('counter', counterWhere) : 0;
      const rows = await counter.listPage('counter', counterWhere, {
        sort: counterSort,
        ...(count && request.start ? { start: request.start } : {}),
        ...(count && request.rows ? { rows: request.rows } : {}),
      });
      const records = rows.map(({ _id, ...row }) => ({ ...row, id: _id }));
      return { total, records: projectNamedQueryRecords(records, request.select) };
    });
  }
  const client = await prismaDatabase(app, 'mongodb');
  return persistenceOperation(app, async () => {
    let query = client.orm.counter.where(prismaModelFilter(counterWhere));
    if (Object.keys(counterSort).length) query = query.orderBy(counterSort);
    const plan = client.query
      .from('counter')
      .match(prismaModelFilter(counterWhere, ['_id', 'branding']))
      .count('total')
      .build();
    const total = count ? ((await (await client.runtime()).query(plan).toArray())[0]?.total ?? 0) : 0;
    if (count && request.start) query = query.offset(request.start);
    if (count && request.rows) query = query.limit(request.rows);
    const records = (await query.all().toArray()).map(({ _id, ...row }) => ({ ...row, id: _id }));
    return { total, records: projectNamedQueryRecords(records, request.select) };
  });
}
