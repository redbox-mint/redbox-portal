import type { MongoFilterExpr } from '@prisma/orm-mongo/query-ast';
import bcrypt = require('bcryptjs');
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import { normalizePersistenceField, coercePersistenceQueryScalar } from '../scalars.js';
import { persistenceStringTimestamps } from '../timestamps.js';
import { PersistenceError } from '../errors.js';
import { identityFields } from './fields.js';
import { safeIdentityValue, safeIdentityRow, identityOperation } from './safety.js';
import type {
  IdentityCollection,
  IdentityRows,
  IdentityRead,
  IdentityRepositories,
  Values,
} from './IdentityRepositories.js';

export type IdentityTable = IdentityCollection | 'role_users__user_roles';
export interface IdentityDocuments {
  list(table: IdentityTable, where: Values, page?: PostgresqlDocumentPage): Promise<Values[]>;
  create(table: IdentityTable, values: Values): Promise<Values>;
  update(table: IdentityTable, where: Values, patch: Values): Promise<Values | null>;
  delete(table: IdentityTable, where: Values, many: boolean): Promise<unknown>;
}
const id = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value))
    throw new PersistenceError('identity-value', 'Identity writes require a valid ObjectId.');
  return value.toLowerCase();
};
function filter(entity: IdentityCollection, input: Values, caseInsensitivePartialMatch = false): Values {
  const criteria = (input.where ?? input) as Values;
  const clauses: Values[] = [];
  for (const [key, value] of Object.entries(criteria)) {
    if (value === undefined) continue;
    if (key === 'or' || key === 'and') {
      if (!Array.isArray(value)) throw new PersistenceError('identity-query', 'Invalid identity predicate.');
      if (value.length)
        clauses.push({ ['$' + key]: value.map(branch => filter(entity, branch, caseInsensitivePartialMatch)) });
      continue;
    }
    const field = key === 'id' ? '_id' : key;
    const root = key.split('.')[0];
    const spec = Object.hasOwn(identityFields[entity], root)
      ? identityFields[entity][root]
      : ['createdAt', 'updatedAt'].includes(key)
        ? { type: 'string' as const }
        : undefined;
    if (field !== '_id' && !spec) throw new PersistenceError('identity-query', 'Undeclared identity query field.');
    const scalar = (item: unknown): unknown => {
      if (field === '_id' || spec?.type === 'id')
        return item === null || item === '' ? null : typeof item === 'string' ? item.toLowerCase() : item;
      if (key.includes('.') || spec?.type === 'json') return item;
      return coercePersistenceQueryScalar(item, spec!.type);
    };
    if (Array.isArray(value)) {
      clauses.push({ [field]: { $in: value.map(scalar) } });
    } else if (value && typeof value === 'object' && !(value instanceof Date)) {
      for (const [op, item] of Object.entries(value)) {
        if (['contains', 'startsWith', 'endsWith'].includes(op)) {
          const escaped = String(item).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          clauses.push({
            [field]: {
              $regex: `${op === 'startsWith' ? '^' : ''}${escaped}${op === 'endsWith' ? '$' : ''}`,
              ...(caseInsensitivePartialMatch ? { $options: 'i' } : {}),
            },
          });
          continue;
        }
        const operators: Record<string, string> = {
          '!=': '$ne',
          in: '$in',
          nin: '$nin',
          '>': '$gt',
          '>=': '$gte',
          '<': '$lt',
          '<=': '$lte',
        };
        if (!Object.hasOwn(operators, op))
          throw new PersistenceError('identity-query', 'Unsupported identity predicate.');
        clauses.push({ [field]: { [operators[op]]: Array.isArray(item) ? item.map(scalar) : scalar(item) } });
      }
    } else {
      clauses.push({ [field]: scalar(value) });
    }
  }
  return clauses.length ? { $and: clauses } : {};
}
function prepare(entity: IdentityCollection, values: Values, patch = false): Values {
  for (const key of Object.keys(values)) {
    if (
      !Object.hasOwn(identityFields[entity], key) &&
      !['id', 'createdAt', 'updatedAt', 'roles', 'users', 'workspaceApps', 'toJSON'].includes(key)
    )
      throw new PersistenceError(
        'identity-field',
        'Declare institution identity fields in the Prisma contract before writing them. Review the stored data and migrate institution extensions before startup;.'
      );
  }
  const result: Values = {};
  for (const [key, spec] of Object.entries(identityFields[entity])) {
    if (spec.extension && values[key] === undefined) continue;
    const value = normalizePersistenceField(values[key], spec, patch);
    if (value !== undefined) result[key] = spec.type === 'id' && value !== null ? id(value) : value;
  }
  if (
    entity === 'user' &&
    result.accountLinkState !== undefined &&
    !['active', 'linked-alias'].includes(String(result.accountLinkState))
  )
    throw new PersistenceError('identity-value', 'Invalid account link state.');
  if (entity === 'userlink' && result.status !== undefined && result.status !== 'active')
    throw new PersistenceError('identity-value', 'Invalid account link status.');
  if (!patch && values.id !== undefined) result._id = id(values.id);
  Object.assign(result, persistenceStringTimestamps(values, patch));
  return result;
}
function decode<K extends IdentityCollection>(row: Values, entity: K): IdentityRows[K] {
  const { _id, ...rest } = row;
  // Both providers can materialize absent optional fields as null.
  if (entity === 'role' && rest.description == null) delete rest.description;
  return safeIdentityRow({ id: String(_id), ...rest }, entity) as IdentityRows[K];
}

