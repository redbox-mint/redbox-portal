'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolve } = require('node:path');
const { failureLocations } = require('../../support/integration-testing/core-failures.cjs');

test('Core diagnostics expose only known test locations and case numbers', () => {
  const file = 'test/services/example.test.ts';
  const xml = `<testsuite>
    <testcase file="${resolve(file)}"/>
    <testcase file="${resolve(file)}" name="private title">
      <failure>private diff &amp; data
        at Context.test (${file}:34:17)
      </failure>
    </testcase>
    <testcase file="/private/unknown.test.ts"><error>private message</error></testcase>
    <testcase file="${file}"><failure>private message</failure></testcase>
  </testsuite>`;
  assert.deepEqual(failureLocations(xml, new Set([file])), [
    file + ':34 (case 2)', 'hook or unknown test file', file + ' (case 3)',
  ]);
});

test('Core diagnostics reject malformed reports and DTDs', () => {
  assert.throws(() => failureLocations('<testsuite>', new Set()));
  assert.throws(() => failureLocations('<!DOCTYPE testsuite><testsuite/>', new Set()));
});
