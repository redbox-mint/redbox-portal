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
  // Use the same grammar as the live matcher, including nested optionals.
  // Keep wildcard tails distinct from named segments when expanding the AST.
  const expand = (nodes: Node[]): string[] => {
    let paths = [''];
    for (const node of nodes) {
      const values =
        node.tag === 'optional'
          ? ['', ...expand(node.value)]
          : [node.tag === 'static' ? node.value : node.tag === 'wildcard' ? ':tail' : ':probe'];
      if (paths.length * values.length > 256) throw Error('Review complex portal path rule');
      paths = paths.flatMap(prefix => values.map(value => prefix + value));
    }
    return paths;
  };
  try {
    const matcher = new UrlPattern(path);
    return expand(Reflect.get(matcher, 'ast')).map(value => {
      const parts = value
        .replace(/^\//, '')
        .split('/')
        .map(part => (part === ':probe' || part === ':tail' ? part : part.replace(/:(probe|tail)/g, 'probe')));
      return { parts, wildcard: parts.at(-1) === ':tail' };
    });
  } catch {
    sails.log.warn('Custom path requires manual access review.');
    return [];
  }
}

// Partition overlapping routes at each literal segment, plus a fresh value
// for parameters and wildcard tails. A single example per pattern misses
// grants on more specific descendants.
export function probes(patterns: RoutePattern[], brandName?: string) {
  const paths = new Set<string>();
  const deepest = patterns.reduce((max, pattern) => Math.max(max, pattern.parts.length), 0);
  if (deepest > 64) throw Error('Path matrix too large');
  const variants = ['party.v1', 'with-hyphen', 'a%2Fb', 'a%2Eb', '', 'a+b'];
  let visited = 0;
  function boundary(prefix: string[]) {
    const base = '/' + prefix.join('/');
    paths.add(base);
    // The offline v4 comparison implements its own restricted grammar.
    if (brandName === undefined) return;
    for (let i = 2; i < prefix.length; i++) {
      if (!prefix[i].startsWith('probe')) continue;
      for (const value of variants) {
        const alternate = prefix.slice();
        alternate[i] = value;
        paths.add('/' + alternate.join('/'));
      }
    }
    paths.add(base + '/probe');
    paths.add(base + '/probe'.repeat(Math.max(3, deepest + 1 - prefix.length)));
    for (const value of variants) {
      paths.add(base + '/' + value);
      paths.add(base + '/' + value + '/probe');
    }
  }
  function walk(prefix: string[], candidates: RoutePattern[]) {
    if (++visited > 4096) throw Error('Path matrix too large');
    const depth = prefix.length;
    const literals = new Set<string>();
    let parameter = false;
    let tail = false;
    let terminal = false;
    for (const { parts, wildcard } of candidates) {
      const part = parts[depth];
      if (part === undefined) {
        terminal = true;
        if (wildcard) tail = true;
      } else if (part.startsWith(':')) parameter = true;
      else literals.add(part);
    }
    if (terminal) boundary(prefix);
    if (parameter || tail) {
      let sample = 'probe';
      while (literals.has(sample)) sample += 'x';
      paths.add('/' + [...prefix, sample].join('/'));
      if (parameter) literals.add(sample);
    }
    for (const value of literals) {
      const next = candidates.filter(({ parts, wildcard }) => {
        const part = parts[depth];
        return (
          (wildcard && depth >= parts.length) || part?.startsWith(':') || part?.toLowerCase() === value.toLowerCase()
        );
      });
      // Recurse only along finite edges. Tail-only continuations are covered
      // by boundary(), including paths longer than every finite candidate.
      walk([...prefix, value], next);
    }
  }
  if (brandName === undefined) {
    walk([], patterns);
  } else {
    // The router has already selected this brand. Only vary the portal and
    // descendant segments, including literal overrides under this brand.
    if (!brandName || brandName.includes('/')) throw Error('Cannot probe an invalid brand segment.');
    const brand = brandName.toLowerCase();
    walk(
      [brand],
      patterns.filter(({ parts }) => parts[0]?.startsWith(':') || parts[0]?.toLowerCase() === brand)
    );
  }
  return paths;
}