export function prismaIdentityRepositories(
  client: CorePrismaClient,
  pendingAccess: (user: Values) => Promise<unknown>,
  branding: (identity: string) => Promise<unknown>
): IdentityRepositories {
  const updates = {
    user: (where: MongoFilterExpr, values: Record<string, unknown>) => client.orm.user.where(where).update(values),
    role: (where: MongoFilterExpr, values: Record<string, unknown>) => client.orm.role.where(where).update(values),
    userlink: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.userlink.where(where).update(values),
    useraudit: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.useraudit.where(where).update(values),
    pathrule: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.pathrule.where(where).update(values),
    workspaceapp: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.workspaceapp.where(where).update(values),
    role_users__user_roles: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.role_users__user_roles.where(where).update(values),
  };
  const model = (table: IdentityTable) => client.orm[table];
  const documents: IdentityDocuments = {
    async list(table, where, page = {}) {
      if (table === 'user' && page.select?.[0] === 'password')
        return client.orm.user.where(prismaModelFilter(where)).select('password').limit(1).all().toArray();
      const sort = page.sort ?? {};
      if (Object.keys(sort).some(field => field.includes('.'))) {
        // Model ordering is root-only. Use the typed query for deep-path ordering.
        const objectIds = [
          '_id',
          ...Object.entries(
            table === 'role_users__user_roles'
              ? { user_roles: { type: 'id' }, role_users: { type: 'id' } }
              : identityFields[table]
          )
            .filter(([, field]) => field.type === 'id')
            .map(([field]) => field),
        ];
        const sorted = client.query.from(table).match(prismaModelFilter(where, objectIds)).sort(sort);
        const skipped = page.start ? sorted.skip(page.start) : sorted;
        const bounded = page.rows ? skipped.limit(page.rows) : skipped;
        return (await client.runtime()).query(bounded.build()).toArray();
      }
      let query = model(table).where(prismaModelFilter(where));
      if (Object.keys(sort).length) query = query.orderBy(sort);
      if (page.start) query = query.offset(page.start);
      if (page.rows) query = query.limit(page.rows);
      return query.all().toArray();
    },
    create: (table, values) => model(table).create(values),
    update: (table, where, patch) => updates[table](prismaModelFilter(where), patch),
    async delete(table, where, many) {
      const query = model(table).where(prismaModelFilter(where));
      return many ? query.deleteAndCount() : query.delete();
    },
  };
  return identityRepositories(documents, pendingAccess, branding);
}

