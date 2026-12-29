import { verifiedBrowser } from './observedIdentity';
export { prepareIntegrationIdentity, authenticateIntegrationRequest, verifiedBrowser, verifiedReporter } from './observedIdentity';
import type { FastifyPreparation } from './preparation';
import { apiNoCacheHeaders } from '../apiResponses';
import { selectAdminBody, skipAdminBody } from './adminBodies';
import { sendApiErrors, sendApiValidationErrors } from './responses';
import { requestPathname } from './router';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { RouteBinding } from './routes';
import { readRequest, readAction } from './readActions';
import { integrationAdministratorPrelude } from '../actions/integrationGuard';
import { formVocabularyPrelude, formVocabularyFailure } from '../actions/formVocabulary';
import { formVocabularyRoutes } from '../integrationRoutes';
const lookups = new Set(formVocabularyRoutes.map(route => route.controller + '\0' + route.action));
/** Final executable targets retain their shared actor prelude before host validation. */
export async function integrationGuard(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) {
  const facts = readRequest(request),
    { controller, action } = binding.route.declaration;
  // Both have mandatory native policy chains and private action-specific validation.
  if (controller === 'webservice/ReportingController' || controller === 'webservice/FigshareAdminController') return;
  let result;
  if (lookups.has(controller + '\0' + action)) {
    try {
      formVocabularyPrelude(facts);
    } catch (error) {
      result = formVocabularyFailure(
        { log: { error: () => request.log.error('FORM_VOCABULARY_FAILED') } },
        facts,
        error,
        action
      );
    }
  } else result = integrationAdministratorPrelude(facts);
  if (result) return readAction(request, reply, async () => result, undefined, true);
  if (controller === 'webservice/FigshareVocabularyController' && action === 'updateSource' && !verifiedBrowser(request))
    return reply.code(403).send();
}


export function prepareReportingParser(app: FastifyPreparation, rootContext: string) {
  app.addHook('onRequest', async (request, reply) => {
    const path = (requestPathname(request.raw.url ?? '/') ?? '/').slice(rootContext.length);
    if ((request.method === 'GET' || request.method === 'HEAD') &&
        /^\/[^/]+\/[^/]+\/api\/reporting\/schema\/[^/]+\/?$/i.test(path)) {
      reply.headers(apiNoCacheHeaders);
      return skipAdminBody(request);
    }
    if (request.method !== 'POST' || !/^\/[^/]+\/[^/]+\/api\/reporting\/query\/?$/i.test(path)) return;
    reply.headers(apiNoCacheHeaders);
    selectAdminBody(request, {
      limit: 1024 * 1024, inflate: true,
      reject(status) {
        if (status === 413) sendApiErrors(request, reply, 413, [{ detail: 'Request too large' }]);
        else sendApiValidationErrors(request, reply, [{ path: 'body', message: 'Invalid JSON' }]);
      },
    });
  });
}
