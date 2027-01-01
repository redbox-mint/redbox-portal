'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const shared = require('@researchdatabox/sails-ng-common');

test('the Node helpers read the CommonJS Luxon settings and Lodash methods', () => {
  const luxon = require('luxon');
  const lodash = require('lodash');
  const zone = luxon.Settings.defaultZone;
  const get = lodash.get;
  try {
    luxon.Settings.defaultZone = 'Australia/Brisbane';
    lodash.get = () => 'configured lodash';
    assert.equal(shared.handlebarsHelperDefinitions.formatDate('2026-11-01T00:00:00Z', 'HH:mm ZZZ'), '10:00 +1000');
    assert.equal(shared.handlebarsHelperDefinitions.get({}, 'path'), 'configured lodash');
  } finally {
    luxon.Settings.defaultZone = zone;
    lodash.get = get;
  }
});

test('the generated classes and factories share the configured CommonJS Axios adapter', async () => {
  const axios = require('axios');
  const {
    RaidApi,
    RaidApiFactory,
    Configuration: RaidConfig,
  } = await import('@researchdatabox/raido-openapi-generated-node');
  const {
    ResourcesApi,
    ResourcesApiFactory,
    Configuration: RvaConfig,
  } = await import('@researchdatabox/rva-registry-openapi-generated-node');
  assert.equal(require('@researchdatabox/raido-openapi-generated-node/dist/api').RaidApi, RaidApi);
  assert.equal(
    (await import('@researchdatabox/rva-registry-openapi-generated-node/dist/api.js')).ResourcesApi,
    ResourcesApi
  );
  const raid = new RaidConfig({ basePath: 'offline-probe://raid.invalid' });
  const rva = new RvaConfig({ basePath: 'offline-probe://rva.invalid' });
  const adapter = axios.defaults.adapter;
  const calls = [];
  try {
    axios.defaults.adapter = async config => {
      calls.push(config.url);
      return { config, data: { intercepted: true }, status: 200, statusText: 'OK', headers: {} };
    };
    const results = await Promise.all([
      new RaidApi(raid).findRaidByName('10.1234', 'fixture'),
      RaidApiFactory(raid).findRaidByName('10.1234', 'fixture'),
      new ResourcesApi(rva).getVocabularies(),
      ResourcesApiFactory(rva).getVocabularies(),
    ]);
    assert.equal(calls.filter(url => url.startsWith('offline-probe://raid.invalid/')).length, 2);
    assert.equal(calls.filter(url => url.startsWith('offline-probe://rva.invalid/')).length, 2);
    for (const result of results) assert.deepEqual(result.data, { intercepted: true });
  } finally {
    axios.defaults.adapter = adapter;
  }
});

test('Node imports and requires the same Handlebars, JSONata and JSON pointer modules', async () => {
  for (const name of ['handlebars', 'jsonata', '@jsonjoy.com/json-pointer']) {
    assert.equal((await import(name)).default, require(name), name);
  }
  const compiler = require('handlebars');
  const helper = () => 'from CommonJS';
  compiler.registerHelper('packedLeafIdentity', helper);
  try {
    assert.equal(shared.handlebarsInstance().helpers.packedLeafIdentity, helper);
    assert.equal(shared.handlebarsCompile('{{packedLeafIdentity}}')({}), 'from CommonJS');
  } finally {
    compiler.unregisterHelper('packedLeafIdentity');
    shared.handlebarsInstance().unregisterHelper('packedLeafIdentity');
  }
});
