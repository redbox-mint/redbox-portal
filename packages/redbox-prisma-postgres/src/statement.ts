import type { PostgresqlPrismaClient } from './index.js';

type Client = Pick<PostgresqlPrismaClient, 'raw' | 'query' | 'execute'>;
type Parameter = string | number | boolean | bigint | Uint8Array;

/** Adapt the repository predicate compiler's numbered parameters to Prisma's bound SQL template. */
function statement(client: Client, text: string, parameters: readonly unknown[]) {
  const pieces = text.split(/\$(\d+)\b/g);
  const sql = [''];
  const values: Parameter[] = [];
  const append = (part: string) => {
    sql[sql.length - 1] += part;
  };
  const bind = (value: unknown) => {
    if (value === null || value === undefined) append('NULL');
    else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint' ||
      value instanceof Uint8Array
    ) {
      values.push(value);
      sql.push('');
    } else if (value instanceof Date) {
      values.push(value.toISOString());
      sql.push('::timestamptz');
    } else throw new TypeError('Unsupported PostgreSQL statement parameter.');
  };
  append(pieces[0]);
  for (let index = 1; index < pieces.length; index += 2) {
    const position = Number(pieces[index]) - 1;
    if (position < 0 || position >= parameters.length) throw new TypeError('Missing PostgreSQL statement parameter.');
    const value = parameters[position];
    if (Array.isArray(value)) {
      append('ARRAY[');
      value.forEach((item, index) => {
        if (index) append(', ');
        bind(item);
      });
      append(']');
    } else bind(value);
    append(pieces[index + 1]);
  }
  return client.raw.sql(Object.assign(sql, { raw: [...sql] }), ...values);
}

export async function postgresqlRows<Row extends Record<string, unknown>>(
  client: Client,
  text: string,
  parameters: readonly unknown[] = [],
  returning = false
): Promise<Row[]> {
  const query = returning
    ? 'WITH result AS (' + text + ') SELECT to_jsonb(result) AS row FROM result'
    : 'SELECT to_jsonb(result) AS row FROM (' + text + ') AS result';
  const plan = statement(client, query, parameters).returnsRow({ row: 'pg/jsonb@1' }).build();
  return (await client.query(plan)).map(({ row }) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Invalid PostgreSQL statement row.');
    return row as Row;
  });
}

export async function postgresqlAffectedRows(
  client: Client,
  text: string,
  parameters: readonly unknown[] = []
): Promise<number> {
  const result = await client.execute(statement(client, text, parameters).affectedCount().build());
  return Number(result.affectedRows);
}
