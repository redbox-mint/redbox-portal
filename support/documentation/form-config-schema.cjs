'use strict';

const { resolve } = require('node:path');
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const { createGenerator } = require('ts-json-schema-generator');

const root = resolve(__dirname, '../..');
const schema = createGenerator({
  path: resolve(root, 'packages/sails-ng-common/src/**/*.{ts,cts,mts}'),
  tsconfig: resolve(root, 'packages/sails-ng-common/tsconfig.json'),
  type: 'FormConfig',
  expose: 'none',
}).createSchema('FormConfig');
const output = resolve(process.argv[2]);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(schema, null, process.argv.includes('--compact') ? undefined : 2) + '\n');
