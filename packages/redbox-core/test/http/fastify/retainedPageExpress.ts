import sinon from 'sinon';
import * as login from '../../../src/http/express/login';
import * as assets from '../../../src/http/express/pageAssets';
import * as headers from '../../../src/http/express/pageHeaders';
import * as pages from '../../../src/http/express/pages';
import { retainedModules } from './fixtures/retained-f4.cjs';
import { retainedMounts } from './retainedMounts';

/** Use the same F4 page, browser and asset owners for all three retained hosts. */
export async function retainedPageExpress() {
  const reference = retainedModules();
  const requests = sinon.createSandbox();
  return {
    hashes: reference.hashes,
    restoreRequests: () => requests.restore(),
    async close() {
      try {
        requests.restore();
      } finally {
        await reference.close();
      }
    },
    install() {
      try {
        const page = reference.owner('pages');
        const asset = reference.owner('pageAssets');
        // Portal callbacks look these up at request time, after prepare has restored the mounts.
        requests.stub(pages, 'preparePage').callsFake(page.preparePage);
        requests.stub(pages, 'sendPageAuthenticationFailure').callsFake(page.sendPageAuthenticationFailure);
        return retainedMounts(sandbox => [
          sandbox.stub(headers, 'pageResponseHeaders').callsFake(reference.owner('pageHeaders').pageResponseHeaders),
          sandbox.stub(login, 'mountAuthenticationRoutes').callsFake(reference.owner('login').mountAuthenticationRoutes),
          sandbox.stub(pages, 'mountPageRoot').callsFake(page.mountPageRoot),
          sandbox.stub(pages, 'mountPageRoutes').callsFake(page.mountPageRoutes),
          sandbox.stub(pages, 'mountPageNotFound').callsFake(page.mountPageNotFound),
          sandbox.stub(assets, 'mountBrandingDeliveryRoutes').callsFake(asset.mountBrandingDeliveryRoutes),
          sandbox.stub(assets, 'mountDynamicPageAssets').callsFake(asset.mountDynamicPageAssets),
          sandbox.stub(assets, 'mountStaticPageArtifacts').callsFake(asset.mountStaticPageArtifacts),
        ]);
      } catch (error) {
        requests.restore();
        throw error;
      }
    },
  };
}
