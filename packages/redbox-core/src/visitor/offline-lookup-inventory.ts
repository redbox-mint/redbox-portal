import type { GraphQLSchema } from 'graphql';
import type { VocabConfig, VocabQuery } from '../config/vocab.config';
import { inspectLookupBindings } from '../services/named-query/lookup-bindings';
import { assertNamedQueryDefinition } from '../services/named-query/definition';
import { validateGraphqlNamedQuery, type ValidatedGraphqlNamedQuery } from '../services/named-query/graphql-validation';
import { parseExternalTemplatePath } from '../services/vocabulary-template';

export interface OfflineLookupInventory {
  vocabRefs: ReadonlySet<string>;
  queryIds: ReadonlySet<string>;
  providerIds?: ReadonlySet<string>;
  serviceIds?: ReadonlySet<string>;
  inspect?: (source: string, id: string, fields: object) => string[];
}

export interface OfflineLookupSources {
  /** Merged namedQuery.queries, keyed by saved query name. */
  namedQueries?: Readonly<Record<string, unknown>>;
  /** Filenames in the effective bootstrap-data/namedqueries directory. */
  bootstrapFilenames?: Iterable<string>;
  /** Parsed bootstrap JSON by filename, when available for definition checks. */
  bootstrapDefinitions?: Readonly<Record<string, unknown>>;
  graphqlSchema?: GraphQLSchema;
  /** Registered service name to exported methods, when available. */
  serviceMethods?: Readonly<Record<string, ReadonlySet<string>>>;
}

function inspectDefinition(definition: unknown, alias: VocabQuery, fields: object, schema?: GraphQLSchema): string[] {
  try {
    assertNamedQueryDefinition(definition);
  } catch {
    return ['LOOKUP_QUERY_INVALID'];
  }
  const bindings = (prepared?: ValidatedGraphqlNamedQuery) =>
    inspectLookupBindings(alias, definition, prepared).map(issue => `${issue.code}: ${issue.reason}`);
  if (definition.source !== 'graphql') {
    return typeof definition.collectionName === 'string' && definition.collectionName.trim() ? bindings() : ['LOOKUP_QUERY_INVALID'];
  }
  const errors = new Set<string>();
  const { lookup, mappings } = definition.graphql;
  if (!lookup) errors.add('LOOKUP_PAGE_REQUIRED');
  if (!mappings?.oid || !mappings.title) errors.add('LOOKUP_MAPPING');
  if (schema) {
    const { validation, prepared } = validateGraphqlNamedQuery(definition, schema);
    if (prepared) for (const error of bindings(prepared)) errors.add(error);
    for (const issue of [...validation.diagnostics, ...(validation.capabilities?.diagnostics ?? [])]) errors.add(issue.code);
    if (!validation.capabilities?.lookup && !errors.size) errors.add('GRAPHQL_LOOKUP_UNSUPPORTED');
  } else {
    errors.add('LOOKUP_CONFIG_UNAVAILABLE: GraphQL read schema required');
  }
  if (Object.keys(alias.resultObjectMapping ?? {}).length) errors.add('GRAPHQL_VOCAB_MAPPING_UNSUPPORTED');
  if (alias.queryField?.type !== 'text' || alias.queryField.property !== lookup?.searchParameter) errors.add('LOOKUP_SEARCH_BINDING');
  if (!['label', 'title'].includes(Reflect.get(fields, 'labelField') || 'label') ||
      !['value', 'oid'].includes(Reflect.get(fields, 'valueField') || 'value')) errors.add('LOOKUP_RESULT_FIELDS');
  return [...errors];
}

/** Build from merged core and hook registries. Only referenced aliases are inspected. */
export function buildOfflineLookupInventory(
  vocab: Partial<Pick<VocabConfig, 'queries' | 'external' | 'services'>>,
  vocabRefs: Iterable<string>,
  sources: OfflineLookupSources = {}
) {
  const ids = (registry: Record<string, unknown> = {}) => new Set(
    Object.keys(registry ?? {}).filter(id => registry[id] != null && typeof registry[id] === 'object' && !Array.isArray(registry[id]))
  );
  const files = new Map<string, string>();
  const bootstrap = sources.bootstrapDefinitions ?? {};
  for (const file of [...(sources.bootstrapFilenames ?? []), ...Object.keys(bootstrap)]) {
    const basename = file.split(/[\\/]/).pop() ?? '';
    if (basename.endsWith('.json')) files.set(basename.slice(0, -5), file);
  }
  const configured = sources.namedQueries ?? {};
  const serviceMethods = new Map(Object.entries(sources.serviceMethods ?? {}).map(([name, methods]) => [name.toLowerCase(), methods]));

  function inspect(source: string, id: string, fields: object): string[] {
    if (source === 'external') {
      const endpoint = vocab.external?.[id];
      if (!endpoint || !['get', 'post'].includes(endpoint.method) || typeof endpoint.url !== 'string' || !endpoint.url.trim() ||
          [...endpoint.url.matchAll(/\$\{([^}]+)\}/g)].some(match => !parseExternalTemplatePath(match[1]))) {
        return ['external-vocab-invalid-config'];
      }
    }
    if (source === 'service') {
      const target = vocab.services?.[id];
      const service = String(target?.serviceName ?? '').trim();
      const method = String(target?.methodName ?? '').trim();
      if (!service || !method || (sources.serviceMethods && !serviceMethods.get(service.toLowerCase())?.has(method))) {
        return ['service-lookup-invalid-target'];
      }
    }
    if (source !== 'namedQuery') return [];
    const alias = vocab.queries?.[id];
    if (alias?.querySource === 'solr') {
      const core = alias.searchQuery?.searchCore;
      return typeof core === 'string' && core.trim() && alias.queryField ? [] : ['query-vocab-invalid-config'];
    }
    if (alias?.querySource !== 'database') return ['LOOKUP_SOURCE_INVALID'];
    const target = String(alias.databaseQuery?.queryName ?? '').trim();
    if (!target) return ['LOOKUP_QUERY_UNKNOWN'];
    const file = files.get(target);
    if (!file && !Object.hasOwn(configured, target)) return [`LOOKUP_QUERY_UNKNOWN: ${target}`];
    if (!alias.queryField) return ['query-vocab-invalid-config'];
    // File seeds win over config. A filename alone proves presence only.
    if (file && !Object.hasOwn(bootstrap, file)) return [];
    const definition = file ? bootstrap[file] : configured[target];
    if (!file && definition && typeof definition === 'object' && Reflect.get(definition, 'source') === 'graphql') {
      // NamedQueryService imports GraphQL definitions only through file seeds.
      return ['LOOKUP_QUERY_INVALID: GraphQL requires a bootstrap file'];
    }
    return inspectDefinition(definition, alias, fields, sources.graphqlSchema);
  }

  return {
    vocabRefs: new Set(vocabRefs),
    queryIds: ids(vocab.queries),
    providerIds: ids(vocab.external),
    serviceIds: ids(vocab.services),
    inspect,
  };
}
