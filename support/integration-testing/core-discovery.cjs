'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { globSync } = require('node:fs');

function expectedTestFiles() {
  const files = new Set(globSync('test/**/*.test.ts'));
  assert.equal(files.size, 662, 'Review changes to the Core discovery inventory');
  assert(files.delete('test/logger.test.ts')); // shared stub factory
  return files;
}

// Check the inventory before provisioning services as well as after the suite runs.
if (require.main === module) expectedTestFiles();

// Only absent optional external artifacts and the
// separately enforced isolated Prisma pass may be pending here.
const optional = new Map(Object.entries({
  "test/config/httpStaticAssetCache.test.ts": [
    "serves actual production build output with immutable bundle headers"
  ],
  "test/services/EmailTemplateCompatibility.test.ts": [
    "renders every SCU hook body and configured subject with hook-injected view data for both sources"
  ]
}));
const required = new Map(optional);
if (process.env.REDBOX_ANGULAR_BROWSER_OUTPUT) optional.delete('test/config/httpStaticAssetCache.test.ts');
if (process.env.SCU_EMAIL_REPO) optional.delete('test/services/EmailTemplateCompatibility.test.ts');
exports.mochaHooks = {
  afterAll() {
    const expected = expectedTestFiles();
    const prisma = 'test/integration/PrismaPersistence.test.ts';
    let isolated = 0;
    const seen = new Set();
    this.test.parent.eachTest(test => {
      const file = path.relative(process.cwd(), test.file);
      if (file === prisma && test.isPending()) {
        isolated++;
        return;
      }
      if (required.get(file)?.includes(test.title)) required.delete(file);
      if (test.isPending() && optional.get(file)?.includes(test.title)) return;
      assert.equal(test.state, 'passed', file);
      seen.add(file);
    });
    assert.equal(required.size, 0, 'Missing conditional fixture cases');
    assert(isolated > 0, 'Expected isolated Prisma cases');
    expected.delete(prisma);
    for (const file of expected) assert(seen.has(file), file);
  }
};
