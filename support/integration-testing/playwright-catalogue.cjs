'use strict';
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const { createPlaywrightScenarios } = require('../../packages/redbox-hook-dev/dist/playwright/catalogue.js');
const { namesForScenario } = require('../../packages/redbox-hook-dev/dist/playwright/builders.js');
module.exports = { root, scenarios: createPlaywrightScenarios(), namesForScenario };
