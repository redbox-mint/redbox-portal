import type { Report } from './discovery';
import { arrayIndex, Config, object, Value } from './static-config';
import { stockArrays } from './stock-arrays';

const stockPaths = new Set(stockArrays.map(keys => JSON.stringify(keys)));

// Without a matching snapshot, a complete-looking entry can still inherit
// optional keys and the tail of the array. Stop at the outer array because
// resolving it supplies the original nested entries as well.
export function checkArrayOverlays(hook: Config, version: string | undefined,
  replacements: string[][], report: Report) {
  function walk(value: Value, keys: string[]) {
    const numericPatch = object(value) && Object.keys(value).some(arrayIndex) && stockPaths.has(JSON.stringify(keys));
    if (Array.isArray(value) || numericPatch) {
      // ConfigService replaces fields. Explicit replacement directives
      // are already held for review by the scanner.
      if (replacements.some(path => path.every((part, i) => keys[i] === part))) return;
      if (version === '4.6.1' && !stockPaths.has(JSON.stringify(keys))) return;
      report('config', 'MISSING_V4_ARRAY_BASE', 1, keys.join('.'), keys);
    } else if (object(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, [...keys, key]);
    }
  }
  walk(hook, []);
}
