import { ObjectId } from 'mongodb';
import { assertJsonValue } from '../cache/validation.js';
import { PersistenceError } from '../errors.js';

type Predicate = Record<string, unknown>;

function invalid(): never {
  throw new PersistenceError('persistence-query', 'Unsupported PostgreSQL document predicate.');
}

function plain(value: unknown): value is Predicate {
  return Boolean(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
}

export function postgresqlDocumentPath(field: string): string[] {
  const parts = field.split('.');
  if (parts.some(part => !part || part.startsWith('$') || ['__proto__', 'constructor', 'prototype'].includes(part)))
    invalid();
  return parts;
}

/** Bind every supplied path and value. Only the closed operator set contributes SQL syntax. */
export class PostgresqlPredicates {
  readonly values: unknown[] = [];

  bind(value: unknown): string {
    return '$' + this.values.push(value);
  }

  json(value: unknown): string {
    const item = value instanceof ObjectId ? value.toHexString() : value === undefined ? null : value;
    assertJsonValue(item);
    return this.bind(JSON.stringify(item)) + '::jsonb';
  }

  where(
    criteria: Predicate,
    column: (root: string) => {
      expression: string;
      type: 'json' | 'text' | 'number' | 'boolean' | 'date';
      trackPresence?: boolean;
    }
  ): string {
    const terms = Object.entries(criteria).map(([field, value]) => {
      if (field === '$and' || field === '$or') {
        if (!Array.isArray(value) || !value.length || !value.every(plain)) invalid();
        return '(' + value.map(child => this.where(child, column)).join(field === '$and' ? ' AND ' : ' OR ') + ')';
      }
      const [root, ...path] = postgresqlDocumentPath(field);
      const { expression, type, trackPresence } = column(root);
      const json = type === 'json';
      if (path.length && !json) invalid();
      const query = path.reduce(
        (current, part) => current + (/^(?:0|[1-9]\d*)$/.test(part) ? '[' + part + ']' : '.' + JSON.stringify(part)),
        'lax $'
      );
      let boundPath: string | undefined;
      const match = (condition: string, includeElements = true) => {
        const source = path.length
          ? 'jsonb_path_query(' + expression + ', ' + (boundPath ??= this.bind(query)) + '::jsonpath)'
          : '(SELECT ' + (json ? expression : 'to_jsonb(' + expression + ')') + ')';
        const single = 'SELECT value FROM ' + source + ' AS exact(value) WHERE value IS NOT NULL';
        const candidates = includeElements
          ? single +
            ' UNION ALL SELECT item FROM ' +
            source +
            " AS exact(value), LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(value) = 'array' THEN value ELSE '[]'::jsonb END) AS items(item)"
          : single;
        return 'EXISTS (SELECT 1 FROM (' + candidates + ') AS candidates(value) WHERE ' + condition + ')';
      };
      const missing = () => 'NOT (' + match('TRUE', false) + ')';
      const equal = (item: unknown) => {
        if (type === 'date' && item instanceof Date)
          return 'COALESCE(' + expression + ' = ' + this.bind(item) + ', FALSE)';
        if (type === 'text' && !path.length && typeof item === 'string')
          return 'COALESCE(' + expression + ' = ' + this.bind(item) + ' COLLATE "C", FALSE)';
        if (type === 'text' && !path.length && item instanceof ObjectId)
          return 'COALESCE(' + expression + ' = ' + this.bind(item.toHexString()) + ' COLLATE "C", FALSE)';
        if (item === null || item === undefined)
          return json ? '(' + missing() + ' OR ' + match("value = 'null'::jsonb") + ')' : expression + ' IS NULL';
        if (type === 'number' && typeof item === 'number')
          return 'COALESCE(' + expression + ' = ' + this.bind(item) + '::double precision, FALSE)';
        if (type === 'boolean' && typeof item === 'boolean')
          return 'COALESCE(' + expression + ' = ' + this.bind(item) + '::boolean, FALSE)';
        return match('value = ' + this.json(item));
      };
      const regex = (pattern: unknown, options: unknown = '') => {
        if (typeof pattern !== 'string' || typeof options !== 'string' || !/^[ims]*$/.test(options)) invalid();
        // Named queries sanitize the pattern and bound its length before it reaches this adapter.
        const flags =
          (options.includes('i') ? 'i' : '') + (options.includes('m') ? 'n' : options.includes('s') ? 's' : 'p');
        const parameter = this.bind('(?' + flags + ')' + pattern);
        return match("jsonb_typeof(value) = 'string' AND (value #>> '{}') COLLATE \"C\" ~ " + parameter);
      };
      if (value instanceof RegExp) return regex(value.source, value.flags);
      if (!plain(value) || !Object.keys(value).some(key => key.startsWith('$'))) return equal(value);
      const conditions = Object.entries(value).flatMap(([operator, operand]) => {
        switch (operator) {
          case '$eq':
            return [equal(operand)];
          case '$ne':
            return ['NOT (' + equal(operand) + ')'];
          case '$in':
          case '$nin': {
            if (!Array.isArray(operand)) invalid();
            const set = '(' + (operand.length ? operand.map(equal).join(' OR ') : 'FALSE') + ')';
            return [operator === '$nin' ? 'NOT ' + set : set];
          }
          case '$exists':
            if (typeof operand !== 'boolean') invalid();
            if (path.length) return [operand ? match('TRUE', false) : missing()];
            const present = trackPresence
              ? '(' + expression + ' IS NOT NULL OR COALESCE(r._present ? ' + this.bind(root) + '::text, FALSE))'
              : expression + ' IS NOT NULL';
            return [operand ? present : 'NOT ' + present];
          case '$gt':
          case '$gte':
          case '$lt':
          case '$lte': {
            const symbol = { $gt: '>', $gte: '>=', $lt: '<', $lte: '<=' }[operator];
            if (type === 'text' && !path.length && typeof operand === 'string')
              return [expression + ' ' + symbol + ' ' + this.bind(operand) + ' COLLATE "C"'];
            if (type === 'date' && operand instanceof Date)
              return [expression + ' ' + symbol + ' ' + this.bind(operand)];
            if (type === 'number' && typeof operand === 'number')
              return [expression + ' ' + symbol + ' ' + this.bind(operand) + '::double precision'];
            const rhs = this.json(operand);
            return [match('jsonb_typeof(value) = jsonb_typeof(' + rhs + ') AND value ' + symbol + ' ' + rhs)];
          }
          case '$regex':
            return [regex(operand, value.$options)];
          case '$options':
            if (!Object.hasOwn(value, '$regex')) invalid();
            return [];
          case '$type': {
            const types: Record<string, string> = {
              string: 'string',
              object: 'object',
              array: 'array',
              bool: 'boolean',
              null: 'null',
              double: 'number',
              int: 'number',
              long: 'number',
              number: 'number',
            };
            if (typeof operand !== 'string' || !Object.hasOwn(types, operand)) invalid();
            return [match('jsonb_typeof(value) = ' + this.bind(types[operand]), operand !== 'array')];
          }
          default:
            return invalid();
        }
      });
      return '(' + conditions.join(' AND ') + ')';
    });
    return terms.length ? terms.join(' AND ') : 'TRUE';
  }
}
