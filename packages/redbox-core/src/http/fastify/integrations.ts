import type { FastifyRequest, FastifyReply } from 'fastify';
import type { RouteBinding } from './routes.js';
import { readRequest, readAction } from './readActions.js';
import { integrationAdministratorPrelude } from '../actions/integrationGuard.js';
import { formVocabularyPrelude, formVocabularyFailure } from '../actions/formVocabulary.js';
import { formVocabularyRoutes } from '../integrationRoutes.js';
const lookups = new Set(formVocabularyRoutes.map(route => route.controller + '\0' + route.action));
/** Final executable targets retain their shared actor prelude before host validation. */
export async function integrationGuard(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) {
  const facts = readRequest(request),
    { controller, action } = binding.route.declaration;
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
}
