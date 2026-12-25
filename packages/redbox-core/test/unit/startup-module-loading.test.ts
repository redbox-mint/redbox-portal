import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

describe('startup module loading', function () {
  it('loads core without a browser DOM or the full Effect barrel, then sanitizes on first use', function () {
    // Allow cold ts-node compilation and coverage instrumentation in the child.
    this.timeout(90000);
    const packagePath = path.resolve(__dirname, '../..');
    const result = spawnSync(
      process.execPath,
      [
        '--no-experimental-strip-types',
        '--require',
        'ts-node/register/transpile-only',
        '-e',
        `
        const assert = require('node:assert/strict');
        const assertPrivate = () => assert.equal(Object.hasOwn(globalThis, 'DOMPurify'), false);
        assertPrivate();
        const factory = require('dompurify');
        const entry = require.cache[require.resolve('dompurify')];
        let creations = 0;
        entry.exports = new Proxy(factory, {
          apply(target, receiver, args) {
            creations++;
            return Reflect.apply(target, receiver, args);
          },
        });
        const core = require('./src');
        assert.equal(Object.keys(require.cache).some(file => file.includes('/@prisma/orm-mongo/')), false);
        assert.equal(Object.keys(require.cache).some(file => file.includes('/jsdom/')), false);
        assert.equal(Boolean(require.cache[require.resolve('effect')]), false);
        assert.equal(Object.keys(require.cache).some(file => /\\/persistence\\/(migration|reference|configuration|progress|harvest|siem|figshare|vocabulary|branding|identity|storage)\\/(Prisma|physical|preflight|validation)/.test(file)), false);
        const html = require('./src/utilities/TranslationHtml');
        assertPrivate();
        assert.equal(creations, 0);
        assert.equal(Object.keys(require.cache).some(file => file.includes('/jsdom/')), false);
        assert.equal(html.sanitizeTranslationHtml('<p onclick="bad()">Hello</p>'), '<p>Hello</p>');
        assert.equal(creations, 1);
        assertPrivate();
        assert.equal(html.sanitizeTranslationHtml('<p onclick="bad()">Hello<script>bad()</script></p>'), '<p>Hello</p>');
        assert.equal(creations, 1);
        assertPrivate();
        entry.exports = factory;
      `,
      ],
      {
        cwd: packagePath,
        encoding: 'utf8',
        env: { ...process.env, TS_NODE_PROJECT: path.join(packagePath, 'test/tsconfig.json') },
        timeout: 60000,
      }
    );
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  });
});