export function identityRepositories(
  documents: IdentityDocuments,
  pendingAccess: (user: Values) => Promise<unknown>,
  branding: (identity: string) => Promise<unknown>
): IdentityRepositories {
  const list = async <K extends IdentityCollection>(
    entity: K,
    criteria: Values = {},
    options: IdentityRead = {}
  ): Promise<IdentityRows[K][]> => {
    const sort: Record<string, 1 | -1> = {};
    for (const order of options.sort ?? [])
      for (const [field, direction] of Object.entries(order)) {
        const parts = field.split('.');
        const root = parts[0];
        if (
          !parts.every(
            part => /^[A-Za-z0-9_-]+$/.test(part) && !['__proto__', 'prototype', 'constructor'].includes(part)
          ) ||
          (!Object.hasOwn(identityFields[entity], root) && !['id', 'createdAt', 'updatedAt'].includes(root)) ||
          (parts.length > 1 && identityFields[entity][root]?.type !== 'json')
        )
          throw new PersistenceError('identity-query', 'Undeclared identity sort field.');
        sort[field === 'id' ? '_id' : field] = direction.toLowerCase() === 'desc' ? -1 : 1;
      }
    const stored = await documents.list(entity, filter(entity, criteria, options.caseInsensitivePartialMatch), {
      sort,
      start: options.skip || undefined,
      rows: options.limit || undefined,
    });
    const rows = stored.map(row => decode(row, entity));
    for (const row of rows) {
      for (const relation of options.populate ?? []) {
        if ((entity === 'user' && relation === 'roles') || (entity === 'role' && relation === 'users')) {
          const from = entity === 'user' ? 'user_roles' : 'role_users';
          const to = entity === 'user' ? 'role_users' : 'user_roles';
          const edges = await documents.list('role_users__user_roles', { [from]: String(row.id) });
          // Waterline population returns the target set, even when physical edges repeat.
          row[relation] = edges.length
            ? await list(entity === 'user' ? 'role' : 'user', { id: edges.map(edge => edge[to]) })
            : [];
        } else if (entity === 'user' && relation === 'workspaceApps') {
          row['workspaceApps'] = await list('workspaceapp', { user: row.id });
        } else if ((entity === 'role' || entity === 'pathrule') && relation === 'branding') {
          row['branding'] = row['branding'] ? await branding(String(row['branding'])) : null;
        } else if (entity === 'pathrule' && relation === 'role') {
          row['role'] = row['role'] ? await one('role', { id: row['role'] }) : null;
        } else throw new PersistenceError('identity-relation', 'Unsupported identity population.');
      }
    }
    return rows;
  };
  const one = async <K extends IdentityCollection>(
    entity: K,
    criteria: Values,
    options: IdentityRead = {}
  ): Promise<IdentityRows[K] | null> => {
    return (await list(entity, criteria, { ...options, limit: 1 }))[0] ?? null;
  };
  const callback = async (entity: IdentityCollection, row: Values) => {
    if (entity === 'user' && row.email != null && row.name !== 'Local Admin') await pendingAccess(row);
  };
  const add = async (side: 'user' | 'role', identity: string | number, members: readonly (string | number)[]) => {
    const from = side === 'user' ? 'user_roles' : 'role_users';
    const to = side === 'user' ? 'role_users' : 'user_roles';
    const source = id(String(identity));
    const targets = [...new Set(members)].map(member => id(String(member)));
    for (const member of targets) await documents.create('role_users__user_roles', { [from]: source, [to]: member });
  };
  const remove = async (side: 'user' | 'role', identity: string | number, members?: readonly (string | number)[]) => {
    const from = side === 'user' ? 'user_roles' : 'role_users';
    const to = side === 'user' ? 'role_users' : 'user_roles';
    const where = {
      [from]: id(String(identity)),
      ...(members ? { [to]: { $in: members.map(member => id(String(member))) } } : {}),
    };
    await documents.delete('role_users__user_roles', where, true);
  };
  const replace = async (side: 'user' | 'role', identity: string | number, members: readonly (string | number)[]) => {
    // Validate before delete, then keep Waterline's delete-before-insert partial failure.
    members.forEach(member => id(String(member)));
    await remove(side, identity);
    await add(side, identity, members);
  };
  const repository: IdentityRepositories = {
    list: (entity, criteria, options) => identityOperation(() => list(entity, criteria, options)),
    one: (entity, criteria, options) => identityOperation(() => one(entity, criteria, options)),
    create: (entity, values) =>
      identityOperation(async () => {
        const data = prepare(entity, entity === 'useraudit' ? (safeIdentityValue(values) as Values) : values);
        if (entity === 'user' && data.password)
          data.password = await bcrypt.hash(String(data.password), await bcrypt.genSalt(10));
        const row = decode(await documents.create(entity, data), entity);
        if (entity === 'user' && Array.isArray(values.roles)) await replace('user', String(row.id), values.roles);
        if (entity === 'role' && Array.isArray(values.users)) await replace('role', String(row.id), values.users);
        await callback(entity, row);
        return row;
      }),
    update: (entity, criteria, values) =>
      identityOperation(async () => {
        const patch = prepare(entity, entity === 'useraudit' ? (safeIdentityValue(values) as Values) : values, true);
        const selected = await list(entity, criteria);
        const result: IdentityRows[typeof entity][] = [];
        for (const row of selected) {
          const updated = await documents.update(
            entity,
            { $and: [filter(entity, criteria), { _id: String(row.id) }] },
            patch
          );
          if (!updated) continue;
          const after = decode(updated, entity);
          if (entity === 'user' && Array.isArray(values.roles)) await replace('user', String(row.id), values.roles);
          await callback(entity, after);
          result.push(after);
        }
        return result;
      }),
    remove: (entity, criteria) =>
      identityOperation(async () => {
        await documents.delete(entity, filter(entity, criteria), true);
      }),
    findOrCreateWorkspace: (criteria, values) =>
      identityOperation(async () => {
        const found = await one('workspaceapp', criteria);
        return found ?? repository.create('workspaceapp', values);
      }),
    addMemberships: (side, identity, members) => identityOperation(() => add(side, identity, members)),
    removeMemberships: (side, identity, members) => identityOperation(() => remove(side, identity, members)),
    replaceMemberships: (side, identity, members) => identityOperation(() => replace(side, identity, members)),
    listBrandUsers: (brandId, linkedIds, signIn) =>
      identityOperation(async () => {
        const roles = await list('role', { branding: brandId });
        const memberships = new Map<string, Set<string>>();
        const roleIds = roles.map(role => role.id);
        // Bound both the junction and user predicates for PostgreSQL and MongoDB.
        for (let offset = 0; offset < roleIds.length; offset += 5000) {
          const edges = await documents.list('role_users__user_roles', {
            role_users: { $in: roleIds.slice(offset, offset + 5000) },
          });
          for (const edge of edges) {
            const userId = String(edge.user_roles);
            const ids = memberships.get(userId) ?? new Set<string>();
            ids.add(String(edge.role_users));
            memberships.set(userId, ids);
          }
        }
        const ids = [...new Set([...memberships.keys(), ...linkedIds])];
        const users: IdentityRows['user'][] = [];
        for (let offset = 0; offset < ids.length; offset += 5000) {
          const batch = await list('user', {
            id: ids.slice(offset, offset + 5000),
            ...(signIn ? { type: signIn } : {}),
          });
          for (const user of batch) {
            const assigned = memberships.get(user.id);
            user.roles = roles.filter(role => assigned?.has(role.id));
            users.push(user);
          }
        }
        return users;
      }),
    removeRoleMembership: (userId, roleId, replacementId) =>
      identityOperation(async () => {
        // Match the membership at write time. A sole role must never be deleted and reinserted.
        const where = { user_roles: id(userId), role_users: id(roleId) };
        const changed =
          replacementId === undefined
            ? await documents.delete('role_users__user_roles', where, false)
            : await documents.update('role_users__user_roles', where, { role_users: id(replacementId) });
        return changed != null;
      }),
    assignBrandRoles: (brand, roles) =>
      identityOperation(async () => {
        for (const role of roles)
          await documents.update(
            'role',
            { _id: id(String(role)) },
            { branding: id(brand), updatedAt: new Date().toISOString() }
          );
      }),
    verifyPassword: (userId, password) =>
      identityOperation(async () => {
        const rows = await documents.list('user', { _id: id(userId) }, { select: ['password'], rows: 1 });
        return typeof rows[0]?.password === 'string' && bcrypt.compare(password, rows[0].password);
      }),
    findByApiTokenHash: (token, options) => identityOperation(() => one('user', { token }, options)),
  };
  return repository;
}
