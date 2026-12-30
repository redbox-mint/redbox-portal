import { ObjectId } from 'mongodb';
import {
  postgresqlAffectedRows,
  postgresqlRows,
  type PostgresqlPrismaClient,
} from '@researchdatabox/redbox-prisma-postgres';
import { PersistenceError } from '../errors.js';
import { isPostgresqlUniqueViolation } from './postgresqlErrors.js';
import { PostgresqlPredicates, postgresqlDocumentPath } from './postgresqlPredicates.js';

type DefinitionValues = Record<string, unknown>;
const types = { id: 'text', string: 'text', json: 'json', boolean: 'boolean', number: 'number', date: 'date' } as const;
const sqlTypes = {
  text: 'text',
  json: 'jsonb',
  boolean: 'boolean',
  number: 'double precision',
  date: 'timestamptz',
} as const;
const baseFields = { _id: { type: 'id' }, createdAt: { type: 'string' }, updatedAt: { type: 'string' } } as const;

function identity(value: unknown) {
  return value instanceof ObjectId ? value.toHexString() : value;
}

export function postgresqlDocumentRow(values: DefinitionValues) {
  const { _id = new ObjectId(), ...data } = values;
  return {
    ...Object.fromEntries(Object.entries(data).map(([key, value]) => [key, identity(value)])),
    id: String(identity(_id)),
  };
}

function documentError(error: unknown, constraints: readonly string[], message: string): never {
  if (constraints.some(key => isPostgresqlUniqueViolation(error, key))) throw new PersistenceError('E_UNIQUE', message);
  throw error;
}

export interface PostgresqlDocumentPage {
  sort?: Record<string, 1 | -1>;
  start?: number;
  rows?: number;
  select?: readonly string[];
}

type Fields = Readonly<Record<string, { type: keyof typeof types }>>;
type Insert = (row: DefinitionValues & { id: string }) => Promise<DefinitionValues & { id: string }>;

