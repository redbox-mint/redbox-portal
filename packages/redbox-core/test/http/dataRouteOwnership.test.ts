import { cancelExportJobRoute } from '../../src/api-routes/groups/export';
import { resetAppConfigRoute, testAuthorizedEmailRoute, testIntegrationConnectionRoute } from '../../src/api-routes/groups/appconfig';
import { configurationWriteRoutes } from '../../src/http/express/configurationWrites';
import { recordReadRoutes } from '../../src/http/express/recordReads';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { namedQueryEditorRoutes } from '../../src/api-routes/groups/named-query';
import { reportsApiRoutes, validateReportConfigRoute } from '../../src/api-routes/groups/reports';
import { harvestRunApiRoutes } from '../../src/api-routes/groups/harvest-runs';
import { mountQueryReadRoutes, queryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';
import { mountQueryWriteRoutes, queryWriteRoutes, type QueryWriteHttpInput } from '../../src/http/express/queryWrites';
import { httpRouteFixture } from '../helpers/httpRouteFixture';

const key = (route: { method: string; path: string }) => route.method + ' ' + route.path;
const concrete = (path: string) => path.replace(':branding', 'default').replace(':portal', 'portal').replace(/:\w+/g, 'example');

describe('query route ownership', () => {
  it('binds the registry reports once, preserving metadata and literal routes before parameter routes', () => {
    const routes = [...queryReadRoutes, ...queryWriteRoutes];
    assert.equal(new Set(routes.map(key)).size, routes.length);
    for (const route of reportsApiRoutes) {
      assert.deepEqual(routes.filter(candidate => key(candidate) === key(route)), [route]);
    }
    assert.equal(queryReadRoutes.length, 28);
    assert.equal(recordReadRoutes.length, 21);
    assert.equal(new Set(recordReadRoutes.map(key)).size, recordReadRoutes.length);
    assert(queryReadRoutes.indexOf(validateReportConfigRoute) < queryReadRoutes.findIndex(r => r.action === 'getConfig'));
    for (const route of harvestRunApiRoutes) assert(queryReadRoutes.includes(route));
  });

  it('does not bind session-only export or administration actions to REST handlers', () => {
    const keys = new Set([...configurationWriteRoutes, ...recordReadRoutes].map(key));
    for (const route of [cancelExportJobRoute, resetAppConfigRoute, testAuthorizedEmailRoute, testIntegrationConnectionRoute]) {
      assert.equal(keys.has(key(route)), false);
    }
  });

  it('leaves all editor operations to their own controller without invoking ordinary mutations', async () => {
    const mutation = sinon.stub().resolves();
    const audit = sinon.stub().resolves();
    const queries = { create: mutation, update: mutation, delete: mutation };
    const reports = { createConfig: mutation, updateConfig: mutation, deleteConfig: mutation };
    const f = await httpRouteFixture((router, input) => {
      mountQueryReadRoutes(router, { ...input, queries, reports } as unknown as QueryReadHttpInput);
      mountQueryWriteRoutes(router, { ...input, queries, reports, audit } as unknown as QueryWriteHttpInput);
    });
    try {
      assert.equal(namedQueryEditorRoutes.length, 12);
      for (const route of namedQueryEditorRoutes) {
        const method = route.method.toUpperCase();
        const response = await f.request(concrete(route.path), { method, body: method === 'POST' ? {} : undefined });
        assert.equal(response.status, 404, route.action);
      }
      assert.equal(mutation.callCount, 0);
      assert.equal(audit.callCount, 0);
    } finally {
      await f.close();
    }
  });

  it('dispatches statistics, run chunks and report validation to distinct operations', async () => {
    const harvest = {
      getStatistics: sinon.stub().resolves({}),
      getRun: sinon.stub(),
      runExists: sinon.stub().resolves(true),
      listRunChunks: sinon.stub().resolves({ total: 0, rows: [] }),
      listRunEvents: sinon.stub(),
    };
    const reports = { validateConfig: sinon.stub().resolves({ valid: true }), previewConfig: sinon.stub() };
    const f = await httpRouteFixture((router, input) =>
      mountQueryReadRoutes(router, { ...input, harvest, reports } as unknown as QueryReadHttpInput)
    );
    try {
      const path = (action: string) => concrete(harvestRunApiRoutes.find(r => r.action === action)!.path);
      assert.equal((await f.request(path('getStatistics'))).status, 200);
      assert.equal(harvest.getStatistics.firstCall.args[0].id, f.brand.id);
      assert.equal(harvest.getRun.callCount, 0);
      assert.equal((await f.request(path('listRunChunks') + '?page=2&pageSize=3')).status, 200);
      assert.equal(harvest.runExists.firstCall.args[1], 'example');
      assert.deepEqual(harvest.listRunChunks.firstCall.args[2], { page: 2, pageSize: 3 });
      harvest.runExists.resolves(false);
      assert.equal((await f.request(path('listRunChunks'))).status, 404);
      assert.equal(harvest.listRunChunks.callCount, 1);
      assert.equal(harvest.listRunEvents.callCount, 0);
      const response = await f.request(concrete(validateReportConfigRoute.path), { method: 'POST', body: {} });
      assert.equal(response.status, 200);
      assert.equal(reports.validateConfig.firstCall.args[0].id, f.brand.id);
      assert.equal(reports.validateConfig.firstCall.args[2].user.id, f.actor.id);
      assert.equal(reports.previewConfig.callCount, 0);
    } finally {
      await f.close();
    }
  });
});

describe('standalone data route imports', () => {
  for (const moduleName of ['configuration', 'configurationWrites', 'recordReads', 'recordTypes', 'queryReads', 'queryWrites', 'vocabularyAdministration', 'vocabularyIntegrations']) {
    it('loads without the application or compatibility controllers in a fresh process: ' + moduleName, function () {
    this.timeout(10_000);
    execFileSync(process.execPath, [
      '-e',
      String.raw`
      const assert = require('node:assert/strict');
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function(name, ...args) {
        if (name === 'sails' || name.startsWith('sails/')) throw Error('Sails load forbidden');
        const file = Module._resolveFilename(name, ...args).replaceAll('\\', '/');
        assert(!/\/redbox-core\/dist\/(?:(?:compat|controllers)\/|(?:index|CoreBase|CoreService|CoreController)\.js$)/.test(file));
        return load.call(this, name, ...args);
      };
        require('./dist/http/express/' + process.argv[1]);
      assert.equal(global.sails, undefined);
      assert.equal(Object.keys(require.cache).some(p => /\/node_modules\/sails\//.test(p)), false);
    `,
        moduleName,
      ]);
    });
  }
});
