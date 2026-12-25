import { webpack } from '../../src/config/webpack.config';
import fs from 'node:fs';
import path from 'node:path';

import * as sinon from 'sinon';

import { BrandingDelivery } from '../../src/http/express/brandingDelivery';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { auth } from '../../src/config/auth.config';
import { pageRoutes } from '../../src/http/express/pages';
import { brandingDeliveryRoutes } from '../../src/http/express/pageAssets';
import { createSinonStubLogger } from '../logger.test';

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

  it('requires an explicit application configuration for delivery', function () {
    expect(() => new BrandingDelivery({} as ConstructorParameters<typeof BrandingDelivery>[0])).to.throw(
      TypeError, 'API route configuration is required'
    );
  });

  it('wires the branded admin docs routes to the expected controllers', function () {
    expect(pageRoutes.find(route => route.path === '/:branding/:portal/admin/api-docs')).to.deep.include({
      controller: 'RenderViewController',
      action: 'render',
      view: 'admin/api-docs',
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
    const req = { params: { branding: 'default', portal: 'rdmp' }, headers: {} };
    const res = {
      contentType: sinon.stub(),
      send: sinon.stub().returnsThis(),
    } as any;

    await controller.renderSwaggerJSON(req, res);

    expect((res as any).contentType.calledOnceWithExactly('application/json')).to.equal(true);
    const doc = JSON.parse(String((res as any).send.firstCall.args[0]));
    expect(doc.paths).to.have.property('/default/rdmp/api/users');
    expect(doc.paths).to.not.have.property('/{branding}/{portal}/api/users');
  });

  it('keeps the EJS view self-contained and local to the portal', function () {
        const viewPath = path.resolve(__dirname, '../../../../views/default/default/admin/api-docs.ejs');
        const contents = fs.readFileSync(viewPath, 'utf8');

        expect(contents).to.include("include('layout/start.ejs')");
        expect(contents).to.include('<iframe');
        expect(contents).to.include('/admin/api-docs/reference');
        const reference = fs.readFileSync(path.resolve(__dirname, '../../../../views/default/default/admin/api-docs-reference.ejs'), 'utf8');
        expect(reference).to.include('<!doctype html>');
        expect(reference).to.include('contentSecurityPolicyNonce');
        expect(reference).to.include('/default/default/js/admin-api-docs-init.js');
        expect(reference).to.include('/default/default/js/admin-api-docs-load.js');
        expect(reference).to.include('/admin/api-docs/openapi.json');
        expect(reference).to.not.include('src="/default/default/js/redoc.standalone.js');
        expect(reference).to.not.include('cdn.redoc.ly');
    });

    it('loads the Redoc 3 ES module bundle through a module bootstrap', function () {
        const viewPath = path.resolve(__dirname, '../../../../views/default/default/admin/api-docs-reference.ejs');
        const view = fs.readFileSync(viewPath, 'utf8');
        expect(view).to.not.match(/js\/redoc\.standalone\.js" type="module"/);
        expect(view).to.match(/js\/admin-api-docs-load\.js" type="module"/);

        const bootstrapPath = path.resolve(__dirname, '../../../../assets/default/default/js/admin-api-docs-bootstrap.js');
        const bootstrap = fs.readFileSync(bootstrapPath, 'utf8');
        expect(bootstrap).to.include("import { init } from './redoc.standalone.js';");
        expect(bootstrap).to.include('disableTelemetry: true');
        expect(bootstrap).to.include('hideDownloadButtons: true');
        expect(bootstrap).to.not.include('Redoc.init');
    });


  it('copies the redoc bundle into the webpack public output', function () {
        const assets = webpack.config.find(config => config.name === 'portal-assets');
        const docs = webpack.config.find(config => config.name === 'api-docs');

        expect(docs).to.not.equal(undefined);
        expect(docs!.entry).to.equal(path.resolve(__dirname, '../../browser/redoc-standalone.js'));
        expect(docs!.output!.filename).to.equal('./default/default/js/redoc.standalone.js');
        expect(docs!.output!.path).to.equal(assets!.output!.path);
        expect(docs!.output!.library).to.deep.equal({ type: 'module' });
        expect(docs!.dependencies).to.include(assets!.name);
        expect(docs!.output!.clean).to.not.equal(true);
  });
});
