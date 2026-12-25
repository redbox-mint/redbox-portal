import * as path from 'node:path';
import { buildOfflineLookupInventory } from '@researchdatabox/redbox-core/dist/visitor/offline-lookup-inventory';
import type { fieldsOf, Report } from './discovery';
import { Input, readJson } from './files';
import { Config, lookup, object } from './static-config';
import { vocabularySlug } from '@researchdatabox/redbox-core/dist/vocabulary-slug';
import { seeds } from './seed-inventory';

// FormVocabularyService reads these three provider registries. The client
// routes and bootstrap switches also have v5 consumers. A matching vocabulary
// slug alone cannot demonstrate parity with a v4 URL-backed source.
const supportedVocab = new Set([
  'queries', 'external', 'services', 'clientUri', 'collectionUri', 'userRootUri',
  'bootstrapRvaImports', 'bootstrapFigshareImports',
]);

export function unsupportedVocab(config: Config, replacements: string[][] = []) {
  const keys = new Set(Object.keys(config.vocab ?? {}));
  // A delete-only override can disappear from the merged hook object.
  for (const [root, key] of replacements) if (root === 'vocab' && key) keys.add(key);
  return [...keys].filter(key => key !== '_dontMerge' && !supportedVocab.has(key));
}

export function seedTarget(registry: string, id: string, destination?: Set<string>) {
  const file = id + '.json';
  if (registry !== 'namedQuery' && registry !== 'reports') return;
  const target = 'bootstrap-data/' + (registry === 'namedQuery' ? 'namedqueries' : 'reports') + '/' + file;
  const stock = registry === 'namedQuery' ? Object.hasOwn(seeds.namedQueries, file) : seeds.reports.includes(file);
  if (stock || destination?.has(target)) return target;
}

// The offline validator checks lookup bindings. Also require the inputs
// consumed by FormVocabularyService when constructing the actual query.
function completeQuery(alias: unknown) {
  const text = (value: unknown) => typeof value === 'string' && !!value.trim();
  if (!alias || typeof alias !== 'object') return false;
  const { queryField, querySource, searchQuery, databaseQuery, userQueryFields, resultObjectMapping } = alias as Config;
  if (!object(queryField) || !text(queryField.property) || !text(queryField.type)) return false;
  if (userQueryFields !== undefined && (!Array.isArray(userQueryFields) ||
      !userQueryFields.every(v => object(v) && text(v.property) && text(v.userValueProperty)))) return false;
  if (resultObjectMapping !== undefined && (!object(resultObjectMapping) ||
      !Object.values(resultObjectMapping).every(text))) return false;
  if (querySource === 'solr') return object(searchQuery) && text(searchQuery.searchCore) && text(searchQuery.baseQuery);
  return querySource === 'database' && object(databaseQuery) && text(databaseQuery.queryName);
}

