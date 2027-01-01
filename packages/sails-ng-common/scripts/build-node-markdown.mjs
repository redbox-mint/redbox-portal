import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';

// Both Node builds use a synchronous, demand-loaded copy of Marked.
await build({
  entryPoints: ['marked'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/node/marked-parser.cjs',
});
await mkdir('dist/src', { recursive: true });
await copyFile('dist/node/marked-parser.cjs', 'dist/src/marked-parser.cjs');
const commonJsBoundary = '{"type":"commonjs"}\n';
await writeFile('dist/src/package.json', commonJsBoundary);
if (existsSync('dist/test')) await writeFile('dist/test/package.json', commonJsBoundary);
