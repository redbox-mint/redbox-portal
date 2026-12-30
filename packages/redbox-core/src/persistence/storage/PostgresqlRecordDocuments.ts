import { dateOperators, type RecordDateFilter } from './recordDateFilters.js';
import { previewFailure, previewMilliseconds, type PreviewBudget } from './recordPreview.js';
import { ObjectId } from 'mongodb';
import {
  postgresqlAffectedRows,
  postgresqlRows,
  type PostgresqlPrismaClient,
} from '@researchdatabox/redbox-prisma-postgres';
import { assertJsonValue } from '../cache/validation.js';
import { PersistenceError } from '../errors.js';
import { isPostgresqlUniqueViolation } from '../prisma/postgresqlErrors.js';
import { prismaRecordValues } from '../prisma/recordOperations.js';
import { PostgresqlPredicates, postgresqlDocumentPath } from '../prisma/postgresqlPredicates.js';
import {
  decodePostgresqlRecordSections,
  encodePostgresqlRecordSections,
  isPostgresqlRecordSection,
  normalizePostgresqlRecordAuthorization,
  postgresqlLegacyAuthorizationField,
  postgresqlLegacyGrant,
  postgresqlRecordSectionAssignment,
  postgresqlRecordSectionExpression,
} from './postgresqlRecordSections.js';

type Document = Record<string, unknown>;
type ColumnType = 'text' | 'number' | 'json';
const recordTables = {
  record: {
    text: ['harvestId', 'incarnationId', 'lifecycleOperationId', 'dateCreated', 'lastSaveDate', 'updatedAt'],
    number: ['revision', 'recordVersion'],
    json: [
      'metaMetadata',
      'metadata',
      'workflow',
      'authorization',
      'previousWorkflow',
      'notification',
      'figshareSyncIntent',
      'savedRevisionHookIntent',
      'harvestSource',
    ],
  },
  deletedrecord: {
    text: ['incarnationId', 'brandId', 'lifecycleState', 'dateDeleted', 'updatedAt'],
    number: ['revision'],
    json: ['lifecycleOperation', 'deletedRecordMetadata', 'deletedBy'],
  },
  recordidentity: { text: ['incarnationId'], number: [], json: [] },
} satisfies Record<string, Record<ColumnType, string[]>>;
export type PostgresqlRecordTable = keyof typeof recordTables;

const common = { _id: 'text', redboxOid: 'text', createdAt: 'text' } as const;
const sqlType = { text: 'text', number: 'double precision', json: 'jsonb' };

function invalid(detail: string): never {
  throw new PersistenceError('storage-contract', detail);
}

function quoted(name: string) {
  return '"' + name.replaceAll('"', '""') + '"';
}

function document(row: Document, preservePresence: boolean, active: boolean): Document {
  const { _present, ...fields } = active ? decodePostgresqlRecordSections(row) : row;
  if (!preservePresence) return fields;
  // Rows imported directly through Prisma may predate presence tracking.
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        value !== null || Boolean(_present && typeof _present === 'object' && Object.hasOwn(_present, key))
    )
  );
}

function count(value: number | undefined) {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    invalid('Record pagination requires nonnegative integer bounds.');
  return value;
}

export interface PostgresqlRecordListOptions {
  dates?: readonly RecordDateFilter[];
  sort?: Record<string, unknown>;
  skip?: number;
  limit?: number;
  snapshot?: boolean;
  previewBudget?: PreviewBudget;
}

