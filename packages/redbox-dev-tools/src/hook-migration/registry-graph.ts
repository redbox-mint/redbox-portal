import { fieldsOf, keyedRegistries } from './discovery';
import { fieldReferences, RegistryEdge } from './references';
import { Config, dictionary, lookup, object } from './static-config';

// Registry IDs can contain dots. Keep the registry and ID distinct throughout
// traversal, including when two registries have entries with the same ID.
export function registryGraph(
  hook: Config,
  effective: Config,
  fields: ReturnType<typeof fieldsOf>,
  replacements: string[][]
) {
  const edges = new Map<string, Set<string>>();
  const selected = new Set<string>();
  const node = (registry: string, id: string) => JSON.stringify([registry, id]);
  function connect(from: string, to: string, both = false) {
    const outgoing = edges.get(from) ?? new Set<string>();
    outgoing.add(to);
    edges.set(from, outgoing);
    if (both) connect(to, from);
  }
  for (const registry of keyedRegistries) {
    const path = registry.split('.');
    for (const id of Object.keys(lookup(hook, path) ?? {})) selected.add(node(registry, id));
    for (const parts of replacements) {
      const id = parts[path.length];
      if (id && path.every((part, i) => part === parts[i]) && lookup(effective, [...path, id]) !== undefined)
        selected.add(node(registry, id));
    }
  }
  const reference: RegistryEdge = ([registry, id], target, name) => {
    const from = node(registry, id);
    if (Object.hasOwn(hook, registry) && !keyedRegistries.some(key => key === registry))
      selected.add(node(target, name));
    connect(from, node(target, name), registry === 'workspacetype' || (registry === 'workflow' && target === 'form'));
  };
  for (const id of new Set([...Object.keys(effective.recordtype ?? {}), ...Object.keys(effective.workflow ?? {})])) {
    connect(node('recordtype', id), node('workflow', id), true);
    // The standard table is also the fallback for hidden and filtered
    // stages. A profile consumed by one page does not select every other
    // record type listed in that profile's queryFilters.
    if (lookup(effective, ['dashboardtype', 'standard']) !== undefined)
      connect(node('workflow', id), node('profile', 'standard'));
    if (lookup(effective, ['dashboardtype', 'workspace', 'formatRules', 'recordTypeFilterBy']) === id)
      connect(node('workflow', id), node('profile', 'workspace'));
    if (
      lookup(effective, ['recordtype', id, 'packageType']) === 'workspace' &&
      !Object.values(effective.workspacetype ?? {}).some(entry => object(entry) && entry.name === id)
    )
      connect(node('recordtype', id), node('workspacetype', id));
  }
  if (lookup(effective, ['jsonld', 'addJsonLdContext']) !== false)
    for (const id of Object.keys(lookup(effective, ['jsonld', 'contexts']) ?? {}))
      connect(node('form', id), node('jsonld.contexts', id));
  for (const id of Object.keys(effective.adminDashboard ?? {}))
    connect(node('recordtype', id), node('adminDashboard', id), true);
  // DashboardConfigService falls back to these branding defaults when
  // the brand has no persisted dashboardTableConfig AppConfig row.
  for (const [group, owner] of [
    ['recordTypes', 'recordtype'],
    ['views', 'dashboardview'],
  ]) {
    const registry = 'brandingConfigurationDefaults.dashboardTableConfig.' + group;
    for (const [id, entry] of Object.entries(lookup(effective, registry.split('.')) ?? {})) {
      connect(node(owner, id), node(registry, id), true);
      for (const override of [lookup(entry, ['default']), ...Object.values(lookup(entry, ['steps']) ?? {})]) {
        const profile = lookup(override, ['dashboardType']);
        if (typeof profile === 'string') connect(node(registry, id), node('profile', profile));
      }
    }
  }
  const sources: Record<string, string> = {
    namedQuery: 'vocab.queries',
    external: 'vocab.external',
    service: 'vocab.services',
    vocabulary: 'vocab.nonAnds',
  };
  for (const field of fields) {
    const from = node('form', field.form);
    for (const [key, id] of Object.entries(field.references ?? {}))
      connect(from, node(fieldReferences[key as keyof typeof fieldReferences], id));
    if (field.lookup?.id && Object.hasOwn(sources, field.lookup.source))
      connect(from, node(sources[field.lookup.source], field.lookup.id));
  }
  for (const [id, query] of Object.entries(lookup(effective, ['vocab', 'queries']) ?? {})) {
    const name = lookup(query, ['databaseQuery', 'queryName']);
    if (typeof name === 'string') connect(node('vocab.queries', id), node('namedQuery', name));
  }
  function includeForms(ids: Iterable<string>) {
    for (const id of ids) selected.add(node('form', id));
    // Set iteration visits additions exactly once, even for cyclic links.
    for (const current of selected) for (const next of edges.get(current) ?? []) selected.add(next);
  }
  function ids(registry: string) {
    return [...selected]
      .map(key => JSON.parse(key) as [string, string])
      .filter(([name]) => name === registry)
      .map(([, id]) => id);
  }
  function definitions() {
    const owned = structuredClone(hook);
    for (const registry of keyedRegistries)
      for (const id of ids(registry)) {
        const parts = registry.split('.');
        const value = lookup(effective, [...parts, id]);
        if (value === undefined) continue; // The reference checker handles unavailable definitions.
        let parent = owned;
        for (const key of parts) {
          const child = (parent[key] ??= dictionary());
          if (!object(child)) throw Error('Invalid registry ' + registry);
          parent = child;
        }
        parent[id] = value;
      }
    if ((object(owned.jsonld) || ids('form').length) && lookup(effective, ['jsonld', 'addJsonLdContext']) === false) {
      const jsonld = (owned.jsonld ??= dictionary());
      if (object(jsonld)) jsonld.addJsonLdContext = false;
    }
    for (const id of ids('profile')) {
      const profiles = (owned.dashboardtype ??= dictionary());
      if (object(profiles)) profiles[id] = lookup(effective, ['dashboardtype', id]);
    }
    return owned;
  }
  return { reference, includeForms, ids, definitions };
}
