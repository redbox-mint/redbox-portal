import type { Report } from './discovery';
import { Config, lookup, visitValues } from './static-config';

// Registry IDs captured from v4.6.1 (575b56ce3), not v5 defaults. Absence
// from a keyed registry can establish hook ownership only for this release.
// No configuration values or permission defaults are reconstructed here.
const recordTypes = ['rdmp', 'dataRecord', 'dataPublication', 'existing-locations', 'consolidated', 'party'];
export const stockRegistries: Record<string, string[]> = {
  recordtype: recordTypes,
  workflow: recordTypes,
  dashboardtype: ['standard', 'workspace', 'consolidated'],
  dashboardview: [],
  workspacetype: ['existing-locations'],
  action: [],
  namedQuery: ['listRDMPRecords', 'listDRRecords', 'listDPRecords', 'listEmbargoedDPRecords',
    'listWorkspaceRecords', 'listDraftInactiveRDMPRecords', 'listUsers'],
  reports: ['rdmpRecords', 'dataRecords', 'dataPublications', 'embargoedDataPublications', 'workspaces', 'user'],
  'jsonld.contexts': ['default-1.0-draft', 'default-1.0-active', 'default-1.0-retired'],
  'vocab.queries': ['party', 'rdmp'],
  'vocab.external': ['geonames', 'geonamesCountries'],
  'vocab.services': [],
  'vocab.nonAnds': [],
};

// Run before replaying the hook. A complete-looking entry can inherit
// optional keys and the tail of the array. Inspect only the outer array
// because resolving it also supplies the original nested entries.
export function checkArrayOverlays(hook: Config, base: Config, version: string | undefined,
  replacements: string[][], report: Report) {
  const arrays: string[][] = [];
  const under = (keys: string[], parent: string[]) => parent.every((part, i) => keys[i] === part);
  visitValues(hook, (keys, value) => {
    if (!Array.isArray(value) || arrays.some(path => under(keys, path))) return;
    arrays.push(keys);
    // ConfigService always replaces fields. Explicit _dontMerge and _delete
    // directives are already held for manual review.
    if (replacements.some(path => under(keys, path))) return;
    if (Array.isArray(lookup(base, keys))) return;
    const registry = Object.keys(stockRegistries).find(name => under(keys, name.split('.')));
    if (registry) {
      const owner = keys.slice(0, registry.split('.').length + 1);
      const id = owner.at(-1)!;
      if (owner.length > registry.split('.').length && version === '4.6.1' &&
          !stockRegistries[registry].includes(id) && lookup(base, owner) === undefined) return;
      if (!value.length && lookup(base, owner) !== undefined) return;
    }
    report('config', 'MISSING_V4_ARRAY_BASE', 1, keys.join('.'), keys);
  });
}
