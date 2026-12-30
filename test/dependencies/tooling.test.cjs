const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const root = createRequire(path.resolve('package.json'));
const core = createRequire(path.resolve('packages/redbox-core/package.json'));
const tools = createRequire(path.resolve('packages/redbox-dev-tools/package.json'));

test('webpack and Mocha serializers preserve dates, regular expressions and Unicode text', () => {
  for (const client of [
    root,
    createRequire(tools.resolve('copy-webpack-plugin')),
    createRequire(tools.resolve('css-minimizer-webpack-plugin')),
    createRequire(core.resolve('mocha')),
  ]) {
    const serialize = client('serialize-javascript');
    const value = { date: new Date('2025-01-01T00:00:00Z'), match: /^records\//i, label: 'München & Brisbane' };
    const result = require('node:vm').runInNewContext('(' + serialize(value) + ')');
    assert.equal(result.date.toISOString(), value.date.toISOString());
    assert.ok(result.match.test('Records/1'));
    assert.equal(result.label, value.label);
  }
});

test('core YAML readers preserve aliases and ordered lists', () => {
  const contents = 'defaults: &fields [title, author]\ncolumns: *fields\n';
  for (const parse of [core('yaml').parse, core('js-yaml').load]) {
    const data = parse(contents);
    assert.deepEqual(data.columns, ['title', 'author']);
    assert.deepEqual(data.defaults, data.columns);
  }
});

test('the CSS optimiser preserves the SVG view box and path', () => {
  const postcss = createRequire(tools.resolve('postcss-svgo'));
  const { optimize } = postcss('svgo');
  const { data } = optimize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M0 0L10 10"/></svg>');
  assert.match(data, /viewBox="0 0 20 20"/);
  assert.match(data, /<path d="/);
});
