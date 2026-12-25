import * as path from 'node:path';
import { readJson } from './files';

// Resolve only inventoried files. Never invoke Node's loader on hook code.
export function resolveLocal(files: Set<string>, file: string, ref: string, root?: string, manifests?: Set<string>) {
  const base = path.posix.join(path.posix.dirname(file), ref).replace(/\/$/, '');
  if (base === '..' || base.startsWith('../')) return;
  const first = (...names: string[]) => names.find(name => files.has(name));
  const asFile = (name: string) => first(name, name + '.js', name + '.json');
  const index = (name: string) => first(name + '/index.js', name + '/index.json');
  const direct = !ref.endsWith('/') && asFile(base);
  if (direct) return direct;

  const manifest = base + '/package.json';
  if (root && files.has(manifest)) {
    const pkg = readJson(path.join(root, manifest));
    if (pkg?.main) {
      if (typeof pkg.main !== 'string' || path.posix.isAbsolute(pkg.main)) return;
      const main = path.posix.join(base, pkg.main).replace(/\/$/, '');
      if (main === '..' || main.startsWith('../')) return;
      const target = asFile(main) ?? index(main);
      if (target) {
        manifests?.add(manifest);
        return target;
      }
    }
    manifests?.add(manifest);
  }
  // Preserve the audit scanner's TypeScript fallbacks after CommonJS candidates.
  const source = base.replace(/\.js$/, '') + '.ts';
  const code = /^(?:typescript|api)\//.test(file);
  if (code && !manifests && base.endsWith('.js')) {
    const candidate = first(source, 'typescript/' + source);
    if (candidate) return candidate;
  }
  const local = index(base) ?? first(base + '.ts', base + '.cjs', base + '.mjs', base + '/index.ts');
  if (local || !code || manifests || path.posix.extname(base) || !base.startsWith('api/')) return local;
  // v4 compiles typescript/api into api. Prefer every existing local candidate.
  return first(...(!ref.endsWith('/') ? ['typescript/' + source] : []), 'typescript/' + base + '/index.ts');
}
