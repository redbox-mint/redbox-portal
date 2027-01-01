import { recordRoleNames } from '../reporting/authorization.js';
import { buildCatalogue, gridError } from './catalogue.js';
import { queryPlan } from './collection.js';
import { GRID_LIMITS, type GridStorageRequest, type GridStoragePage, type GridKey } from './grid-types.js';
import { isObject } from './renderer.js';

// Match String.trim() in readAuthorizedRecord, including Unicode whitespace and excluding NUL.
export const brandWhitespace =
  '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

export function collectionGrants(caller: Pick<GridStorageRequest['caller'], 'brand' | 'user' | 'roles'>) {
  if (
    !caller?.brand?.id ||
    !String(caller.brand.id).trim() ||
    typeof caller.user?.username !== 'string' ||
    !caller.user.username ||
    !Array.isArray(caller.roles) ||
    !Array.isArray(caller.brand.roles)
  )
    gridError('UNAUTHENTICATED', 'Authenticated record collection context is required.');
  const roles = caller.roles
    .filter(isObject)
    .filter(role => role.id != null)
    .map(role => ({ id: String(role.id) }));
  const names = recordRoleNames(caller.brand, roles);
  // recordHasAccess resolves role names with String(value). Invert that mapping
  // for JSON scalars so Mongo numeric formatting cannot change JS name semantics.
  const roleValues = names.flatMap<string | number | boolean>(name => {
    const numeric = Number(name);
    return [
      name,
      ...(Number.isFinite(numeric) && String(numeric) === name ? [numeric] : []),
      ...(name === 'true' ? [true] : name === 'false' ? [false] : []),
    ];
  });
  return { username: caller.user.username, roleValues };
}

/** Rebuild capabilities from trusted read contracts for both storage engines, including direct callers. */
export function storagePlan(request: GridStorageRequest) {
  const { query, caller } = request;
  if (
    !isObject(query) ||
    Object.keys(query).some(
      key => !['recordType', 'revision', 'workflowStages', 'filters', 'sort', 'first', 'after'].includes(key)
    )
  )
    gridError('INVALID_SCOPE', 'Invalid collection query.');
  const grants = collectionGrants(caller);
  if (
    request.contracts.some(
      contract => contract.context.brand !== caller.brand.name || contract.context.portal !== caller.portal
    )
  )
    gridError('INVALID_SCOPE', 'Read contracts do not belong to the authenticated scope.');
  const snapshot = buildCatalogue(request.contracts, query.recordType, query.workflowStages ?? []);
  const plan = queryPlan(query, snapshot);
  // The catalogue advertises uppercase enum names, but only the public DSL's
  // lowercase operators have storage implementations.
  if (plan.filters.some(filter => filter.operation !== filter.operation.toLowerCase()))
    gridError('UNSUPPORTED_FILTER', 'Unsupported operator.');
  if (
    query.first !== undefined &&
    query.first !== null &&
    (!Number.isInteger(query.first) || query.first < 1 || query.first > GRID_LIMITS.pageSize)
  )
    gridError('INVALID_PAGE_SIZE', 'Page size must be between 1 and 50.');
  const usesMetadata = [...plan.filters, ...plan.sort].some(item => item.field.startsWith('metadata:'));
  if (request.after) {
    const values = request.after.keys;
    if (
      !Array.isArray(values) ||
      values.length !== plan.sort.length ||
      plan.sort.some(({ field }, index) => {
        const value = values[index];
        const type = snapshot.bindings.get(field)!.type;
        if (value === null) return field === 'record:oid';
        if (type === 'STRING')
          return (
            typeof value !== 'string' || !value.isWellFormed() || Buffer.byteLength(value) > GRID_LIMITS.cursorBytes
          );
        if (type === 'BOOLEAN') return typeof value !== 'boolean';
        return (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          (['INTEGER', 'DATETIME'].includes(type) && !Number.isSafeInteger(value))
        );
      })
    )
      gridError('INVALID_CURSOR', 'Cursor keys do not match the current sort.');
  }
  return { snapshot, plan, usesMetadata, grants };
}

export function storagePage(results: Record<string, unknown>[]): GridStoragePage {
  if (results.length > GRID_LIMITS.batchSize || Buffer.byteLength(JSON.stringify(results)) > GRID_LIMITS.storageBytes)
    gridError('COLLECTION_LIMIT', 'Storage page exceeds its resource bound.');
  const candidates = results.map(row => {
    if (row.overflow) gridError('COLLECTION_LIMIT', 'A stored sort key exceeds the continuation bound.');
    if (
      typeof row.oid !== 'string' ||
      !row.oid ||
      row.oid.length > 256 ||
      !Array.isArray(row.keys) ||
      row.keys.some((key: unknown) => key !== null && !['string', 'number', 'boolean'].includes(typeof key))
    )
      gridError('STORAGE_UNAVAILABLE', 'Invalid stored collection key.');
    return { oid: row.oid, keys: row.keys as GridKey[] };
  });
  return { candidates, exhausted: candidates.length < GRID_LIMITS.batchSize };
}