export function reviewLookups(config: Config, fields: ReturnType<typeof fieldsOf>, owners: Map<string, Set<string>>,
  from: string, inputs: Input[], report: Report, to: string, destinations: Input[]) {
  const definitions = Object.assign(Object.create(null), seeds.namedQueries);
  const vocabularyIds = new Set(Object.keys(seeds.vocabularies));
  const collisions = new Set<string>();
  const files = new Set<string>();
  const destination = new Set<string>();
  const namedQueries: Record<string, unknown> = Object.create(null);
  const slugs = new Set<string>();
  for (const [root, entries] of [[from, inputs], [to, destinations]] as const) for (const input of entries) {
    const match = /^bootstrap-data\/(namedqueries|reports|vocabularies)\/([^/]+)\.json$/.exec(input.file);
    if (!input.hash || !match) continue;
    const [, directory, id] = match;
    const file = id + '.json';
    const value = readJson(path.join(root, input.file));
    if (root === to) {
      destination.add(input.file);
      if (directory === 'namedqueries') namedQueries[file] = value;
    }
    if (directory === 'namedqueries') definitions[file] = value;
    const slug = directory === 'vocabularies' && typeof value?.slug === 'string' ? vocabularySlug(value.slug) : undefined;
    if (directory === 'vocabularies' && slug !== value?.slug) report(input.file, 'VOCAB_SLUG_REVIEW');
    const duplicate = files.has(input.file) || (slug && vocabularyIds.has(slug));
    files.add(input.file);
    if (slug) {
      vocabularyIds.add(slug);
      slugs.add(slug);
    }
    if (duplicate || (directory === 'vocabularies' ? seeds.vocabularyFiles.includes(file) || seeds.rvaRefs.includes(slug ?? '')
      : seedTarget(directory === 'reports' ? 'reports' : 'namedQuery', id))) {
      collisions.add(input.file);
      report(input.file, 'BOOTSTRAP_SEED_COLLISION');
    }
  }
  const vocab = object(config.vocab) ? config.vocab : {};
  if (vocab.bootstrapRvaImports !== false) for (const ref of seeds.rvaRefs) vocabularyIds.add(ref);
  const inventory = buildOfflineLookupInventory(vocab as Parameters<typeof buildOfflineLookupInventory>[0], vocabularyIds, {
    namedQueries: object(config.namedQuery) ? config.namedQuery : {}, bootstrapDefinitions: definitions,
  });
  const sources = [
    ['queries', 'namedQuery', inventory.queryIds, 'LOOKUP_ALIAS_UNKNOWN'],
    ['external', 'external', inventory.providerIds, 'external-vocab-not-configured'],
    ['services', 'service', inventory.serviceIds, 'service-lookup-not-configured'],
    ['nonAnds', 'vocabulary', inventory.vocabRefs, 'VOCAB_UNKNOWN'],
  ] as const;
  for (const [key, source, ids, missing] of sources) {
    const entries = vocab[key];
    function inspect(id: string, field: object) {
      if (!id || !ids.has(id)) return [missing];
      // Return codes only. Validator detail can contain private configuration.
      const codes = inventory.inspect(source, id, field).map(message => message.split(':')[0]);
      if (source === 'namedQuery') {
        const alias = lookup(entries, [id]);
        const mapping = lookup(alias, ['resultObjectMapping']);
        if (object(mapping)) for (const property of ['labelField', 'valueField']) {
          const path = Reflect.get(field, property);
          if (typeof path === 'string' && path && !Object.hasOwn(mapping, path)) codes.push('VOCAB_MAPPING_REVIEW');
        }
        if (!completeQuery(alias)) codes.push('MISSING_V4_DEFINITION');
        const target = lookup(entries, [id, 'databaseQuery', 'queryName']);
        if (typeof target === 'string' && seedTarget('namedQuery', target, destination) && object(config.namedQuery) &&
            Object.hasOwn(config.namedQuery, target)) codes.push('BOOTSTRAP_SEED_COLLISION');
      }
      return codes;
    }
    if (object(entries)) for (const id of Object.keys(entries)) {
      const scope = ['vocab', key, id];
      const codes = source === 'vocabulary' ? [] : inspect(id, {});
      if (source === 'vocabulary' ? typeof lookup(entries, [id, 'url']) !== 'string' : codes.some(code =>
        [missing, 'LOOKUP_SOURCE_INVALID', 'query-vocab-invalid-config', 'external-vocab-invalid-config',
          'service-lookup-invalid-target'].includes(code))) report('config', 'MISSING_V4_DEFINITION', 1, id, scope);
      for (const code of codes) report('config', code, 1, id, scope);
    }
    for (const { form, lookup: field } of fields) {
      if (field?.source !== source) continue;
      for (const code of inspect(field.id ?? '', field)) {
        report('config', code, 1, field.id, ['form', 'forms', form]);
        for (const owner of owners.get(form) ?? []) {
          report('config', code, 1, field.id, ['workflow', owner]);
          report('config', code, 1, field.id, ['recordtype', owner]);
        }
      }
    }
  }
  return { collisions, destination, namedQueries, slugs };
}
