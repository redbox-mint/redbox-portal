import { brandedSettings } from './config-moves';
import { projectSmtp, smtpPath } from './smtp';
import { isEqual } from 'lodash';
import { normalizeField } from './solr';
import { Blocked } from './bootstrap';
import type { Review, Runtime } from './convert';
import { keyedRegistries } from './discovery';
import { Config, Value, dictionary, lookup, object } from './static-config';

const registries = new Set<string>([...keyedRegistries, 'record.customFields', 'agendaQueue.jobs']);
const schemaLists = new Set(['add-field', 'add-dynamic-field']);

export function schemaList(path: string[]) {
  return path.length === 5 && path[0] === 'solr' && path[1] === 'cores' && path[3] === 'schema' &&
    (schemaLists.has(path[4]) || path[4] === 'add-copy-field');
}

// Select by hook ownership, read values from the v4 replay. A registry entry
// is one definition, even when the hook changed just one of its properties.
export function migrationTargets(review: Review, core: Runtime) {
  const replaced = review.plan.contributions.flatMap(item => item.replacedPaths ?? []).filter(schemaList);
  for (const path of replaced) {
    if (!Array.isArray(lookup(review.owned, path)) || !Array.isArray(lookup(review.effective, path)))
      throw new Blocked('SOLR_SCHEMA_REVIEW ' + path.join('.'));
  }
  const targets = projectTargets(review, core.Config as unknown as Config, replaced);
  for (const [key, value] of review.defaults) {
    const defaults = targets.brandingConfigurationDefaults ??= dictionary();
    if (!object(defaults)) throw new Blocked('APPCONFIG_REVIEW ' + key);
    defaults[brandedSettings[key]] = value;
    delete targets[key];
  }
  return targets;
}

export function projectTargets(
  review: { baseSolr: Value; owned: Config; effective: Config; touchedArrays: Map<string, Set<number>> },
  defaults: Config,
  replaced: string[][] = []
) {
  function project(patch: Value, path: string[]): Value {
    const target = lookup(review.effective, path);
    const key = path.join('.');
    if (key === smtpPath.join('.')) {
      if (!object(patch)) throw new Blocked('SMTP_TRANSPORT_REVIEW');
      return projectSmtp(patch, target);
    }
    // The hook alone may have numeric object keys. The replay against
    // the snapshot determines whether these were array index overrides.
    if (Array.isArray(patch) || (object(patch) && Array.isArray(target))) {
      if (!Array.isArray(target)) throw new Blocked('ARRAY_REVIEW ' + key);
      const touched = review.touchedArrays.get(JSON.stringify(path));
      const selected = (index: number) => touched?.has(index) ?? Object.hasOwn(patch, index);
      if (key === 'agendaQueue.jobs') {
        const names = new Set<string>();
        for (const job of target) {
          const name = object(job) && typeof job.name === 'string' && job.name.trim();
          if (!name || names.has(name)) throw new Blocked('INVALID_JOB_NAME');
          names.add(name);
        }
        return structuredClone(target.filter((_, index) => selected(index)));
      }
      if (path[0] === 'solr' && path[3] === 'schema') {
        const replacement = replaced.some(parts => isEqual(parts, path));
        const field = path[4] === 'add-field' || path[4] === 'add-dynamic-field';
        const copy = path[4] === 'add-copy-field';
        if (path[4] === 'add-field-type' && !target.length) return [];
        if (!copy && !schemaLists.has(path[4])) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
        const stock = lookup(defaults, path) ?? [];
        if (!Array.isArray(stock)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
        // The loader merges by index. Empty objects skip untouched v5
        // entries, including the ACL fields prepended since v4.
        const result: Config[] = [];
        let next = stock.length;
        function identity(item: Value) {
          if (!object(item)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          const parts = copy ? [item.source, item.dest] : [item.name];
          if (parts.some(part => typeof part !== 'string' || !part.trim()))
            throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          return JSON.stringify(parts);
        }
        // Solr accepts one source and multiple destinations. Expand after
        // v4 positional replay so ownership still refers to the source index.
        function* rules(entries: Value[]): Generator<[number, Value]> {
          for (const [i, entry] of entries.entries()) {
            if (copy && object(entry) && Array.isArray(entry.dest)) {
              if (!entry.dest.length) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
              for (const dest of entry.dest) yield [i, { ...entry, dest }];
            } else yield [i, field ? normalizeField(entry) : entry];
          }
        }
        const positions = new Map(stock.map((item, index) => [identity(item), index]));
        if (positions.size !== stock.length) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
        const seen = new Map<string, Config>();
        for (const [i, entry] of rules(target)) {
          const id = identity(entry);
          if (!object(entry) || seen.has(id)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          seen.set(id, entry);
          if (!replacement && !selected(i)) continue;
          if (replacement && positions.has(id) && !isEqual(stock[positions.get(id)!], entry))
            throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          const index = positions.get(id) ?? -1;
          const position = index < 0 ? next++ : index;
          while (result.length <= position) result.push({});
          result[position] = structuredClone(entry);
        }
        // A positional rename or truncation removes a v4 identity. The
        // v5 projection cannot remove it from stock. Compare the full replay
        // so a rule moved to another index is still accounted for.
        const original = lookup(review.baseSolr, path.slice(1));
        if (original !== undefined) {
          if (!Array.isArray(original)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          for (const [, entry] of rules(original)) {
            const id = identity(entry);
            // No v5 deletion directive is needed for a lossless superset.
            if (replacement && !isEqual(seen.get(id), entry)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
            if (positions.has(id) && !seen.has(id)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          }
        }
        return result;
      }
      return structuredClone(target);
    }
    if (!object(patch)) return target;
    const result = dictionary();
    for (const [id, child] of Object.entries(patch)) {
      const parts = [...path, id];
      result[id] = registries.has(key) ? structuredClone(lookup(review.effective, parts)) : project(child, parts);
    }
    return result;
  }
  const targets = dictionary();
  for (const [key, patch] of Object.entries(review.owned))
    if (key !== 'form' && key !== 'forms') targets[key] = project(patch, [key]);
  // Branding sends the configured content type with the corresponding file.
  // v5 changed the default logo from PNG to SVG, so neither half can fall back.
  const assets = targets.static_assets;
  if (object(assets)) {
    for (const pair of [['logoName', 'imageType'], ['faviconName', 'faviconType']]) {
      if (!pair.some(key => Object.hasOwn(assets, key))) continue;
      for (const key of pair) {
        const value = lookup(review.effective, ['static_assets', key]);
        if (typeof value !== 'string' || !value.trim()) throw new Blocked('STATIC_ASSET_REVIEW static_assets.' + key);
        assets[key] = value;
      }
    }
  }
  return targets;
}
