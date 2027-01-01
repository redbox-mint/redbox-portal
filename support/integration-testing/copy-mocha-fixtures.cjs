'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
for (const file of ['test/fastify.bootstrap.test.cjs', 'test/helpers/portalFixture.cjs']) {
  const output = path.join(root, '.tmp/integration-tests', file);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(path.join(root, file), output);
}
