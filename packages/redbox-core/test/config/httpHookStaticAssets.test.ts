import asyncFs from 'node:fs/promises';
import express from 'express';
const supertest = require('supertest');
import { PageArtifacts } from '../../src/pages/Artifacts';
import { mountStaticPageArtifacts } from '../../src/http/express/pageAssets';
let expect: Chai.ExpectStatic;
import fs from 'fs';
import os from 'os';
import path from 'path';
describe('hook static assets middleware', function () {
  before(async () => { ({ expect } = await import('chai')); });
  let appPath: string;
  let hookRoot: string;

  let files: PageArtifacts;
  function resolve(url: string) {
    return files.find(files.assets, decodeURIComponent(url.slice(1))) ?? null;
  }

  function writeFile(filePath: string, content = ''): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }

  beforeEach(function () {
    appPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-hook-assets-')));
    hookRoot = path.join(appPath, 'node_modules', 'redbox-hook-client');
    writeFile(path.join(hookRoot, 'assets', 'styles', 'client-branding.css'), 'body{}');
    writeFile(path.join(hookRoot, 'assets', 'default', 'rdmp', 'styles', 'theme.css'), 'theme');

    files = new PageArtifacts([hookRoot], [path.join(hookRoot, 'assets')]);
  });

  afterEach(function () {
    fs.rmSync(appPath, { recursive: true, force: true });
  });

  it('resolves direct hook assets', function () {
    const resolved = resolve('/styles/client-branding.css');

    expect(resolved).to.equal(path.join(hookRoot, 'assets', 'styles', 'client-branding.css'));
  });

  it('falls back to the installed default brand for the requested portal', async function () {
    const url = '/brand/rdmp/styles/theme.css';
    const found: string[] = [];
    const find = files.find.bind(files);
    files.find = (roots, name) => {
      const file = find(roots, name);
      if (file) found.push(file);
      return file;
    };
    await mounted().get(url).expect(200, 'theme');
    expect(found).to.have.length(1);
    const [resolved] = found;
    expect(resolved).to.equal(path.join(hookRoot, 'assets', 'default', 'rdmp', 'styles', 'theme.css'));
  });

  it('checks the requested path before falling back to the installed default portal', async function () {
    writeFile(path.join(hookRoot, 'assets', 'default', 'default', 'styles', 'theme.css'), 'hook default');
    writeFile(path.join(appPath, '.tmp', 'public', 'brand', 'rdmp', 'styles', 'theme.css'), 'core brand');

    const resolved = resolve('/brand/rdmp/styles/theme.css');

    expect(resolved).to.equal(null);
    await mounted().get('/brand/rdmp/styles/theme.css').expect(200, 'theme');
    fs.unlinkSync(path.join(hookRoot, 'assets', 'default', 'rdmp', 'styles', 'theme.css'));
    await mounted().get('/brand/rdmp/styles/theme.css').expect(200, 'hook default');
  });

  it('rejects traversal and invalid encoded paths', function () {
    expect(resolve('/styles/%2e%2e/client-branding.css')).to.equal(null);
    expect(resolve('/%2e%2e/rdmp/styles/theme.css')).to.equal(null);
    expect(resolve('/brand/%2e%2e/styles/theme.css')).to.equal(null);
  });

  function mounted() {
    const app = express();
    const router = express.Router();
    mountStaticPageArtifacts(router, files);
    router.use((_req, res) => { res.status(404).send('unresolved'); });
    app.use(router);
    return supertest(app);
  }

  it('falls through once for a missing artifact', async function () {
    await mounted().get('/styles/missing.css').expect(404, 'unresolved');
  });

  it('serves the declared file before the terminal handler', async function () {
    await mounted().get('/styles/client-branding.css').expect(200, 'body{}');
  });

  it('uses the first installed root when two roots contain the same artifact', async function () {
    const lower = path.join(appPath, 'lower');
    writeFile(path.join(lower, '/styles/client-branding.css'), 'lower priority');
    files = new PageArtifacts([hookRoot], [...files.assets, lower]);
    await mounted().get('/styles/client-branding.css').expect(200, 'body{}');
  });
});

