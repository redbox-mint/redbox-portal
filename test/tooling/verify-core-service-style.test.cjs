const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const verifier = path.resolve(__dirname, '../../scripts/verify-core-service-style.cjs');

void test('allows existing core service declarations and rejects additional declarations', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-core-service-style-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const src = path.join(cwd, 'packages/redbox-core/src');
  const oldFile = path.join(src, 'services/CacheService.ts');
  fs.mkdirSync(path.dirname(oldFile), { recursive: true });
  fs.writeFileSync(path.join(src, 'CoreService.ts'), 'export namespace Services.Core { export class Service {} }');
  const legacy = `export namespace Services {
    export class Cache extends services.Core.Service {}
  }\n`;
  fs.writeFileSync(oldFile, "import { Services as services } from '../CoreService.js';\n" + legacy);
  fs.writeFileSync(path.join(src, 'plain.ts'), '// namespace Services\nexport class Plain implements CoreService {}');

  const run = () => spawnSync(process.execPath, [verifier], { cwd, encoding: 'utf8', timeout: 30_000 });
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);

  fs.appendFileSync(oldFile, legacy);
  fs.writeFileSync(
    path.join(src, 'new.mts'),
    'export namespace Services.Core {}\nexport class Other extends CoreService {}'
  );
  fs.writeFileSync(
    path.join(src, 'alias.mts'),
    "import { Services as Legacy } from './CoreService.js';\nconst Parent = Legacy.Core.Service;\nexport class Indirect extends Parent {}"
  );
  const invalid = run();
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /new\.mts:1:.*namespace Services/);
  assert.match(invalid.stderr, /new\.mts:2:.*extends CoreService/);
  assert.match(invalid.stderr, /alias\.mts:3:.*extends CoreService/);
  assert.match(invalid.stderr, /CacheService\.ts:5:.*namespace Services/);
  assert.match(invalid.stderr, /CacheService\.ts:6:.*extends CoreService/);
});
