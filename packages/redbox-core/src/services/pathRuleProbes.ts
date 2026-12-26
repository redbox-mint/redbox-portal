import UrlPattern from 'url-pattern';

type RoutePattern = { parts: string[]; wildcard: boolean };

export function routePattern(path: string): RoutePattern {
  // A mandatory tail needs at least one segment after normalization.
  if (path.endsWith('/*')) {
    const base = routePattern(path.slice(0, -2));
    return { parts: [...base.parts, ':tail'], wildcard: true };
  }
  if (!/^\/(?:[\w.-]+|:[a-zA-Z0-9]+)(?:\/(?:[\w.-]+|:[a-zA-Z0-9]+))*(?:\(\/\*\))?$/.test(path))
    throw Error('Unsupported path rule');
  const wildcard = path.endsWith('(/*)');
  const parts = (wildcard ? path.slice(0, -4) : path).slice(1).split('/');
  return { parts, wildcard };
}

// Persisted rules support the complete url-pattern grammar. Use the matcher's
// parsed tree for embedded parameters, escapes and nested optional groups.
type Node = { tag: 'optional'; value: Node[] } | { tag: 'static' | 'named' | 'wildcard'; value: string };
export function runtimePatterns(path: string): RoutePattern[] {
  try {
    return [routePattern(path)];
  } catch {
    const expand = (nodes: Node[]): string[] => {
      let paths = [''];
      for (const node of nodes) {
        const values =
          node.tag === 'optional' ? ['', ...expand(node.value)] : [node.tag === 'static' ? node.value : ':probe'];
        if (paths.length * values.length > 256) throw Error('Review complex portal path rule');
        paths = paths.flatMap(prefix => values.map(value => prefix + value));
      }
      return paths;
    };
    try {
      const matcher = new UrlPattern(path);
      return expand(Reflect.get(matcher, 'ast')).map(value => ({
        parts: value
          .replace(/^\//, '')
          .split('/')
          .map(part => (part === ':probe' ? part : part.replaceAll(':probe', 'probe'))),
        wildcard: false,
      }));
    } catch {
      sails.log.warn('Custom path requires manual access review.');
      return [];
    }
  }
}

// Partition overlapping routes at each literal segment, plus a fresh value
// for parameters and wildcard tails. A single example per pattern misses
// grants on more specific descendants.
export function probes(patterns: RoutePattern[], brandName?: string) {
  const paths = new Set<string>();
  let visited = 0;
  function walk(prefix: string[], candidates: RoutePattern[]) {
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
  if (brandName === undefined) {
    walk([], patterns);
  } else {
    // The router has already selected this brand. Only vary the portal and
    // descendant segments, including literal overrides under this brand.
    if (!brandName || brandName.includes('/')) throw Error('Cannot probe an invalid brand segment.');
    const brand = brandName.toLowerCase();
    walk([brand], patterns.filter(({ parts }) => parts[0]?.startsWith(':') || parts[0]?.toLowerCase() === brand));
  }
  return paths;
}