/** Prisma handles typed inserts. Bound SQL supplies atomic returning mutations and document predicates. */
export function postgresqlRecordDocuments(client: PostgresqlPrismaClient, name: PostgresqlRecordTable) {
  const table = 'redbox.' + quoted(name);
  const active = name === 'record';
  const columns = new Map<string, ColumnType>(Object.entries(common));
  for (const [type, fields] of Object.entries(recordTables[name]))
    for (const field of fields) columns.set(field, type as ColumnType);
  const column = (field: string) => {
    const legacy = active && postgresqlLegacyAuthorizationField(field);
    if (legacy)
      return {
        type: 'json' as const,
        expression: '(' + postgresqlRecordSectionExpression('authorization') + ") -> '" + legacy + "'",
      };
    const type = columns.get(field);
    if (!type) invalid('Declare the PostgreSQL record field before using it.');
    const expression =
      active && isPostgresqlRecordSection(field) ? postgresqlRecordSectionExpression(field) : 'r.' + quoted(field);
    return { type, expression, trackPresence: true };
  };
  const typedValue = (field: string, value: unknown): unknown => {
    const { type } = column(field);
    if (value === null) return null;
    if (type === 'json') assertJsonValue(value);
    else if (type === 'text' ? typeof value !== 'string' : typeof value !== 'number' || !Number.isFinite(value))
      invalid('Invalid value for a PostgreSQL record field.');
    return value;
  };
  const readWhere = (query: PostgresqlPredicates, criteria: Document, dates: readonly RecordDateFilter[] = []) => {
    const terms = [query.where(criteria, column)];
    for (const { field, operator, instant } of dates) {
      if (!Object.hasOwn(dateOperators, operator)) invalid('Unknown date comparison.');
      const [root, ...path] = postgresqlDocumentPath(field);
      const { expression, type } = column(root);
      if (path.length && type !== 'json') invalid('Expected a JSON record field.');
      if (instant === null) {
        terms.push('FALSE');
        continue;
      }
      const raw = path.length ? expression + ' #>> ' + query.bind(path) + '::text[]' : expression;
      terms.push(
        'redbox.record_date_instant((' +
          raw +
          ')::text) ' +
          dateOperators[operator] +
          ' ' +
          query.bind(instant) +
          '::timestamptz'
      );
    }
    return terms.join(' AND ');
  };
  const readRows = async <Row extends Document>(text: string, values: readonly unknown[], budget?: PreviewBudget) => {
    if (!budget) return postgresqlRows<Row>(client, text, values);
    // A transaction pins one connection and resets the setting on commit or rollback.
    // Calculate a fresh deadline after pool acquisition for each count and page.
    return client
      .transaction(async tx => {
        await postgresqlAffectedRows(tx, 'SET TRANSACTION READ ONLY');
        await postgresqlRows(tx, "SELECT set_config('statement_timeout', $1, true)", [
          String(previewMilliseconds(budget)),
        ]);
        previewMilliseconds(budget);
        return postgresqlRows<Row>(tx, text, values);
      })
      .catch(previewFailure);
  };
  const list = async <T = Document>(criteria: Document, options: PostgresqlRecordListOptions = {}): Promise<T[]> => {
    const query = new PostgresqlPredicates();
    const where = readWhere(query, criteria, options.dates);
    const sort = Object.entries(options.sort ?? {})
      .map(([field, direction]) => {
        const [root, ...path] = postgresqlDocumentPath(field);
        // An undeclared legacy sort key has no values on a PostgreSQL row.
        if (!columns.has(root) && !(active && postgresqlLegacyAuthorizationField(root))) return;
        const { expression, type } = column(root);
        if (path.length && type !== 'json') return;
        const value = path.length ? expression + ' #> ' + query.bind(path) + '::text[]' : expression;
        return (
          value +
          (type === 'text' ? ' COLLATE "C"' : '') +
          (direction === -1 || direction === 'desc' || direction === 'descending'
            ? ' DESC NULLS LAST'
            : ' ASC NULLS FIRST')
        );
      })
      .filter(Boolean);
    const skip = count(options.skip),
      limit = count(options.limit);
    const rows = await readRows<Document>(
      'SELECT r.* FROM ' +
        table +
        ' AS r WHERE ' +
        where +
        (sort.length ? ' ORDER BY ' + sort.join(', ') : '') +
        (limit ? ' LIMIT ' + query.bind(limit) + '::bigint' : '') +
        (skip ? ' OFFSET ' + query.bind(skip) + '::bigint' : ''),
      query.values,
      options.previewBudget
    );
    return rows.map(row => document(row, options.snapshot ?? false, active) as T);
  };
  const update = async (criteria: Document, changes: Document, many: boolean) => {
    const query = new PostgresqlPredicates();
    const where = query.where(criteria, column);
    let present = "COALESCE(r._present, '{}'::jsonb)";
    const columnsToSet = new Map<string, string>();
    const paths = new Set<string>();
    const legacyGrants = new Map<string, string[]>();
    let hasLegacyChanges = false;
    for (const [operator, values] of Object.entries(changes)) {
      if (
        !['$set', '$inc', '$unset'].includes(operator) ||
        !values ||
        typeof values !== 'object' ||
        Array.isArray(values)
      )
        invalid('Unsupported PostgreSQL record update.');
      const patch = prismaRecordValues(values as Document);
      const bundled = active && operator === '$set' && Object.hasOwn(patch, 'authorization');
      for (const [field, value] of Object.entries(bundled ? normalizePostgresqlRecordAuthorization(patch) : patch)) {
        const [root, ...path] = postgresqlDocumentPath(field);
        const legacy = active && postgresqlLegacyAuthorizationField(root);
        if (legacy) {
          if (path.length || operator === '$inc') invalid('Unsupported legacy authorization update.');
          hasLegacyChanges = true;
          const grants = operator === '$set' ? postgresqlLegacyGrant(value) : undefined;
          if (grants) legacyGrants.set(legacy, grants);
          continue;
        }
        if (root === '_id') invalid('The PostgreSQL record primary key cannot change.');
        if (
          Array.from(paths).some(
            other => field === other || field.startsWith(other + '.') || other.startsWith(field + '.')
          )
        )
          invalid('A PostgreSQL record update contains overlapping paths.');
        paths.add(field);
        const { type, expression } = column(root);
        const current = columnsToSet.get(root) ?? expression;
        const key = query.bind(root) + '::text';
        const set = (value: string) => {
          columnsToSet.set(root, value);
          present += ' || jsonb_build_object(' + key + ', true)';
        };
        if (path.length) {
          if (type !== 'json' || operator === '$inc') invalid('Unsupported nested PostgreSQL record update.');
          const pathParameter = query.bind(path) + '::text[]';
          if (operator === '$set') {
            if (path.length !== 1) invalid('Only one nested level can be updated in a PostgreSQL record.');
            set(
              'jsonb_set(COALESCE(NULLIF(' +
                current +
                ", 'null'::jsonb), '{}'::jsonb), " +
                pathParameter +
                ', ' +
                query.json(value) +
                ')'
            );
          } else {
            columnsToSet.set(root, current + ' #- ' + pathParameter);
            // Reference the key parameter exactly once for this operation.
            present +=
              ' || CASE WHEN ' + current + " IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(" + key + ', true) END';
          }
        } else if (operator === '$inc') {
          if (type !== 'number' || typeof value !== 'number' || !Number.isFinite(value))
            invalid('Only finite numeric record fields can be incremented.');
          set('COALESCE(' + current + ', 0) + ' + query.bind(value) + '::double precision');
        } else if (operator === '$set') {
          const bound = typedValue(root, value);
          set(type === 'json' ? query.json(bound) : query.bind(bound) + '::' + sqlType[type]);
        } else {
          columnsToSet.set(root, 'NULL');
          present = '(' + present + ') - ' + key;
        }
      }
    }
    if (legacyGrants.size) {
      let authorization = columnsToSet.get('authorization') ?? postgresqlRecordSectionExpression('authorization');
      for (const [field, grants] of legacyGrants) {
        authorization = `(SELECT CASE
          WHEN (auth.value IS NULL OR jsonb_typeof(auth.value) IN ('object', 'null'))
            AND NULLIF(auth.value -> '${field}', 'null'::jsonb) IS NULL
          THEN jsonb_set(COALESCE(NULLIF(auth.value, 'null'::jsonb), '{}'::jsonb), '{${field}}', ${query.json(grants)})
          ELSE auth.value END FROM (SELECT (${authorization})::jsonb AS value) AS auth)`;
      }
      columnsToSet.set('authorization', authorization);
    }
    if (!columnsToSet.size && !hasLegacyChanges) invalid('A PostgreSQL record update requires changed fields.');
    const assignments = Array.from(columnsToSet, ([field, value]) =>
      active && isPostgresqlRecordSection(field)
        ? postgresqlRecordSectionAssignment(field, value)
        : quoted(field) + ' = ' + value
    );
    assignments.push('_present = ' + present);
    // PostgreSQL rechecks the locked selector after a competing transaction commits.
    // The subquery also gives the legacy one-row operations a single returning row.
    const selector = many
      ? where
      : 'r._id = (SELECT r._id FROM ' + table + ' AS r WHERE ' + where + ' LIMIT 1 FOR UPDATE)';
    const sql = 'UPDATE ' + table + ' AS r SET ' + assignments.join(', ') + ' WHERE ' + selector;
    if (many) return { rows: [], rowCount: await postgresqlAffectedRows(client, sql, query.values) };
    const rows = await postgresqlRows<Document>(client, sql + ' RETURNING r.*', query.values, true);
    return { rows, rowCount: rows.length };
  };
  const remove = async (criteria: Document) => {
    const query = new PostgresqlPredicates();
    const where = query.where(criteria, column);
    const rows = await postgresqlRows<Document>(
      client,
      'DELETE FROM ' +
        table +
        ' AS r WHERE r._id = (SELECT r._id FROM ' +
        table +
        ' AS r WHERE ' +
        where +
        ' LIMIT 1 FOR UPDATE) RETURNING r.*',
      query.values,
      true
    );
    return rows[0] ? document(rows[0], active, active) : null;
  };
  return {
    list,
    async findOne(criteria: Document, snapshot = false) {
      return (await list(criteria, { limit: 1, snapshot }))[0] ?? null;
    },
    async insertOne(fields: Document) {
      const normalized = prismaRecordValues(fields);
      const values = active ? normalizePostgresqlRecordAuthorization(normalized) : normalized;
      const { _id = new ObjectId().toHexString(), redboxOid, ...data } = values;
      const id = _id instanceof ObjectId ? _id.toHexString() : _id;
      if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id) || typeof redboxOid !== 'string' || !redboxOid)
        invalid('A PostgreSQL record requires a valid ID and OID.');
      for (const [field, value] of Object.entries(data)) typedValue(field, value);
      const present = Object.fromEntries(Object.keys(data).map(field => [field, true]));
      const row = { ...data, id, redboxOid, present };
      try {
        switch (name) {
          case 'record':
            return await client.orm.redbox.Record.create({
              ...encodePostgresqlRecordSections(data),
              id,
              redboxOid,
              present,
            });
          case 'deletedrecord':
            return await client.orm.redbox.DeletedRecord.create(row);
          case 'recordidentity':
            return await client.orm.redbox.RecordIdentity.create(row);
        }
      } catch (error) {
        if ([name + '_pkey', name + '_redboxOid_key'].some(key => isPostgresqlUniqueViolation(error, key)))
          throw new PersistenceError('duplicate-record', 'The record identity already exists.');
        throw error;
      }
    },
    async findOneAndUpdate(criteria: Document, changes: Document) {
      const result = await update(criteria, changes, false);
      return result.rows[0] ? document(result.rows[0], false, active) : null;
    },
    findOneAndDelete: remove,
    async updateOne(criteria: Document, changes: Document) {
      const result = await update(criteria, changes, false);
      return { matchedCount: result.rowCount ?? 0 };
    },
    async updateMany(criteria: Document, changes: Document) {
      const result = await update(criteria, changes, true);
      return { modifiedCount: result.rowCount ?? 0 };
    },
    deleteOne: remove,
    async count(criteria: Document, dates?: readonly RecordDateFilter[], previewBudget?: PreviewBudget) {
      const query = new PostgresqlPredicates();
      const where = readWhere(query, criteria, dates);
      const rows = await readRows<{ total: number }>(
        'SELECT count(*) AS total FROM ' + table + ' AS r WHERE ' + where,
        query.values,
        previewBudget
      );
      return Number(rows[0].total);
    },
  };
}
