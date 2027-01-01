import { sourcePath } from '../../support/source-paths.js';
import { PageArtifacts } from '../../../src/pages/Artifacts.js';
import { rawRecordAuditUrl } from '../../../src/http/actions/queryReads.js';
import assert from 'node:assert/strict';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { HttpFailure, safeHttpErrorStatus } from '../../../src/http/fastify/errorBoundary.js';
import { pagePreparationFailure, nativePageRenderingFacts } from '../../../src/http/fastify/pages.js';
import { resolveRequestBrand } from '../../../src/http/context.js';
import { pageNavigationTargets, type PageRenderingInput } from '../../../src/pages/rendering.js';
import { applyPageHeaders } from '../../../src/pages/headers.js';

describe('FM-029 shared page boundaries', () => {
  for (const status of [400, 403, 404])
    it(`preserves typed ${status} guards before generic page mapping`, () => {
      const failure = new HttpFailure(status);
      assert.throws(
        () => pagePreparationFailure({} as FastifyRequest, {} as FastifyReply, failure),
        error => error === failure
      );
      assert.equal(safeHttpErrorStatus(failure), status);
    });
  it('reads replaced query, body and params when the page is invoked after hooks', () => {
    const request = {
      raw: { url: '/portal/default/rdmp/home?old=value' },
      url: '/portal/default/rdmp/home?old=value',
      params: {},
      query: {},
      body: undefined,
      headers: { accept: 'text/html' },
      session: {},
    } as unknown as FastifyRequest;
    resolveRequestBrand(request, { id: 'brand', name: 'default' }, 'rdmp');
    request.params = { branding: 'default', portal: 'rdmp', recordType: 'hook-type' };
    request.query = { lng: 'fr' };
    request.body = { oid: 'hook-oid' };
    const facts = nativePageRenderingFacts(request, { rootContext: '/portal' } as PageRenderingInput, () => 'csrf');
    assert.strictEqual(facts.routeParameters, request.params);
    assert.strictEqual(facts.queryValues, request.query);
    assert.strictEqual(facts.bodyValues, request.body);
    assert.equal(facts.relativeTarget, '/default/rdmp/home?old=value');
    assert.equal(facts.requestTarget, '/portal/default/rdmp/home?old=value');
    assert.equal(facts.context.brand.id, 'brand');
    assert(facts.acceptsHtml());
  });
  for (const rootContext of ['', '/portal'])
    for (const authority of ['', 'https://proxy.example.org:8081'])
      it(`keeps page navigation local at ${rootContext || '/'} with ${authority ? 'absolute' : 'origin'}-form requests`, () => {
        const path = '/default/rdmp/admin/api-docs';
        const query = '?tab=one%2Ftwo&tab=three+four&return=https%3A%2F%2Fexample.org';
        const target = authority + rootContext + path + query;
        const request = { raw: { url: target }, session: {} } as unknown as FastifyRequest;
        resolveRequestBrand(request, { id: 'brand', name: 'default' }, 'rdmp');
        const facts = nativePageRenderingFacts(request, { rootContext } as PageRenderingInput, () => 'csrf');
        assert.equal(facts.requestTarget, target);
        assert.equal(facts.relativeTarget, authority + path + query);
        assert.deepEqual(pageNavigationTargets(facts, rootContext), {
          path: rootContext + path,
          localUrl: rootContext + path + query,
          relativeUrl: path + query,
        });
        assert.equal(facts.pathname, path);
        assert.equal(request.raw.url, target);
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
    applyPageHeaders({ path: '/angular/form/browser/main-CK6TCAPR.js' }, response, {
      publicUrl: 'http://canonical.invalid',
      sessionMaxAgeMs: 60000,
    });
    assert.equal(headers['Cache-Control'], 'no-cache');
    assert.equal(headers['Cross-Origin-Opener-Policy'], undefined);
    applyPageHeaders(
      { path: '/angular/form/browser/main-CK6TCAPR.js' },
      response,
      { publicUrl: 'https://canonical.invalid' },
      true
    );
    assert.equal(headers['Cache-Control'], 'public, max-age=31536000, immutable');
    assert.equal(headers['Cross-Origin-Opener-Policy'], 'same-origin-allow-popups');
    assert.equal(headers.Pragma, undefined);
  });
});

describe('Raw record audit links', () => {
  for (const [root, prefix] of [
    ['', ''],
    ['/', ''],
    ['research', '/research'],
    ['/research/', '/research'],
    ['research/portal/', '/research/portal'],
    ['/research/portal', '/research/portal'],
  ]) {
    it('uses the configured deployment root ' + JSON.stringify(root), () => {
      const oid = 'ark:/123/a b?query#fragment%2F/é';
      const url = rawRecordAuditUrl(root, 'test-brand_2', 'data_portal-2', oid);
      assert.equal(
        url,
        prefix + '/test-brand_2/data_portal-2/api/records/audit/ark%3A%2F123%2Fa%20b%3Fquery%23fragment%252F%2F%C3%A9'
      );
      assert.equal(decodeURIComponent(url.slice(url.lastIndexOf('/') + 1)), oid);
    });
  }
});

describe('Enabled administration workspaces', function () {
  const artifacts = PageArtifacts.installed(sourcePath(import.meta.dirname, '../../../../..'));
  before(() => artifacts.initialize());
  after(() => artifacts.close());
  for (const name of ['ai-models', 'ai-profiles', 'mcp-connect']) {
    it('loads the ' + name + ' application with a scoped URL and nonce', () => {
      const base = '/portal/default/rdmp';
      const page = {
        root: '/portal',
        base,
        brand: { name: 'default' },
        portal: 'rdmp',
        t: (key: string) => key,
        bundleHash: () => '-TEST',
      };
      const file = artifacts.view('admin/' + name, 'default', 'rdmp');
      assert(file);
      const html = artifacts.render(file, {
        page,
        req: { path: base + '/admin/' + (name === 'mcp-connect' ? 'mcp' : name) },
        contentSecurityPolicyNonce: 'example',
        generationEnabled: true,
      });
      const app = name === 'mcp-connect' ? name : 'admin-' + name;
      assert(html.includes('<' + app + ' '));
      assert(html.includes('ngCspNonce="example"'));
      assert(html.includes('src="/portal/angular/' + app + '/browser/main-TEST.js"'));
      assert(html.includes('href="/portal/angular/' + app + '/browser/styles-TEST.css"'));
      if (name === 'mcp-connect') assert(html.includes('data-header='));
      else assert(html.includes('data-base-url="' + base + '/app/' + name + '"'));
    });
  }
});
