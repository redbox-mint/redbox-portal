const { spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { dirname, join } = require('node:path');

const root = join(__dirname, '..');
const committed = join(root, 'src/generated');
const artifacts = ['contract.json', 'contract.d.ts'];
const mode = process.argv[2];
if (!['generate', 'check', 'copy'].includes(mode)) throw new Error('Usage: contract.cjs generate|check|copy');

if (mode === 'copy') {
  const destination = join(root, 'dist/generated');
  mkdirSync(destination, { recursive: true });
  for (const file of artifacts) copyFileSync(join(committed, file), join(destination, file));
} else {
  const temporary = mkdtempSync(join(root, '.prisma-contract-'));
  try {
    const prisma = require.resolve('prisma/package.json');
    const cli = join(dirname(prisma), require(prisma).bin.prisma);
    const result = spawnSync(process.execPath, [cli, 'contract', 'emit', '--output-path', temporary], {
      cwd: root,
      env: { ...process.env, DO_NOT_TRACK: '1' },
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('PostgreSQL Prisma contract generation failed.');
    if (mode === 'generate') mkdirSync(committed, { recursive: true });
    for (const file of artifacts) {
      const emitted = join(temporary, file);
      const tracked = join(committed, file);
      if (mode === 'generate') copyFileSync(emitted, tracked);
      else if (!readFileSync(emitted).equals(readFileSync(tracked))) {
        throw new Error('Stale PostgreSQL contract. Run npm run generate --workspace packages/redbox-prisma-postgres.');
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
