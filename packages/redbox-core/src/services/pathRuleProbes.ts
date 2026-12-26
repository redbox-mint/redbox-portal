type RoutePattern = { parts: string[]; wildcard: boolean };

export function routePattern(path: string): RoutePattern {
  if (!/^\/(?:[\w.-]+|:[a-zA-Z0-9]+)(?:\/(?:[\w.-]+|:[a-zA-Z0-9]+))*(?:\(\/\*\))?$/.test(path))
    throw Error('Unsupported path rule');
  const wildcard = path.endsWith('(/*)');
  const parts = (wildcard ? path.slice(0, -4) : path).slice(1).split('/');
  return { parts, wildcard };
}

// Partition overlapping routes at each literal segment, plus a fresh value
// for parameters and wildcard tails. A single example per pattern misses
// grants on more specific descendants.
export function probes(patterns: RoutePattern[]) {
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
  walk([], patterns);
  return paths;
}
