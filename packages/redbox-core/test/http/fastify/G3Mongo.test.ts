import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { ApiRouteSource } from '../../../src/http/fastify/routes';
import type { ResolvedPortalInstallation } from '../../../src/application/portal/installation';
import { generateOpenApiArtifacts } from '../../../scripts/generate-openapi';
import { referenceProductionFixture } from './referenceProductionFixture';

const audit: Audit = require(
  path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/reconcile-FM-028.cjs')
);
interface Audit {
  migratedDeclarations: readonly ApiRouteSource[];
  reconcile(
    installation: ResolvedPortalInstallation,
    document?: unknown,
    blueprint?: string
  ): {
    counts: { api: number; migrated: number; intentionalOverrides: number; later: number };
    rows: {
      name: string;
      method: string;
      path: string;
      classification: string;
      runtime: null | { policies: readonly (string | false)[]; bindings: { method: string; path: string }[] };
    }[];
  };
}

describe('FM-028 G3 production API composition', function () {
  this.timeout(180000);
  it('installs the complete migrated inventory together and serves every API through the production security boundary', async () => {
    assert.equal(audit.migratedDeclarations.length, 335);
    const directory = await mkdtemp(path.join(tmpdir(), 'fm028-docs-'));
    try {
      const f = await referenceProductionFixture(true, undefined, undefined, {
        declarations: audit.migratedDeclarations,
      });
      try {
        assert('installation' in f.portal);
        const installation = f.portal.installation;
        await generateOpenApiArtifacts({ outDir: directory });
        if (process.env.FM028_DOCS_DIRECTORY) await cp(directory, process.env.FM028_DOCS_DIRECTORY, { recursive: true });
        const document = JSON.parse(await readFile(path.join(directory, 'openapi.json'), 'utf8'));
        const blueprint = await readFile(path.join(directory, 'apidocs.apib'), 'utf8');
        const report = audit.reconcile(installation, document, blueprint);
        assert.deepEqual(report.counts, { api: 230, migrated: 224, intentionalOverrides: 0, later: 6 });
        assert.equal(installation.routePlan.routes.length, 335);
        const registered = installation.registry.snapshot();
        for (const binding of installation.routePlan.bindings) {
          if (binding.kind === 'automatic-options') continue;
          assert.equal(registered.filter(entry => entry.name === binding.route.declaration.name &&
            entry.method === binding.method && entry.path === binding.path.url).length, 1, binding.route.declaration.name);
        }
        for (const row of report.rows.filter(row => row.runtime === null))
          assert(!registered.some(entry => entry.name === row.name), row.name);
        const observations: { name: string; method: string; status: number; body: string }[] = [];
        for (const row of report.rows.filter(row => row.classification === 'migrated')) {
          for (const binding of row.runtime!.bindings)
            assert.equal(
              registered.filter(
                route => route.name === row.name && route.method === binding.method && route.path === binding.path
              ).length,
              1,
              'Actual registration: ' + row.name
            );
          const url =
            f.url +
            row.path
              .replace(':branding', 'default')
              .replace(':portal', 'rdmp')
              .replace(/\*[A-Za-z_]+/g, 'fixture/key')
              .replace(/:[A-Za-z_]+/g, 'fm028-object');
          const response = await fetch(url, {
            method: row.method.toUpperCase(),
            redirect: 'manual',
            headers: { Authorization: 'Bearer invalid-fm028-token' },
          });
          const body = await response.text();
          observations.push({ name: row.name, method: row.method, status: response.status, body });
          const policies = row.runtime!.policies;
          if (policies.includes('figshareadminsession')) {
            assert(row.path.startsWith('/:branding/:portal/api/figshare-admin/records'));
            assert.equal(response.status, 404, row.name);
            assert.equal(response.headers.get('cache-control'), 'private, no-store');
            assert.equal(body, '');
          } else {
            const browserOnly = ['translationadmin', 'exploreradmin', 'generationmodeladmin']
              .some(policy => policies.includes(policy));
            assert(browserOnly || policies.includes('iswebserviceauthenticated'), row.name);
            assert.equal(response.status, browserOnly ? 403 : 401, row.name);
          }
          if (row.path === '/:branding/:portal/api/graphql') {
            assert.equal(response.status, 401);
            assert.match(response.headers.get('content-type') ?? '', /^application\/graphql-response\+json/);
            assert.match(body, /UNAUTHENTICATED/);
          }
          assert(!/invalid-fm028-token|MongoServerError|TypeError/.test(body));
        }
        assert.equal(new Set(observations.map(item => item.name)).size, 224);
        if (process.env.FM028_RUNTIME_REPORT)
          await writeFile(
            process.env.FM028_RUNTIME_REPORT,
            JSON.stringify({ report, registered, observations }, null, 2)
          );
      } finally {
        await f.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
