import { Blocked } from './bootstrap';
import type { Review, Runtime } from './convert';
import { keyedRegistries } from './discovery';
import { Config, Value, dictionary, lookup, object } from './static-config';

const registries = new Set<string>([...keyedRegistries, 'record.customFields', 'agendaQueue.jobs']);
const schemaLists = new Set(['add-field', 'add-dynamic-field', 'add-field-type']);

// Select by hook ownership, read values from the v4 replay. A registry entry
// is one definition, even when the hook changed just one of its properties.
export function migrationTargets(review: Review, core: Runtime) {
  const defaults = core.Config as unknown as Config;
  function project(patch: Value, path: string[]): Value {
    const target = lookup(review.effective, path);
    const key = path.join('.');
    if (Array.isArray(patch)) {
      if (!Array.isArray(target)) throw new Blocked('ARRAY_REVIEW ' + key);
      if (key === 'agendaQueue.jobs') {
        const names = new Set<string>();
        for (const job of target) {
          const name = object(job) && typeof job.name === 'string' && job.name.trim();
          if (!name || names.has(name)) throw new Blocked('INVALID_JOB_NAME');
          names.add(name);
        }
        return structuredClone(target.slice(0, patch.length));
      }
      if (path[0] === 'solr' && path[3] === 'schema') {
        if (!schemaLists.has(path[4])) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
        const stock = lookup(defaults, path) ?? [];
        if (!Array.isArray(stock)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
        // The loader merges by index. Empty objects skip untouched v5
        // entries, including the ACL fields prepended since v4.
        const result: Config[] = [];
        let next = stock.length;
        const seen = new Set<string>();
        for (const [i, entry] of target.entries()) {
          if (!object(entry) || typeof entry.name !== 'string' || !entry.name || seen.has(entry.name))
            throw new Blocked('SOLR_SCHEMA_REVIEW ' + key);
          seen.add(entry.name);
          if (i >= patch.length) continue;
          const index = stock.findIndex(item => object(item) && item.name === entry.name);
          const position = index < 0 ? next++ : index;
          while (result.length <= position) result.push({});
          result[position] = structuredClone(entry);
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
  return targets;
}
