import { firstValueFrom } from 'rxjs';
import type { Runtime } from './convert';

type Grant = { path: string; role: string; can_read?: boolean; can_update?: boolean; custom?: unknown };
type Brand = { name: string; id: string; css: string; roles: never[] };

// v4.6.1 used case-sensitive url-pattern matching. Limit offline comparison
// to literal segments, named parameters and the optional trailing wildcard.
function pattern(rule: Grant) {
  if (
    typeof rule.path !== 'string' ||
    !/^\/(?:[\w.-]+|:[a-zA-Z0-9]+)(?:\/(?:[\w.-]+|:[a-zA-Z0-9]+))*(?:\(\/\*\))?$/.test(rule.path) ||
    !rule.role ||
    rule.custom ||
    [rule.can_read, rule.can_update].some(flag => flag !== undefined && typeof flag !== 'boolean')
  )
    throw Error('Unsupported path rule');
  const wildcard = rule.path.endsWith('(/*)');
  const parts = (wildcard ? rule.path.slice(0, -4) : rule.path).slice(1).split('/');
  return { rule, parts, wildcard };
}
type Pattern = ReturnType<typeof pattern>;

// Partition overlapping routes at each literal segment, plus a fresh value
// for parameters and wildcard tails. A single example per pattern misses
// grants on more specific descendants.
function probes(patterns: Pattern[]) {
  const paths = new Set<string>();
  let visited = 0;
  function walk(prefix: string[], candidates: Pattern[]) {
    if (++visited > 4096 || prefix.length > 64) throw Error('Path matrix too large');
    const depth = prefix.length;
    const literals = new Set<string>();
    let any = false;
    for (const { parts, wildcard } of candidates) {
      const part = parts[depth];
      if (!part) {
        paths.add('/' + prefix.join('/'));
        if (wildcard) any = true;
      } else if (part.startsWith(':')) any = true;
      else literals.add(part);
    }
    if (any) {
      let sample = 'probe';
      while (literals.has(sample)) sample += 'x';
      paths.add('/' + [...prefix, sample].join('/'));
      literals.add(sample);
    }
    for (const value of literals)
      walk(
        [...prefix, value],
        candidates.filter(({ parts }) => {
          const part = parts[depth];
          return part?.startsWith(':') || part?.toLowerCase() === value.toLowerCase();
        })
      );
  }
  walk([], patterns);
  return paths;
}

export async function verifyPathRules(
  core: Runtime,
  baseline: Grant[],
  expected: Grant[],
  actual: Grant[],
  roles: string[],
  brand: Brand,
  install: (key: string, value: unknown) => void
) {
  const stock = baseline.map(pattern);
  const legacy = expected.map(pattern);
  const current = actual.map(pattern);
  if (!legacy.length || !roles.length || [...legacy, ...current].some(({ rule }) => !roles.includes(rule.role)))
    throw Error('Unknown role or empty policy');
  // An explicit replacement cannot silently discard protections for v5-only
  // endpoints. No matching rule can leave the endpoint unrestricted.
  const retained = new Set(actual.map(rule => rule.path));
  if (core.Config.auth.rules.some(rule => !retained.has(rule.path))) throw Error('Missing protected path');
  const rows = actual.map(rule => ({ ...rule, role: { id: rule.role }, branding: brand }));
  // Use the service's own pattern compiler and decision methods on populated
  // role/brand associations, without opening the PathRule datastore.
  const find = {
    populate() {
      return this;
    },
    exec(done: (error: null, rows: unknown) => void) {
      done(null, rows);
    },
  };
  install('PathRule', { find: () => find });
  const service = new core.PathRulesService.Services.PathRules();
  await firstValueFrom(service.loadRules());
  let conflict = false;
  for (const path of probes([...stock, ...legacy, ...current])) {
    const segments = path.slice(1).split('/');
    const matching = (patterns: Pattern[]) =>
      patterns.filter(
        ({ parts, wildcard }) =>
          (parts.length === segments.length || (wildcard && segments.length > parts.length)) &&
          parts.every((part, i) => part.startsWith(':') || part === segments[i])
      );
    const matches = matching(legacy);
    const before = matching(stock);
    if (!matches.length && !before.length) continue;
    if (!matches.length) throw Error('Removed protected path');
    const candidates = service.getRulesFromPath(path, brand);
    if (!candidates) throw Error('Unprotected path');
    for (const role of roles) {
      const grants = matches.filter(({ rule }) => rule.role === role);
      const write = grants.some(({ rule }) => rule.can_update === true);
      const read = write || grants.some(({ rule }) => rule.can_read === true);
      // Compare only hook-owned changes. A newly protected path changes
      // access for every role because v4 allows requests with no matching rule.
      if (before.length) {
        const original = before.filter(({ rule }) => rule.role === role);
        const wasWrite = original.some(({ rule }) => rule.can_update === true);
        const wasRead = wasWrite || original.some(({ rule }) => rule.can_read === true);
        if (read === wasRead && write === wasWrite) continue;
      }
      const user = [{ id: role }];
      const v5Read = service.canRead(candidates, user, brand.name);
      const v5Write = service.canWrite(candidates, user, brand.name);
      if (read !== v5Read || write !== v5Write) conflict = true;
    }
  }
  if (conflict) throw Error('Changed path access');
}
