import * as figshareRecords from '../../../src/http/express/figshareRecords';
import * as reporting from '../../../src/http/express/reporting';
import { retainedModules } from './fixtures/retained-f3.cjs';
import { retainedMounts } from './retainedMounts';
import type { Router, RequestHandler } from 'express';
import * as vocabularyAdministration from '../../../src/http/express/vocabularyAdministration';
import * as vocabularyIntegrations from '../../../src/http/express/vocabularyIntegrations';
import * as brandingOperations from '../../../src/http/express/brandingOperations';
import * as figshareAdministration from '../../../src/http/express/figshareAdministration';
import * as formVocabulary from '../../../src/http/express/formVocabulary';
import * as integrationOperations from '../../../src/http/express/integrationOperations';
import * as pageAssets from '../../../src/http/express/pageAssets';
/** Insert test middleware at the real registered action boundary. Production
 * declarations, ordered policies, CSRF and original action handlers are retained. */
function decorateMount<Input>(mount: (router: Router, input: Input) => void, beforeAction?: RequestHandler) {
  return (router: Router, input: Input) => {
    const boundary = beforeAction
      ? new Proxy(router, {
          get(target, key, receiver) {
            const value = Reflect.get(target, key, receiver);
            if (!['get', 'post', 'put', 'patch', 'delete'].includes(String(key))) return value;
            return (...args: unknown[]) => {
              args.splice(args.length - 1, 0, beforeAction);
              return Reflect.apply(value, target, args);
            };
          },
        })
      : router;
    mount(boundary, input);
  };
}
/** Equivalent boundary for the extracted Express host, without substituting actions. */
export function integrationExpressActionHook(beforeAction: RequestHandler) {
  const mounts = {
    figshareRecords: figshareRecords.mountFigshareRecords,
    reporting: reporting.mountReporting,
    vocabularyAdministration: vocabularyAdministration.mountVocabularyAdministrationRoutes,
    vocabularyIntegrations: vocabularyIntegrations.mountVocabularyIntegrationRoutes,
    brandingOperations: brandingOperations.mountBrandingOperationRoutes,
    figshareAdministration: figshareAdministration.mountFigshareAdministrationRoutes,
    formVocabulary: formVocabulary.mountFormVocabularyRoutes,
    integrationOperations: integrationOperations.mountIntegrationOperationRoutes,
  };
  return retainedMounts(sandbox => [
    sandbox.stub(figshareRecords, 'mountFigshareRecords').callsFake(decorateMount(mounts.figshareRecords, beforeAction)),
    sandbox.stub(reporting, 'mountReporting').callsFake(decorateMount(mounts.reporting, beforeAction)),
    sandbox
      .stub(vocabularyAdministration, 'mountVocabularyAdministrationRoutes')
      .callsFake(decorateMount(mounts.vocabularyAdministration, beforeAction)),
    sandbox
      .stub(vocabularyIntegrations, 'mountVocabularyIntegrationRoutes')
      .callsFake(decorateMount(mounts.vocabularyIntegrations, beforeAction)),
    sandbox
      .stub(brandingOperations, 'mountBrandingOperationRoutes')
      .callsFake(decorateMount(mounts.brandingOperations, beforeAction)),
    sandbox
      .stub(figshareAdministration, 'mountFigshareAdministrationRoutes')
      .callsFake(decorateMount(mounts.figshareAdministration, beforeAction)),
    sandbox
      .stub(formVocabulary, 'mountFormVocabularyRoutes')
      .callsFake(decorateMount(mounts.formVocabulary, beforeAction)),
    sandbox
      .stub(integrationOperations, 'mountIntegrationOperationRoutes')
      .callsFake(decorateMount(mounts.integrationOperations, beforeAction)),
  ]);
}

export async function retainedIntegrationExpress(beforeAction?: RequestHandler) {
  const reference = retainedModules();
  return {
    hashes: reference.hashes,
    close: reference.close,
    install: () => retainedMounts(sandbox => {
      const records = reference.owner('figshareRecords');
      const reports = reference.owner('reporting');
      sandbox.replace(reporting, 'reportingParser', reports.reportingParser);
      return [
        sandbox.stub(figshareRecords, 'createFigshareBoundary').callsFake(records.createFigshareBoundary),
        sandbox.stub(figshareRecords, 'mountFigshareRecords').callsFake(decorateMount(records.mountFigshareRecords, beforeAction)),
        sandbox.stub(reporting, 'mountReporting').callsFake(decorateMount(reports.mountReporting, beforeAction)),
        sandbox.stub(pageAssets, 'mountBrandingDeliveryRoutes').callsFake(reference.mount('pageAssets', 'mountBrandingDeliveryRoutes')),
        sandbox
          .stub(formVocabulary, 'mountFormVocabularyRoutes')
          .callsFake(
            decorateMount(reference.mount('formVocabulary', 'mountFormVocabularyRoutes'), beforeAction)
          ),
        sandbox
          .stub(vocabularyAdministration, 'mountVocabularyAdministrationRoutes')
          .callsFake(
            decorateMount(
              reference.mount('vocabularyAdministration', 'mountVocabularyAdministrationRoutes'),
              beforeAction
            )
          ),
        sandbox
          .stub(vocabularyIntegrations, 'mountVocabularyIntegrationRoutes')
          .callsFake(
            decorateMount(
              reference.mount('vocabularyIntegrations', 'mountVocabularyIntegrationRoutes'),
              beforeAction
            )
          ),
        sandbox
          .stub(brandingOperations, 'mountBrandingOperationRoutes')
          .callsFake(
            decorateMount(
              reference.mount('brandingOperations', 'mountBrandingOperationRoutes'),
              beforeAction
            )
          ),
        sandbox
          .stub(figshareAdministration, 'mountFigshareAdministrationRoutes')
          .callsFake(
            decorateMount(
              reference.mount('figshareAdministration', 'mountFigshareAdministrationRoutes'),
              beforeAction
            )
          ),
        sandbox
          .stub(integrationOperations, 'mountIntegrationOperationRoutes')
          .callsFake(
            decorateMount(
              reference.mount('integrationOperations', 'mountIntegrationOperationRoutes'),
              beforeAction
            )
          ),
      ];
    }),
  };
}