export function postgresqlDocuments<Name extends string>(
  prisma: PostgresqlPrismaClient,
  shape: Record<Name, Fields>,
  insert: Record<Name, Insert>,
  uniqueKeys: Partial<Record<Name, string | readonly string[]>>,
  duplicateMessage: string,
  mergeJsonFields: readonly string[] = []
) {
  const table = (collection: Name) => {
    if (!Object.hasOwn(shape, collection)) throw new PersistenceError('persistence-query', 'Unknown PostgreSQL model.');
    return 'redbox."' + collection + '"';
  };
  const field = (collection: Name, name: string) => {
    const fields: Fields = { ...baseFields, ...shape[collection] };
    if (!Object.hasOwn(fields, name))
      throw new PersistenceError('persistence-query', 'Declare the PostgreSQL model field before using it.');
    return { type: types[fields[name].type], expression: 'r."' + name + '"' };
  };
  const restoreDates = (collection: Name, row: DefinitionValues) => {
    for (const [name, config] of Object.entries(shape[collection])) {
      const value = row[name];
      if (config.type === 'date' && typeof value === 'string') row[name] = new Date(value);
    }
    return row;
  };
  const failed = (collection: Name, error: unknown): never => {
    const key = uniqueKeys[collection];
    const constraints = typeof key === 'string' ? [collection + '_' + key + '_key'] : (key ?? []);
    return documentError(error, [collection + '_pkey'].concat(constraints), duplicateMessage);
  };
  const listPage = async (collection: Name, criteria: DefinitionValues, page: PostgresqlDocumentPage = {}) => {
    const query = new PostgresqlPredicates();
    const where = query.where(criteria, name => field(collection, name));
    const order = Object.entries(page.sort ?? {}).map(([path, direction]) => {
      const [key, ...nested] = postgresqlDocumentPath(path);
      const { type, expression } = field(collection, key);
      const value = nested.length ? expression + ' #> ' + query.bind(nested) + '::text[]' : expression;
      return (
        value + (type === 'text' ? ' COLLATE "C"' : '') + (direction === -1 ? ' DESC NULLS LAST' : ' ASC NULLS FIRST')
      );
    });
    const projection = page.select?.length
      ? page.select.map(name => field(collection, name).expression).join(', ')
      : 'r.*';
    return (
      await postgresqlRows<DefinitionValues>(
        prisma,
        'SELECT ' +
          projection +
          ' FROM ' +
          table(collection) +
          ' r WHERE ' +
          where +
          (order.length ? ' ORDER BY ' + order.join(', ') : '') +
          (page.rows === undefined ? '' : ' LIMIT ' + query.bind(page.rows) + '::bigint') +
          (page.start ? ' OFFSET ' + query.bind(page.start) + '::bigint' : ''),
        query.values
      )
    ).map(row => restoreDates(collection, row));
  };
  const documents = {
    list: listPage,
    async find(collection: Name, criteria: DefinitionValues) {
      return (await listPage(collection, criteria, { rows: 1 }))[0] ?? null;
    },
    async create(collection: Name, values: DefinitionValues) {
      try {
        const result = await insert[collection](postgresqlDocumentRow(values));
        const { id, ...stored } = result;
        return { ...stored, _id: id };
      } catch (error) {
        return failed(collection, error);
      }
    },
    async update(collection: Name, criteria: DefinitionValues, values: DefinitionValues, increment?: string) {
      return (await update(collection, criteria, values, false, increment))[0] ?? null;
    },
    async updateAll(collection: Name, criteria: DefinitionValues, values: DefinitionValues) {
      return update(collection, criteria, values, true);
    },
    async delete(collection: Name, criteria: DefinitionValues, many: boolean) {
      const query = new PostgresqlPredicates();
      const where = query.where(criteria, name => field(collection, name));
      const selector = many ? where : one(collection, where);
      const sql = 'DELETE FROM ' + table(collection) + ' r WHERE ' + selector;
      if (many) {
        await postgresqlAffectedRows(prisma, sql, query.values);
        return null;
      }
      const result = (await postgresqlRows<DefinitionValues>(prisma, sql + ' RETURNING r.*', query.values, true))[0];
      return result ? restoreDates(collection, result) : null;
    },
  };

  const one = (collection: Name, where: string) =>
    'r._id = (SELECT r._id FROM ' + table(collection) + ' r WHERE ' + where + ' LIMIT 1 FOR UPDATE)';

  async function update(
    collection: Name,
    criteria: DefinitionValues,
    values: DefinitionValues,
    many: boolean,
    increment?: string
  ) {
    const query = new PostgresqlPredicates();
    const where = query.where(criteria, name => field(collection, name));
    const sets = Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => {
        const column = field(collection, key);
        const expression =
          column.type === 'json' ? query.json(value) : query.bind(identity(value)) + '::' + sqlTypes[column.type];
        const existing = mergeJsonFields.includes(key) ? 'COALESCE(' + column.expression + ", '{}'::jsonb) || " : '';
        return column.expression.slice(2) + ' = ' + existing + expression;
      });
    if (increment) {
      const column = field(collection, increment);
      if (column.type !== 'number' || Object.hasOwn(values, increment))
        throw new PersistenceError('persistence-query', 'Invalid PostgreSQL counter update.');
      sets.push(column.expression.slice(2) + ' = ' + column.expression + ' + 1');
    }
    if (!sets.length) return listPage(collection, criteria, many ? {} : { rows: 1 });
    try {
      return (
        await postgresqlRows<DefinitionValues>(
          prisma,
          'UPDATE ' +
            table(collection) +
            ' r SET ' +
            sets.join(', ') +
            ' WHERE ' +
            (many ? where : one(collection, where)) +
            ' RETURNING r.*',
          query.values,
          true
        )
      ).map(row => restoreDates(collection, row));
    } catch (error) {
      return failed(collection, error);
    }
  }
  return {
    documents,
    listPage,
    count: async (collection: Name, criteria: DefinitionValues) => {
      const query = new PostgresqlPredicates();
      const where = query.where(criteria, name => field(collection, name));
      const rows = await postgresqlRows<{ total: number }>(
        prisma,
        'SELECT count(*) AS total FROM ' + table(collection) + ' r WHERE ' + where,
        query.values
      );
      return Number(rows[0].total);
    },
  };
}
