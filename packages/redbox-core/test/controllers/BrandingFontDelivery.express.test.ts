import { repositoryFixtures } from '../helpers/repositoryFixtures';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import sinon from 'sinon';
import { stubOwnedCacheEntryRepository } from '../helpers/cacheRepository';
import * as fs from 'fs';
import { createHash } from 'crypto';
const path = require('path');
import { brandingInput } from '../helpers/brandingInputs';
import { createSinonStubLogger } from '../logger.test';
import { Services as Branding } from '../../src/branding/Branding';
import { BrandingDelivery } from '../../src/http/express/brandingDelivery';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountBrandingOperationRoutes } from '../../src/http/express/brandingOperations';
import type { Response } from 'express';

function buildWoff2(size = 0): Buffer {
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../../../test/resources/fonts/test-font-regular.woff2'));
  return size > bytes.length ? Buffer.concat([bytes, Buffer.alloc(size - bytes.length)]) : bytes;
}

class FakeDisk {
  objects = new Map<string, Buffer>();
  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }
  async getBytes(key: string): Promise<Uint8Array> {
    const bytes = this.objects.get(key);
    if (!bytes) throw Object.assign(new Error('NoSuchKey'), { code: 'NoSuchKey' });
    return bytes;
  }
  async getMetaData(key: string): Promise<{ contentLength: number; etag: string; lastModified: Date }> {
    const bytes = this.objects.get(key);
    if (!bytes) throw Object.assign(new Error('NoSuchKey'), { code: 'NoSuchKey' });
    return { contentLength: bytes.length, etag: 'etag', lastModified: new Date() };
  }
  async put(key: string, contents: Uint8Array): Promise<void> {
    this.objects.set(key, Buffer.from(contents));
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
  async listAll(): Promise<{ paginationToken?: string; objects: Iterable<unknown> }> {
    return { objects: [], paginationToken: undefined };
  }
}

function fakeReq(
  params: Record<string, string>,
  headers: Record<string, string> = {},
  method = 'GET',
  body?: Record<string, unknown>
): Record<string, unknown> {
  return {
    params,
    headers,
    method,
    body,
    query: {},
  };
}

function fakeRes(): {
  headers: Record<string, string>;
  statusCode: number;
  body: unknown;
  ended: boolean;
  res: Record<string, unknown>;
} {
  const captured = {
    headers: {} as Record<string, string>,
    statusCode: 200,
    body: undefined as unknown,
    ended: false,
    res: {} as Record<string, unknown>,
  };
  captured.res = {
    set: (key: string, value: string) => {
      captured.headers[key] = value;
    },
    type(value: string) {
      captured.headers['Content-Type'] = value;
      return captured.res;
    },
    removeHeader: (key: string) => {
      delete captured.headers[key];
    },
    status: (code: number) => {
      captured.statusCode = code;
      return captured.res;
    },
    send: (body: unknown) => {
      captured.body = body;
      captured.ended = true;
      return captured.res;
    },
    end: () => {
      captured.ended = true;
      return captured.res;
    },
  };
  return captured;
}

const LAYOUTS = ['views/default/default/layout.ejs', 'views/default/default/record/layout.ejs', 'views/layout.ejs'];
const PARTIALS = [
  'views/default/default/homepage.ejs',
  'views/default/default/getAdvice.ejs',
  'views/default/default/listWorkspaces.ejs',
  'views/default/default/availableServicesList.ejs',
  'views/default/rdmp/dashboard.ejs',
];

function repoPath(...segments: string[]): string {
  return path.join(__dirname, '..', '..', '..', '..', ...segments);
}

