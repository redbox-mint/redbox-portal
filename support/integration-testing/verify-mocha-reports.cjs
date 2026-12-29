'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SaxesParser } = require('saxes');
const xml = '.tmp/junit/backend-mocha/backend-mocha.xml';
const coverage = path.join(process.env.RBPORTAL_COVERAGE_DIR || '/tmp/coverage/mocha', 'lcov.info');
function read(file) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1 && stat.size > 0, file);
  return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
}
function number(s) {
  assert(/^(0|[1-9]\d*)$/.test(s) && Number.isSafeInteger(Number(s)), 'Invalid count');
  return Number(s);
}
function checkXml(text) {
  const parser = new SaxesParser({ xmlns: true });
  let duration;
  let depth = 0, tests = 0, skipped = 0, total, pending, skip;
  parser.on('doctype', () => assert.fail('No DTD in Mocha output'));
  parser.on('error', error => { throw error; });
  parser.on('opentag', tag => {
    assert(!tag.uri);
    const attr = key => tag.attributes[key]?.value;
    if (depth === 0) {
      assert.equal(tag.name, 'testsuite');
      assert.equal(attr('name'), 'Mocha Tests');
      total = number(attr('tests'));
      pending = number(attr('skipped'));
      assert.equal(number(attr('failures')), 0);
      assert.equal(number(attr('errors')), 0);
    } else if (depth === 1) {
      assert.equal(tag.name, 'testcase');
      assert(attr('name')?.trim() && attr('classname')?.trim());
      duration = attr('time');
      assert(!attr('status') && !attr('result'));
      tests++;
      skip = false;
    } else {
      assert(depth === 2 && tag.name === 'skipped' && !skip);
      skip = true;
      skipped++;
    }
    depth++;
  });
  parser.on('closetag', () => {
    if (depth === 2 && !skip) assert(/^\d+(?:\.\d+)?$/.test(duration));
    depth--;
  });
  for (const event of ['text', 'cdata']) parser.on(event, value => assert(!value.trim()));
  parser.write(text).close();
  assert(depth === 0 && tests === total && skipped === pending && tests > skipped, 'No passing Mocha case or inconsistent counts');
}
function checkLcov(text) {
  let current, title = false, covered = 0;
  const files = new Set();
  for (const line of text.replace(/\r\n/g, '\n').trimEnd().split('\n')) {
    if (line === 'TN:') { assert(!current && !title); title = true; continue; }
    if (line.startsWith('SF:')) {
      const name = line.slice(3);
      assert(!current && /\.[cm]?[jt]sx?$/i.test(name) && name.trim() && !files.has(name) && !name.includes('\0'));
      files.add(name);
      title = false;
      current = { lines: new Map(), totals: {}, functions: 0, hits: 0, branches: 0, taken: 0 };
      continue;
    }
    assert(current, 'Missing LCOV source');
    const { lines, totals } = current;
    if (line === 'end_of_record') {
      assert.equal(totals.LF, lines.size);
      assert.equal(totals.LH, [...lines.values()].filter(n => n > 0).length);
      assert.equal(totals.FNF, current.functions);
      assert.equal(totals.FNF, current.details || 0);
      assert.equal(totals.FNH, current.hits);
      assert.equal(totals.BRF, current.branches);
      assert.equal(totals.BRH, current.taken);
      covered += totals.LH;
      current = undefined;
      continue;
    }
    const split = line.indexOf(':');
    const key = line.slice(0, split), value = line.slice(split + 1);
    if (['LF','LH','FNF','FNH','BRF','BRH'].includes(key)) {
      assert(!Object.hasOwn(totals, key));
      totals[key] = number(value);
    } else if (key === 'DA') {
      const [n, count, ...rest] = value.split(',');
      const id = number(n);
      assert(id > 0 && !lines.has(id) && !rest.length);
      lines.set(id, number(count));
    } else if (key === 'BRDA') {
      const fields = value.split(',');
      assert(fields.length === 4 && number(fields[0]) > 0);
      number(fields[1]); number(fields[2]);
      current.branches++;
      if (fields[3] !== '-' && number(fields[3]) > 0) current.taken++;
    } else {
      assert(['FN','FNDA'].includes(key) && /^\d+,.+/.test(value));
      const count = number(value.split(',')[0]);
      if (key === 'FN') { assert(count > 0); current.functions++; }
      else { current.details = (current.details || 0) + 1; if (count > 0) current.hits++; }
    }
  }
  assert(!current && !title && files.size && covered > 0, 'Incomplete or empty LCOV');
}
const config = require(path.resolve('test/integration/.mocharc.js'));
assert.equal(config.reporter, 'xunit');
assert.equal(config['reporter-option'], 'output=./' + xml);
if (process.argv[2] === 'verify') {
  checkXml(read(xml));
  checkLcov(read(coverage));
} else assert.equal(process.argv[2], 'preflight');
