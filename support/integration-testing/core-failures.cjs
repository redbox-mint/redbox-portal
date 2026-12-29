'use strict';

const { globSync, readFileSync } = require('node:fs');
const { relative } = require('node:path');
const { SaxesParser } = require('saxes');

// XUnit titles, messages, diffs and stacks may contain request data. Report
// only known test paths, their case numbers and matching source line numbers.
function failureLocations(xml, files) {
  const parser = new SaxesParser();
  const counts = new Map();
  const locations = [];
  let file;
  let detail;
  parser.on('doctype', () => { throw new Error('Unexpected DTD'); });
  parser.on('opentag', tag => {
    if (tag.name === 'testcase') {
      const candidate = relative(process.cwd(), tag.attributes.file || '');
      file = files.has(candidate) ? candidate : undefined;
      counts.set(file, (counts.get(file) || 0) + 1);
    }
    if (tag.name === 'failure' || tag.name === 'error') detail = '';
  });
  parser.on('text', text => {
    if (detail !== undefined) detail += text;
  });
  parser.on('closetag', tag => {
    if (tag.name !== 'failure' && tag.name !== 'error') return;
    if (file) {
      const offset = detail.lastIndexOf(file + ':');
      const line = offset < 0 ? null : /^(\d{1,6}):\d+/.exec(detail.slice(offset + file.length + 1));
      locations.push(`${file}${line ? ':' + line[1] : ''} (case ${counts.get(file)})`);
    } else {
      locations.push('hook or unknown test file');
    }
    detail = undefined;
  });
  parser.write(xml).close();
  return locations;
}

if (require.main === module) {
  try {
    const files = new Set(globSync('test/**/*.test.ts'));
    const locations = failureLocations(readFileSync(process.argv[2], 'utf8'), files);
    console.error(`Core XUnit failures: ${locations.length}`);
    for (const location of locations.slice(0, 20)) console.error(location);
  } catch {
    console.error('Core XUnit report missing or unreadable.');
  }
}

module.exports = { failureLocations };
