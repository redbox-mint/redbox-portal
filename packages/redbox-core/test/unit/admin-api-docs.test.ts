import { sourceDirectory } from '../support/source-paths.js';
import fs from 'node:fs';
import path from 'node:path';

import * as sinon from 'sinon';
import fastify from 'fastify';

import { BrandingDelivery } from '../../src/pages/brandingDelivery.js';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { auth } from '../../src/config/auth.config.js';
import { pageRoutes } from '../../src/http/pageRoutes.js';
import { brandingDeliveryRoutes } from '../../src/http/assetRoutes.js';
import { createSinonStubLogger } from '../logger.test.js';

describe('admin API docs', function () {
  let expect: Chai.ExpectStatic;
  let controller: BrandingDelivery;
  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  beforeEach(function () {
    controller = new BrandingDelivery({ apiConfiguration: { auth }, log: nothingLogger } as any);
  });
  afterEach(() => sinon.restore());

  it('wires the branded admin docs routes to the expected controllers', function () {
    expect(pageRoutes.find(route => route.path === '/:branding/:portal/admin/api-docs')).to.deep.include({
      controller: 'RenderViewController',
      action: 'render',
      view: 'admin/api-docs',
    });
    expect(pageRoutes.find(route => route.path === '/:branding/:portal/admin/api-docs/reference')).to.deep.include({
      controller: 'RenderViewController',
      action: 'render',
      view: 'admin/api-docs-reference',
    });
    expect(
      brandingDeliveryRoutes.find(route => route.path === '/:branding/:portal/admin/api-docs/openapi.json')
    ).to.deep.include({
      controller: 'BrandingController',
      action: 'renderSwaggerJSON',
      method: 'get',
    });
  });

  it('grants admin read access to the docs page and its openapi payload', function () {
    const docsRule = auth.rules.find(rule => rule.path === '/:branding/:portal/admin/api-docs');
    const docsPayloadRule = auth.rules.find(rule => rule.path === '/:branding/:portal/admin/api-docs(/*)');

    expect(docsRule).to.deep.equal({
      path: '/:branding/:portal/admin/api-docs',
      role: 'Admin',
      can_read: true,
    });
    expect(docsPayloadRule).to.deep.equal({
      path: '/:branding/:portal/admin/api-docs(/*)',
      role: 'Admin',
      can_read: true,
    });
  });

  it('renders the branded OpenAPI document as JSON', async function () {
    this.timeout(20_000);
    const router = fastify();
    router.get('/:branding/:portal/admin/api-docs/openapi.json', async (request, reply) =>
      controller.renderSwaggerJSON(request, reply)
    );
    try {
      const response = await router.inject('/default/rdmp/admin/api-docs/openapi.json');
      expect(response.statusCode).to.equal(200);
      expect(response.headers['content-type']).to.equal('application/json; charset=utf-8');
      const doc = response.json();
      expect(doc.paths).to.have.property('/default/rdmp/api/users');
      expect(doc.paths).to.not.have.property('/{branding}/{portal}/api/users');
    } finally {
      await router.close();
    }
  });

  it('keeps the EJS view self-contained and local to the portal', function () {
    const viewPath = path.resolve(
      sourceDirectory(import.meta.dirname),
      '../../../../views/default/default/admin/api-docs-reference.ejs'
    );
    const contents = fs.readFileSync(viewPath, 'utf8');

    expect(contents).to.include('<!doctype html>');
    expect(contents).to.include('/default/default/js/admin-api-docs-init.js');
    expect(contents).to.include('/default/default/js/admin-api-docs-load.js');
    expect(contents).to.include('/admin/api-docs/openapi.json');
    const wrapper = fs.readFileSync(path.resolve(path.dirname(viewPath), 'api-docs.ejs'), 'utf8');
    expect(wrapper).to.include('layout/start.ejs');
    expect(wrapper).to.include('/admin/api-docs/reference');
    expect(wrapper).to.include('/api-docs.yaml');
    expect(wrapper).to.include('/api-docs.json');
    expect(contents).to.not.include('cdn.redoc.ly');
  });

  it('loads the Redoc 3 ES module bundle through a module bootstrap', function () {
    const loadPath = path.resolve(
      sourceDirectory(import.meta.dirname),
      '../../../../assets/default/default/js/admin-api-docs-load.js'
    );
    expect(fs.readFileSync(loadPath, 'utf8')).to.include("import('./admin-api-docs-bootstrap.js')");

    const bootstrapPath = path.resolve(
      sourceDirectory(import.meta.dirname),
      '../../../../assets/default/default/js/admin-api-docs-bootstrap.js'
    );
    const bootstrap = fs.readFileSync(bootstrapPath, 'utf8');
    expect(bootstrap).to.include("import { init } from './redoc.standalone.js';");
    expect(bootstrap).to.include('disableTelemetry: true');
    expect(bootstrap).to.include('hideDownloadButtons: true');
    expect(bootstrap).to.not.include('Redoc.init');
  });

  it('builds the Redoc module after asset cleaning in both portal asset modes', async function () {
    const configUrl = import.meta.resolve('../../../redbox-dev-tools/src/webpack/portal-webpack.config.js');
    const originalAssetMode = process.env.REDBOX_ASSET_MODE;
    const originalNodeEnv = process.env.NODE_ENV;
    try {
      for (const mode of ['development', 'production']) {
        process.env.REDBOX_ASSET_MODE = mode;
        process.env.NODE_ENV = mode;
        // Use a separate ESM instance for each mode, as mode is read at module initialization.
        const { webpack }: typeof import('../../../redbox-dev-tools/src/webpack/portal-webpack.config.js') =
          await import(configUrl + '?mode=' + mode);
        const assets = webpack.config.find(config => config.name === 'portal-assets')!;
        const docs = webpack.config.find(config => config.name === 'api-docs')!;
        expect(assets.mode).to.equal(mode);
        expect(assets.optimization!.minimize).to.equal(mode === 'production');
        expect(docs.mode).to.equal(mode);
        expect(docs.dependencies).to.include(assets.name);
        expect(docs.entry).to.equal(
          path.resolve(
            sourceDirectory(import.meta.dirname),
            '../../../redbox-dev-tools/config/webpack/redoc-standalone.cjs'
          )
        );
        expect(docs.output!.filename).to.equal('./default/default/js/redoc.standalone.js');
        expect(docs.output!.path).to.equal(assets.output!.path);
        expect(docs.output!.library).to.deep.equal({ type: 'module' });
        expect(docs.output!.clean).to.not.equal(true);
      }
    } finally {
      if (originalAssetMode === undefined) delete process.env.REDBOX_ASSET_MODE;
      else process.env.REDBOX_ASSET_MODE = originalAssetMode;
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });
});
