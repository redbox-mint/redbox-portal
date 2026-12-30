'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const packageRoot = path.resolve(__dirname, '..');
const target = process.argv[2];
if (!['dist-test', 'dist-scripts'].includes(target)) throw new Error('Expected dist-test or dist-scripts');
const output = path.join(packageRoot, target, 'redbox-core');
execFileSync(
  process.execPath,
  [
    path.resolve(packageRoot, '../../support/documentation/form-config-schema.cjs'),
    path.join(output, 'src/forms/form-config.schema.json'),
    '--compact',
  ],
  { stdio: 'inherit' }
);

fs.copyFileSync(path.join(packageRoot, 'logfmt-transport.cjs'), path.join(output, 'logfmt-transport.cjs'));
for (const folder of ['generated', 'storage-generated']) {
  const contract = path.join('src/persistence/prisma', folder, 'contract.json');
  fs.mkdirSync(path.dirname(path.join(output, contract)), { recursive: true });
  fs.copyFileSync(path.join(packageRoot, contract), path.join(output, contract));
}

// Keep explicit imports of the production build on the same module instances
// as the installed workspace package.
if (target === 'dist-test') {
  const link = path.join(output, 'dist');
  if (!fs.lstatSync(link, { throwIfNoEntry: false })) fs.symlinkSync('../../dist', link, 'junction');

  const evidence = 'support/specs/fastify-migration/evidence';
  const source = path.resolve(packageRoot, '../..', evidence);
  const destination = path.join(packageRoot, target, evidence);
  fs.mkdirSync(destination, { recursive: true });
  for (const file of [
    'FM-002.inventory.json',
    'reconciliation-core.cjs',
    'reconcile-FM-028.cjs',
    'reconcile-FM-030.cjs',
    'reconcile-FM-031.cjs',
  ]) {
    fs.copyFileSync(path.join(source, file), path.join(destination, file));
  }
}
