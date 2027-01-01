import type { NamedQueryDefinition } from './named-query-api.service';

// Load draft normalization only when opening or saving a query.
export function sanitizeQuery(q: NamedQueryDefinition): NamedQueryDefinition {
  if (q.source === 'graphql')
    return {
      source: 'graphql',
      name: q.name?.trim() || undefined,
      ...(q.description !== undefined ? { description: q.description } : {}),
      graphql: q.graphql,
    };
  const { graphql: _inactiveGraphql, usedBy: _usedBy, ...databaseFields } = q;
  return {
    ...databaseFields,
    ...(q.source === 'database' ? { source: 'database' as const } : {}),
    ...(q.description !== undefined ? { description: q.description } : {}),
    ...(q.brandIdFieldPath !== undefined ? { brandIdFieldPath: q.brandIdFieldPath } : {}),
    name: q.name?.trim() || undefined,
    collectionName: q.collectionName?.trim() || '',
    mongoQuery: q.mongoQuery || {},
    queryParams: q.queryParams || {},
    resultObjectMapping: q.resultObjectMapping || {},
    sort: q.sort && q.sort.length > 0 ? q.sort : undefined,
    expandRelations: !!q.expandRelations,
    relatedRecordFilters:
      q.relatedRecordFilters && q.relatedRecordFilters.length > 0 ? q.relatedRecordFilters : undefined,
  };
}

export function cloneQuery(q: NamedQueryDefinition): NamedQueryDefinition {
  const cloned = JSON.parse(JSON.stringify(q)) as NamedQueryDefinition;
  if (cloned.source === 'graphql') {
    const operation = cloned.graphql;
    cloned.graphql = {
      ...operation,
      document: typeof operation?.document === 'string' ? operation.document : '',
      variables:
        operation?.variables && typeof operation.variables === 'object' && !Array.isArray(operation.variables)
          ? operation.variables
          : {},
      resultPath: Array.isArray(operation?.resultPath) ? operation.resultPath : [],
      mappings:
        operation?.mappings && typeof operation.mappings === 'object' && !Array.isArray(operation.mappings)
          ? operation.mappings
          : {},
      lookup:
        operation?.lookup && typeof operation.lookup === 'object' && !Array.isArray(operation.lookup)
          ? operation.lookup
          : undefined,
    };
    return cloned;
  }
  cloned.mongoQuery = cloned.mongoQuery || {};
  cloned.queryParams = cloned.queryParams || {};
  cloned.resultObjectMapping = cloned.resultObjectMapping || {};
  cloned.sort = cloned.sort || [];
  cloned.relatedRecordFilters = cloned.relatedRecordFilters || [];
  return cloned;
}
