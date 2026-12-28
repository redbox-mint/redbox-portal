import assert from 'node:assert/strict';
import fastify from 'fastify';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { PageArtifacts } from '../../../src/pages/Artifacts';
import { PathRules } from '../../../src/authorization/PathRules';
import { HttpFailure, safeHttpErrorStatus } from '../../../src/http/fastify/errorBoundary';
import { pagePreparationFailure, nativePageRequest } from '../../../src/http/fastify/pages';
import { resolveRequestBrand } from '../../../src/http/context';
import type { PageRenderingInput } from '../../../src/pages/rendering';
import { applyPageHeaders } from '../../../src/pages/headers';

describe('FM-029 shared page boundaries', () => {
  const input: PageRenderingInput = {
    artifacts: new PageArtifacts([__dirname], [__dirname]),
    pathRules: new PathRules(async () => []),
    rootContext: '/portal',
    origin: 'https://canonical.invalid',
    environment: 'test',
    csp: { enabled: false },
    log: nothingLogger,
    settings: async () => ({}),
    languages: async () => [{ code: 'en', displayName: 'English' }],
    translate: (_brand, _language, key) => key,
    typeface: () => null,
    templateConfig: {},
  };
  for (const status of [400, 403, 404])
    it(`preserves typed ${status} guards before generic page mapping`, async () => {
      const app = fastify();
      try {
        app.get('/', async (request, reply) => {
          const failure = new HttpFailure(status);
          assert.throws(() => pagePreparationFailure(request, reply, failure), error => error === failure);
          assert.equal(safeHttpErrorStatus(failure), status);
          return 'checked';
        });
        assert.equal((await app.inject('/')).body, 'checked');
      } finally {
        await app.close();
      }
    });
  it('reads replaced query, body and params when the page is invoked after hooks', async () => {
    const app = fastify();
    try {
      app.get('/portal/default/rdmp/home', async request => {
        resolveRequestBrand(request, { id: 'brand', name: 'default' }, 'rdmp');
        request.params = { branding: 'default', portal: 'rdmp', recordType: 'hook-type' };
        request.query = { lng: 'fr' };
        request.body = { oid: 'hook-oid' };
        const facts = nativePageRequest(request, input, () => 'csrf');
        assert.strictEqual(facts.params, request.params);
        assert.strictEqual(facts.query, request.query);
        assert.strictEqual(facts.body, request.body);
        assert.equal(facts.url, '/default/rdmp/home?old=value');
        assert.equal(facts.originalUrl, '/portal/default/rdmp/home?old=value');
        assert.equal(facts.context.brand.id, 'brand');
        assert(facts.acceptsHtml());
        return 'checked';
      });
      const response = await app.inject({ url: '/portal/default/rdmp/home?old=value', headers: { accept: 'text/html' } });
      assert.equal(response.body, 'checked');
    } finally {
      await app.close();
    }
  });
  it('does not turn a missing hashed artifact into public cacheable content', () => {
    const headers: Record<string, string> = {};
    const response = {
      set(name: string | Record<string, string>, value?: string) {
        typeof name === 'string' ? (headers[name] = value!) : Object.assign(headers, name);
      },
      removeHeader(name: string) {
        delete headers[name];
      },
    };
    const path = '/angular/form/browser/main-ABCDEFG2.js';
    applyPageHeaders({ path }, response, {
      publicUrl: 'http://canonical.invalid',
      sessionMaxAgeMs: 60000,
    });
    assert.equal(headers['Cache-Control'], 'max-age=60, private');
    assert.equal(headers['Cross-Origin-Opener-Policy'], undefined);
    assert.equal(applyPageHeaders({ path: '/js/main-12345678.js' }, response, {}, true), false);
    assert.equal(headers['Cache-Control'], 'no-cache');
    assert.equal(applyPageHeaders({ path }, response, { noCache: ['.js'] }, true), false);
    assert.equal(headers['Cache-Control'], 'no-cache, no-store');
    assert.equal(applyPageHeaders({ path }, response, { publicUrl: 'https://canonical.invalid' }, true), true);
    assert.equal(headers['Cache-Control'], 'public, max-age=31536000, immutable');
    assert.equal(headers['Cross-Origin-Opener-Policy'], 'same-origin-allow-popups');
    assert.equal(headers.Pragma, undefined);
  });
});
