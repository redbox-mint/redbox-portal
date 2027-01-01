// Bounded startup diagnostic for the compiled core. Run npm run compile:core first.
// The historical source comparison is in 717ed1b65d9781094ff7fac0210f973e23ba6f2b.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../../..');
const cwd = path.join(root, 'packages/redbox-core');
const probe = `
  const assert = require('node:assert/strict');
  const start = performance.now();
  require('./dist');
  const coreMs = performance.now() - start;
  const prismaModules = Object.keys(require.cache).filter(file => file.includes('/@prisma/orm-mongo/')).length;
  assert.equal(prismaModules, 0);
  assert.equal(Object.keys(require.cache).some(file => file.includes('/jsdom/')), false);
  assert.equal(Boolean(require.cache[require.resolve('effect')]), false);
  const html = require('./dist/utilities/TranslationHtml');
  assert.equal(html.sanitizeTranslationHtml('<p onclick="bad()">Hello</p>'), '<p>Hello</p>');
  assert.equal(globalThis.DOMPurify, undefined);
  assert.equal(html.sanitizeTranslationHtml('<p>Hello<script>bad()</script></p>'), '<p>Hello</p>');
  console.log('STARTUP_REVIEW ' + JSON.stringify({ coreMs, totalMs: performance.now() - start, prismaModules }));
`;
const runs = [];
for (let run = 0; run < 3; run++) {
  const start = performance.now();
  const stdout = execFileSync(process.execPath, ['-e', probe], { cwd, encoding: 'utf8', timeout: 60_000 });
  const line = stdout.split('\n').find(value => value.startsWith('STARTUP_REVIEW '));
  assert(line, stdout);
  runs.push({ wallMs: performance.now() - start, ...JSON.parse(line.slice(15)) });
}
console.log(JSON.stringify({ node: process.version, runs }, null, 2));
