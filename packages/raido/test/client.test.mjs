import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import axios from 'axios';
import { Configuration, RaidApi } from '../dist/index.js';

test('the generated client shares its exports with CommonJS consumers', () => {
  const require = createRequire(import.meta.url);
  assert.equal(require('../dist/index.js').RaidApi, RaidApi);
});

test('reads a versioned RAiD using the configured endpoint and bearer token', async () => {
  const data = { identifier: { id: '10.1234/test' } };
  const http = axios.create({
    async adapter(config) {
      assert.equal(config.method, 'get');
      assert.equal(config.url, 'https://raid.example/raid/10.1234/test?version=3');
      assert.equal(config.headers.get('Authorization'), 'Bearer fixture');
      return { config, data, status: 200, statusText: 'OK', headers: {} };
    },
  });
  const config = new Configuration({ basePath: 'https://raid.example', accessToken: 'fixture' });
  const response = await new RaidApi(config, undefined, http).findRaidByName('10.1234', 'test', 3);
  assert.deepEqual(response.data, data);
});
