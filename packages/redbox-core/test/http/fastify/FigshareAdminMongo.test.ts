import { withoutSideEffects } from './noSideEffects.js';
import assert from 'node:assert/strict';
import { figshareAdminApiRoutes } from '../../../src/api-routes/groups/figshare-admin.js';
import { integrationProviderFixture } from './integrationProviderFixture.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

describe('Figshare sync administration on the production host', function () {
  this.timeout(120000);
  for (const enabled of [true, false]) {
    it(
      enabled
        ? 'requires a live brand Admin session and CSRF, filters inputs and hides missing records'
        : 'hides the disabled API before authentication',
      async () => {
        const provider = await integrationProviderFixture();
        try {
          const { brandingConfigurationDefaults: defaults } = provider.configuration;
          const f = await referenceProductionFixture(true, undefined, undefined, {
            declarations: figshareAdminApiRoutes,
            pages: {},
            configuration: {
              ...provider.configuration,
              brandingConfigurationDefaults: {
                ...defaults,
                figsharePublishing: { ...defaults.figsharePublishing, administrationEnabled: enabled },
              },
            },
          });
          try {
            const base = f.url + '/default/rdmp/api/figshare-admin/records';
            const anon = await wire(base, 'GET', {});
            assert.equal(anon.status, enabled ? 401 : 404, anon.text);
            const token = await wire(base, 'GET', { Authorization: 'Bearer pilot-api-token' });
            assert.equal(token.status, enabled ? 401 : 404, token.text);
            const login = await session(f);
            const headers = { ...login, Origin: referenceOrigin, 'Content-Type': 'application/json' };
            const queue = await wire(base, 'GET', headers);
            assert.equal(queue.status, enabled ? 200 : 404, queue.text);
            if (!enabled) return;
            assert.deepEqual(JSON.parse(queue.text).data.rows, []);
            const page = await wire(f.url + '/default/rdmp/admin/integrations/figshare/sync', 'GET', login);
            assert.equal(page.status, 200, page.text.slice(0, 300));
            assert.match(String(page.headers['content-type']), /^text\/html\b/);
            assert.match(page.text, /<admin-figshare-sync\b/);
            assert.match(page.text, /\/angular\/admin-figshare-sync\/browser\/main/);
            const read = await wire(base + '/sample', 'GET', headers);
            assert.equal(read.status, 404, read.text);
            assert.equal(JSON.parse(read.text).errors[0].code, 'record_not_found');
            const target = base + '/sample/apply';
            const body = { previewId: 'abcdef' };
            const rejected = (payload: unknown, credentials = headers) =>
              withoutSideEffects(f, () => wire(target, 'POST', credentials, JSON.stringify(payload)));
            assert.equal((await rejected(body, { ...headers, 'X-CSRF-Token': '' })).status, 403);
            assert.equal((await rejected({ ...body, extra: true })).status, 400);
            assert.equal((await rejected(body)).status, 404);
          } finally {
            await f.close();
          }
        } finally {
          await provider.close();
        }
      }
    );
  }
});