describe('declared hook static artifacts', () => {
  before(async () => { ({ expect } = await import('chai')); });
  let directory: string;
  let hookRoot: string;
  let coreRoot: string;
  async function write(file: string, content: string) {
    await asyncFs.mkdir(path.dirname(file), { recursive: true });
    await asyncFs.writeFile(file, content);
  }
  beforeEach(async () => {
    directory = await asyncFs.mkdtemp(path.join(os.tmpdir(), 'redbox-hook-assets-'));
    hookRoot = path.join(directory, 'installed-hook/assets');
    coreRoot = path.join(directory, 'public');
    await asyncFs.mkdir(coreRoot);
    await write(path.join(hookRoot, 'styles/client-branding.css'), 'body{}');
    await write(path.join(hookRoot, 'default/rdmp/styles/theme.css'), 'theme');
  });
  afterEach(async () => asyncFs.rm(directory, { recursive: true, force: true }));
  function request(cookies = false) {
    const app = express();
    const artifacts = new PageArtifacts([directory], [hookRoot, coreRoot]);
    if (cookies)
      app.use((_req, res, next) => {
        res.cookie('early', 'private');
        const writeHead = res.writeHead;
        res.writeHead = function (this: express.Response, ...args: Parameters<typeof writeHead>) {
          res.cookie('late', 'private');
          return Reflect.apply(writeHead, this, args);
        } as typeof res.writeHead;
        next();
      });
    // Owned routes have precedence over static fallback.
    app.get('/api/owned', (_req, res) => res.send('owned'));
    mountStaticPageArtifacts(app, artifacts, { publicUrl: 'https://portal.example.edu' });
    app.use((_req, res) => res.status(404).send('missing'));
    return supertest(app);
  }
  it('resolves direct hook assets', async () => {
    expect((await request().get('/styles/client-branding.css').expect(200)).text).to.equal('body{}');
  });
  it('resolves branded hook fallback paths', async () => {
    expect((await request().get('/brand/rdmp/styles/theme.css').expect(200)).text).to.equal('theme');
  });
  it('does not let less-specific hook resources override more-specific core resources', async () => {
    await write(path.join(hookRoot, 'default/default/styles/theme.css'), 'hook default');
    await write(path.join(coreRoot, 'brand/rdmp/styles/theme.css'), 'core brand');
    expect((await request().get('/brand/rdmp/styles/theme.css').expect(200)).text).to.equal('core brand');
  });
  it('rejects traversal, malformed encoding and outside-root symlinks', async () => {
    await write(path.join(directory, 'secret.txt'), 'private');
    await asyncFs.symlink(path.join(directory, 'secret.txt'), path.join(hookRoot, 'escape.txt'));
    for (const resource of [
      '/styles/%2e%2e/client-branding.css',
      '/%2e%2e/rdmp/styles/theme.css',
      '/brand/%2e%2e/styles/theme.css',
      '/escape.txt',
    ])
      await request().get(resource).expect(404);
    await request().get('/%ZZ').expect(400);
  });
  it('falls through when no hook resource exists', async () => {
    expect((await request().get('/styles/missing.css').expect(404)).text).to.equal('missing');
  });
  it('serves bytes with content type and nosniff, including HEAD', async () => {
    const response = await request().get('/styles/client-branding.css').expect(200);
    expect(response.text).to.equal('body{}');
    expect(response.headers['content-type']).to.include('text/css');
    expect(response.headers['x-content-type-options']).to.equal('nosniff');
    const head = await request().head('/styles/client-branding.css').expect(200);
    expect(head.text).to.equal(undefined);
    expect(head.headers['content-length']).to.equal('6');
  });
  it('keeps session cookies out of public immutable artifact responses', async () => {
    await write(path.join(hookRoot, 'angular/form/browser/main-IJTXDIZ5.js'), '/* bundle */');
    const response = await request(true).get('/angular/form/browser/main-IJTXDIZ5.js').expect(200);
    expect(response.headers['cache-control']).to.equal('public, max-age=31536000, immutable');
    expect(response.headers['set-cookie']).to.equal(undefined);
    expect(response.headers['cross-origin-opener-policy']).to.equal('same-origin-allow-popups');
  });
  it('keeps early and deferred cookies on an unversioned stream', async () => {
    await write(path.join(hookRoot, 'angular/form/browser/main-ABC123DEF.js'), '/* bundle */');
    const response = await request(true).get('/angular/form/browser/main-ABC123DEF.js').expect(200);
    expect(response.headers['cache-control']).to.equal('no-cache');
    expect(response.headers['set-cookie']).to.have.length(2);
    expect(response.text).to.equal('/* bundle */');
  });
  it('serves owned routes before static fallback and refuses static writes', async () => {
    await write(path.join(hookRoot, 'api/owned'), 'must not shadow');
    expect((await request().get('/api/owned').expect(200)).text).to.equal('owned');
    await request().post('/styles/client-branding.css').expect(404);
  });
});
