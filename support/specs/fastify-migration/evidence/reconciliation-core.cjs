'use strict';

const path = require('node:path');

const location = path.resolve(__dirname, '../../../..');
// The test build copies these fixtures alongside the compiled core source so
// identity comparisons in the tests use the same declarations as the fixture.
const isTestBuild = path.basename(location) === 'dist-test';
const root = isTestBuild ? path.resolve(location, '../../..') : location;
const coreBuild = isTestBuild
  ? path.join(location, 'redbox-core/src')
  : path.join(root, 'packages/redbox-core/dist');

const loadCore = file => require(path.join(coreBuild, file + '.js'));

module.exports = { root, loadCore };
