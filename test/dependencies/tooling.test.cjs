const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const root = createRequire(path.resolve('package.json'));
const angular = createRequire(path.resolve('angular/package.json'));
const core = createRequire(path.resolve('packages/redbox-core/package.json'));
const tools = createRequire(path.resolve('packages/redbox-dev-tools/package.json'));

void test('webpack and Mocha serializers preserve dates, regular expressions and Unicode text', () => {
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

void test('core YAML readers preserve aliases and ordered lists', () => {
  const contents = 'defaults: &fields [title, author]\ncolumns: *fields\n';
  for (const parse of [core('yaml').parse, core('js-yaml').load]) {
    const data = parse(contents);
    assert.deepEqual(data.columns, ['title', 'author']);
    assert.deepEqual(data.defaults, data.columns);
  }
});

void test('the CSS optimiser preserves the SVG view box and path', () => {
  const postcss = createRequire(tools.resolve('postcss-svgo'));
  const { optimize } = postcss('svgo');
  const { data } = optimize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M0 0L10 10"/></svg>');
  assert.match(data, /viewBox="0 0 20 20"/);
  assert.match(data, /<path d="/);
});

for (const [name, consumer] of Object.entries({ portal: root, core })) {
  void test(`${name}: ExcelJS can stream a workbook through unzipper`, async () => {
    const { Readable } = require('node:stream');
    const ExcelJS = consumer('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Records').addRow(['Title', 'Identifier']);
    const input = Readable.from([await workbook.xlsx.writeBuffer()]);
    const rows = [];
    for await (const sheet of new ExcelJS.stream.xlsx.WorkbookReader(input)) {
      for await (const row of sheet) rows.push(row.values.slice(1));
    }
    assert.deepEqual(rows, [['Title', 'Identifier']]);
  });
}

void test('Angular critical CSS keeps matching selectors and drops unused rules', async () => {
  const Beasties = angular('beasties');
  const processor = new Beasties({ logLevel: 'silent' });
  const result = await processor.process(
    '<html><head><style>main > .title {color:blue} .unused {color:red}</style></head>' +
      '<body><main><h1 class="title">Record</h1></main></body></html>'
  );
  assert.match(result, /color:\s*blue/);
  assert.doesNotMatch(result, /\.unused/);
});