describe('Branding public font delivery and layouts', function () {
  let disk: FakeDisk;
  let delivery: BrandingDelivery;
  let fixture: Parameters<typeof brandingInput>[0];
  let inputs: ReturnType<typeof brandingInput>;
  let service: Branding.Branding;
  let updateCalls: Array<Record<string, unknown>>;
  const brandRow = { id: 'brand-1', name: 'default', css: 'body { color: red; }', hash: 'stale-hash', variables: {} };
  let faceSha = '';

  beforeEach(async function () {
    disk = new FakeDisk();
    fixture = { config: { http: { rootContext: '' }, branding: {} }, log: createSinonStubLogger(sinon) };
    inputs = brandingInput(fixture, disk);
    service = new Branding.Branding(inputs);
    delivery = new BrandingDelivery({
      ...inputs,
      apiConfiguration: {},
      repository: () => inputs.repository,
      branding: service,
      logos: {} as any,
      staticAssets: {} as any,
      sendAsset: () => undefined,
    });
    updateCalls = [];
    repositoryFixtures.BrandingConfig = {
      findOne: async (criteria: Record<string, unknown>) => (criteria.name === 'default' ? { ...brandRow } : null),
      update: async (criteria: unknown, values: unknown) => {
        updateCalls.push({ criteria, values } as Record<string, unknown>);
        return [];
      },
    };

    repositoryFixtures.BrandingConfigHistory = { find: async () => [] };

    const face = await inputs.typeface.inspectAndStoreFace({
      brandingId: 'brand-1',
      slot: 'regular',
      bytes: buildWoff2(),
      originalFilename: 'r.woff2',
    });
    faceSha = face.sha256;
  });

  afterEach(function () {
    sinon.restore();
    delete repositoryFixtures.BrandingConfig;
    delete repositoryFixtures.BrandingConfigHistory;
  });

  it('delivers the API blueprint as plain text bytes and rejects unsafe route segments', function () {
    const response = fakeRes();
    delivery.renderApiB(fakeReq({ branding: 'default', portal: 'default' }) as any, response.res as unknown as Response);
    expect(response.headers['X-Content-Type-Options']).to.equal('nosniff');
    expect(response.headers['Content-Type']).to.equal('text/plain');
    expect(Buffer.isBuffer(response.body)).to.equal(true);
    expect((response.body as Buffer).length).to.be.greaterThan(0);
    for (const key of ['branding', 'portal']) {
      const rejected = fakeRes();
      delivery.renderApiB(fakeReq({ [key]: '<tag>' }) as any, rejected.res as unknown as Response);
      expect(rejected.statusCode).to.equal(400);
      expect(rejected.body).to.equal(undefined);
    }
  });

  it('serves public font bytes with immutable same-origin headers', async function () {
    const req = fakeReq({ branding: 'default', sha256: `${faceSha}.woff2` });
    const captured = fakeRes();
    await delivery.renderFont(req as any, captured.res as unknown as Response);
    expect(captured.statusCode).to.equal(200);
    expect(captured.headers['Content-Type']).to.equal('font/woff2');
    expect(captured.headers['ETag']).to.equal(`"${faceSha}"`);
    expect(captured.headers['Cache-Control']).to.equal('public, max-age=31536000, immutable');
    expect(captured.headers['X-Content-Type-Options']).to.equal('nosniff');
    expect(captured.headers['Content-Length']).to.equal(String((captured.body as Buffer).length));
    expect(Buffer.isBuffer(captured.body)).to.equal(true);
  });

  it('answers HEAD with headers and no body, and 304 on matching ETag', async function () {
    const headReq = fakeReq({ branding: 'default', sha256: faceSha }, {}, 'HEAD');
    const head = fakeRes();
    await delivery.renderFont(headReq as any, head.res as unknown as Response);
    expect(head.statusCode).to.equal(200);
    expect(head.body).to.equal(undefined);
    expect(head.headers['ETag']).to.equal(`"${faceSha}"`);
    const cachedReq = fakeReq({ branding: 'default', sha256: faceSha }, { 'if-none-match': `"${faceSha}"` });
    const cached = fakeRes();
    await delivery.renderFont(cachedReq as any, cached.res as unknown as Response);
    expect(cached.statusCode).to.equal(304);
  });

  it('returns 404 without substitution for bad hash, unknown brand, absent, and corrupt objects', async function () {
    const badHash = fakeRes();
    await delivery.renderFont(
      fakeReq({ branding: 'default', sha256: 'not-a-hash' }) as any,
      badHash.res as unknown as Response
    );
    expect(badHash.statusCode).to.equal(404);
    const unknownBrand = fakeRes();
    await delivery.renderFont(
      fakeReq({ branding: 'nope', sha256: `${faceSha}.woff2` }, { 'if-none-match': `"${faceSha}"` }) as any,
      unknownBrand.res as unknown as Response
    );
    expect(unknownBrand.statusCode).to.equal(404);
    const absent = fakeRes();
    await delivery.renderFont(
      fakeReq(
        { branding: 'default', sha256: `${'a'.repeat(64)}.woff2` },
        { 'if-none-match': `"${'a'.repeat(64)}"` }
      ) as any,
      absent.res as unknown as Response
    );
    expect(absent.statusCode).to.equal(404);
    expect(absent.body).to.not.contain('woff2');
    disk.objects.set(`branding-fonts/brand-1/${faceSha}.woff2`, Buffer.from('tampered'));
    const corrupt = fakeRes();
    await delivery.renderFont(
      fakeReq({ branding: 'default', sha256: faceSha }, { 'if-none-match': `"${faceSha}"` }) as any,
      corrupt.res as unknown as Response
    );
    expect(corrupt.statusCode).to.equal(404);
    for (const response of [badHash, unknownBrand, absent, corrupt]) {
      expect(response.headers['Cache-Control']).to.equal('no-store');
      expect(response.headers['Content-Type']).to.not.equal('font/woff2');
      expect(response.headers['ETag']).to.equal(undefined);
    }
  });

  it('evicts least recently used font bytes when the cache exceeds 16 MiB', async function () {
    const hashes: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      const bytes = buildWoff2(2 * 1024 * 1024 - 58);
      bytes[bytes.length - 1] = i;
      const hash = createHash('sha256').update(bytes).digest('hex');
      disk.objects.set(`branding-fonts/brand-1/${hash}.woff2`, bytes);
      hashes.push(hash);
    }
    const reads: string[] = [];
    const getBytes = disk.getBytes.bind(disk);
    disk.getBytes = async (key: string) => {
      reads.push(key);
      return getBytes(key);
    };
    const serve = async (index: number) => {
      const response = fakeRes();
      await delivery.renderFont(
        fakeReq({ branding: 'default', sha256: hashes[index] }) as any,
        response.res as unknown as Response
      );
      expect(response.statusCode).to.equal(200);
    };
    for (let i = 0; i < 8; i += 1) await serve(i);
    expect(reads).to.have.lengthOf(8);
    await serve(0);
    expect(reads).to.have.lengthOf(8);
    await serve(8);
    await serve(0);
    expect(reads).to.have.lengthOf(9);
    await serve(1);
    expect(reads).to.have.lengthOf(10);
  });

  it('derives the theme ETag without rewriting publication state', async function () {
    const req = fakeReq({});
    const captured = fakeRes();
    await delivery.renderCss(req as any, captured.res as unknown as Response);
    expect(captured.statusCode).to.equal(200);
    expect(captured.headers['ETag']).to.match(/^W\/".+"$/);
    expect(captured.headers['Cache-Control']).to.equal('public, max-age=300, must-revalidate');
    expect(updateCalls).to.have.lengthOf(0);
  });

  it('serves immutable theme CSS when the request pins the current publication hash', async function () {
    const versioned = fakeRes();
    await delivery.renderCss(
      fakeReq({ branding: 'default', v: 'stale-hash' }) as any,
      versioned.res as unknown as Response
    );
    expect(versioned.statusCode).to.equal(200);
    expect(versioned.headers['Cache-Control']).to.equal('public, max-age=31536000, immutable');
    const stale = fakeRes();
    await delivery.renderCss(
      fakeReq({ branding: 'default', v: 'outdated-hash' }) as any,
      stale.res as unknown as Response
    );
    expect(stale.statusCode).to.equal(200);
    expect(stale.headers['Cache-Control']).to.equal('public, max-age=300, must-revalidate');
  });

  async function preview(body?: unknown) {
    const f = await httpRouteFixture((router, input) =>
      mountBrandingOperationRoutes(router, { ...input, branding: service, defaultImage: sinon.stub().rejects(), audit: sinon.stub().resolves() })
    );
    try {
      return await f.request('/default/portal/preview', {
        method: 'POST',
        body,
        headers: { 'X-ReDBox-Api-Version': '2.0' },
      });
    } finally {
      await f.close();
    }
  }
  it('creates public preview tokens bound to the current draft revision', async function () {
    const cacheEntries: any[] = [];
    stubOwnedCacheEntryRepository(fixture).create.callsFake(async values => {
      cacheEntries.push({ ...values });
    });
    const response = await preview({ expectedDraftRevision: 0 });
    expect(response.status).to.equal(200);
    expect(response.body.data.token).to.match(/^[0-9a-f]{32}$/);
    expect(cacheEntries).to.have.lengthOf(1);
    expect(cacheEntries[0].data.revision).to.equal(0);
  });
  it('keeps legacy preview requests bound to the current draft revision', async function () {
    const cacheEntries: any[] = [];
    stubOwnedCacheEntryRepository(fixture).create.callsFake(async values => {
      cacheEntries.push({ ...values });
    });
    const response = await preview();
    expect(response.status).to.equal(200);
    expect(response.body.data.token).to.match(/^[0-9a-f]{32}$/);
    expect(cacheEntries).to.have.lengthOf(1);
    expect(cacheEntries[0].data.revision).to.equal(0);
  });
  it('rejects preview token creation on a stale draft revision with 409', async function () {
    const repository = stubOwnedCacheEntryRepository(fixture);
    const response = await preview({ expectedDraftRevision: 99 });
    expect(response.status).to.equal(409);
    expect(response.text).to.contain('branding-conflict');
    expect(repository.create.called).to.equal(false);
  });

  it('exposes active custom state and Regular preload URLs from the brand cache', function () {
    const service = new Branding.Branding(inputs);
    expect(service.hasActiveCustomTypeface('default')).to.equal(false);
    expect(service.getActiveTypefaceFontInfo('default')).to.equal(null);
    Reflect.set(service, 'brandings', [
      { id: 'brand-1', name: 'default', typeface: { mode: 'custom', faces: { regular: { sha256: faceSha } } } },
    ]);
    expect(service.hasActiveCustomTypeface('default')).to.equal(true);
    expect(service.getActiveTypefaceFontInfo('default')).to.deep.equal({
      regularUrl: `/fonts/branding/default/${faceSha}.woff2`,
    });
    expect(service.hasActiveCustomTypeface('unknown')).to.equal(false);
  });

  it('conditions Google fonts on Default Typography with a single Regular preload', function () {
    for (const file of LAYOUTS) {
      const content = fs.readFileSync(repoPath(file), 'utf8');
      expect(content, file).to.contain('getActiveTypefaceFontInfo');
      expect(content, file).not.to.contain('fonts.googleapis.com');
      const defaultsIndex = content.indexOf('layout/default-fonts.ejs');
      const ifIndex = content.indexOf('if (__brandTypefaceFont)');
      const elseIndex = content.indexOf('} else {', ifIndex);
      expect(ifIndex, `${file} conditional`).to.be.greaterThan(-1);
      expect(defaultsIndex, `${file} default font preloads in else branch`).to.be.greaterThan(elseIndex);
      const preloads =
        content.match(/rel="preload"[\s\S]*?as="font"[\s\S]*?type="font\/woff2"[\s\S]*?crossorigin/g) || [];
      expect(preloads.length, `${file} preloads`).to.equal(1);
    }
    for (const file of PARTIALS) {
      const content = fs.readFileSync(repoPath(file), 'utf8');
      expect(content, file).to.contain('!page.typeface');
      expect(content, file).to.contain('fonts.googleapis.com');
    }
    const remaining = [...LAYOUTS, ...PARTIALS];
    void remaining;
  });

  it('preloads the bundled font URLs under the deployment root context', function () {
    const ejs = require('ejs');
    const template = fs.readFileSync(repoPath('views/default/default/layout/default-fonts.ejs'), 'utf8');
    for (const rootContext of ['', '/redbox']) {
      const bundled = ejs.render(template, { BrandingService: { getRootContext: () => rootContext } });
      const urls = [...bundled.matchAll(/href="([^"]+)"/g)].map(match => match[1]);
      expect(urls).to.have.lengthOf(2);
      const optedIn = ejs.render(template, { adminInitialStyles: true, BrandingService: { getRootContext: () => rootContext } });
      expect(optedIn).to.contain(`${rootContext}/fonts/google/titillium-web-700-latin-`);

      expect(urls.every(url => url.startsWith(`${rootContext}/fonts/google/`))).to.equal(true);
      // The standalone reference uses an unbundled stylesheet with brand-relative URLs.
      const standalonePath = `${rootContext}/default/rdmp/fonts/google`;
      const standalone = ejs.render(template, { fontPath: standalonePath });
      expect(standalone).to.contain(`href="${standalonePath}/titillium-web-400-latin-`);
    }
  });

  it('omits the unused public Open Sans stylesheet from admin Parties', function () {
    const ejs = require('ejs');
    const template = fs.readFileSync(repoPath('views/default/rdmp/dashboard.ejs'), 'utf8').split('<% let appName=')[0];
    const locals = {
      req: {},
      page: { typeface: null },
    };
    expect(ejs.render(template, locals)).to.contain('fonts.googleapis.com');
    expect(ejs.render(template, { page: { typeface: { regularUrl: '/custom.woff2' } } })).not.to.contain('fonts.googleapis.com');
    expect(ejs.render(template, { ...locals, adminDashboard: true })).not.to.contain('fonts.googleapis.com');
  });

  it('keeps hook CSS after the generated theme stylesheet', function () {
    const content = fs.readFileSync(repoPath('views/default/default/layout.ejs'), 'utf8');
    expect(content.indexOf('styles/theme.css')).to.be.lessThan(content.indexOf('head-extra'));
  });

  it('versions theme stylesheet URLs by publication hash in every layout', function () {
    for (const file of LAYOUTS) {
      const content = fs.readFileSync(repoPath(file), 'utf8');
      expect(content, `${file} version logic`).to.contain('__themeCssVer');
      expect(content, `${file} version query`).to.contain('styles/theme.css<%=');
      expect(content, `${file} hash source`).to.contain('.hash');
    }
  });

  it('recognises public font paths as static assets with same-origin font CSP', function () {
    const httpConfig = require('../../src/http/express/pageHeaders');
    const sha = 'a'.repeat(64);
    expect(httpConfig.isImmutableAssetPath(`/fonts/branding/default/${sha}.woff2`)).to.equal(false);
    const { csp } = require('../../src/config/csp.config');
    expect(csp.directives['font-src']).to.include("'self'");
  });

  it('keeps embedded Angular apps from pinning a hardcoded body font', function () {
    // An app bundle loads after theme.css, so a hardcoded body font-family
    // would permanently beat the generated brand variable (see T13 report).
    const appsRoot = repoPath('angular', 'projects', 'researchdatabox');
    const apps = fs.readdirSync(appsRoot, { withFileTypes: true }).filter(entry => entry.isDirectory());
    expect(apps.length).to.be.greaterThan(0);
    for (const app of apps) {
      const stylesPath = path.join(appsRoot, app.name, 'src', 'styles.scss');
      if (!fs.existsSync(stylesPath)) {
        continue;
      }
      const styles = fs.readFileSync(stylesPath, 'utf8');
      const bodyBlocks = styles.match(/(?:^|\n)\s*(?:body|html)\s*\{[^}]*\}/g) || [];
      for (const block of bodyBlocks) {
        if (block.includes('font-family')) {
          expect(block, `${app.name}/styles.scss body/html font`).to.contain('var(--rb-brand-font-family');
        }
      }
    }
    const brandingStyles = fs.readFileSync(path.join(appsRoot, 'branding', 'src', 'styles.scss'), 'utf8');
    expect(brandingStyles).not.to.match(/(?:^|\n)\s*(?:body|html)\s*\{[^}]*font-family/);
  });
});
