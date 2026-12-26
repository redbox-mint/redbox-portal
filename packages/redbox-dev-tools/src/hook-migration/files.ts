import { z } from 'zod';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const sha256Digest = z.string().regex(/^[a-f0-9]{64}$/);
export const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

export function safePath(input: string) {
  const absolute = path.resolve(input);
  for (let current = absolute; ; current = path.dirname(current)) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Symlink path rejected');
    if (current === path.dirname(current)) break;
  }
  return absolute;
}

export function separate(...roots: string[]) {
  const keys = roots.map(root => root.normalize('NFC').toLowerCase());
  if (keys.some((key, i) => keys.some((other, j) => {
    const relative = path.relative(other, key);
    return i !== j && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  }))) {
    throw Error('Migration paths must not overlap');
  }
}

export function initDirectory(directory?: string, force?: boolean) {
  if (directory === undefined) return process.cwd();
  if (force) throw Error('Cannot use --force with --directory');
  const root = safePath(directory);
  if (fs.existsSync(root)) for (const name of fs.readdirSync(root)) {
    const stat = fs.lstatSync(path.join(root, name));
    if (name !== '.git' || !(stat.isDirectory() || stat.isFile())) throw Error('Expected empty directory or Git worktree');
  }
  return root;
}

export interface Input {
  file: string;
  hash?: string;
  mode?: number;
  excluded?: string;
}

export function inventory(root: string, privateStarters = new Set<string>()) {
  const inputs: Input[] = [];
  const seen = new Set<string>();
  function walk(dir: string) {
    for (const name of fs.readdirSync(path.join(root, dir)).sort()) {
      const file = path.posix.join(dir, name);
      const key = file.normalize('NFC').toLowerCase();
      if (seen.has(key)) throw Error('Case or Unicode filename collision');
      seen.add(key);
      const absolute = path.join(root, file);
      const stat = fs.lstatSync(absolute);
      if (['.git', 'node_modules', 'dist', 'build', 'coverage', '.cache', '.tmp'].includes(name)) {
        inputs.push({ file, excluded: 'metadata, dependencies or generated output' });
      } else if (/^(\.env($|\.)|\.npmrc$|.*\.(pem|key|p12)$)/i.test(name)) {
        const fingerprint = privateStarters.has(file) && stat.isFile() ? hash(fs.readFileSync(absolute)) : undefined;
        inputs.push({ file, excluded: 'private input', ...(fingerprint ? { hash: fingerprint } : {}) });
      } else if (stat.isDirectory()) walk(file);
      else if (!stat.isFile()) inputs.push({ file, excluded: 'symlink or special file' });
      else inputs.push({ file, hash: hash(fs.readFileSync(absolute)), mode: stat.mode & 0o777 });
    }
  }
  walk('');
  return inputs;
}

export function readJson(file: string) {
  try { return JSON.parse(fs.readFileSync(safePath(file), 'utf8')); }
  catch { throw Error('Missing or invalid JSON input: ' + path.basename(file)); }
}

export function publish(out: string, reports: Record<string, string>) {
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  for (const name of Object.keys(reports)) {
    const stat = fs.lstatSync(safePath(path.join(out, name)), { throwIfNoEntry: false });
    if (name === 'live-inventory.js' && stat?.isFile() && fs.readFileSync(path.join(out, name), 'utf8') !== reports[name]) throw Error('Edited inventory script. Preserve it before re-planning.');
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Unsafe report destination');
  }
  for (const [name, contents] of Object.entries(reports)) {
    const temp = path.join(out, randomUUID() + '.tmp');
    fs.writeFileSync(temp, contents, { flag: 'wx', mode: 0o600 });
    try { fs.renameSync(temp, path.join(out, name)); }
    finally { fs.rmSync(temp, { force: true }); }
  }
}
