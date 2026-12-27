import { checkGeneration, generationError, jobHeaders } from './generationLaunch';
import { exportGuard } from './exportJobs';
import { generationLaunchRoutes, exportJobRoutes } from '../mutationRoutes';
import type { GenerationInput } from '../actions/generationLaunch';
import { bulkAccess } from '../actions/bulkDeletedRecords';
import { partyAccess, privateHeaders, relatedFailure, type PartyInput } from '../actions/recordActions';
import { PARTY_CSV_MAX_BYTES } from '../../records/PartyImport';
import { selectAdminBody } from './adminBodies';
import { NativeParserError } from './parsers';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { FastifyPreparation } from './preparation';
import type { RouteBinding } from './routes';
import { readRequest, readAction } from './readActions';
import { recordMutationPrelude, recordMutationFailure } from '../actions/recordMutations';
import { recordMetadataActorPrelude } from '../actions/recordMetadata';
import { assistancePrelude, type AssistanceInput } from '../actions/queryAssistance';
import { queryWritePrelude } from '../actions/queryWrites';
import { harvestMutationPrelude } from '../actions/harvestMutations';
import { configurationWritePrelude, configurationWriteFailure } from '../actions/configurationWrites';
import { configurationWriteRoutes, queryAssistanceRoutes, queryWriteRoutes, harvestMutationRoutes } from '../mutationRoutes';

const queryControllers = new Set(queryWriteRoutes.map(route => route.controller));
/** Shared preludes stay ahead of declared validation and extension dispatch.
 * Ownership is selected from final resolved executable targets, including aliases. */
export async function mutationGuard(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply,
  accessInput: Pick<AssistanceInput, 'rootContext'> & Pick<GenerationInput, 'pathRules'> & Pick<PartyInput, 'isAdmin'>
) {
  const { controller, action } = binding.route.declaration;
  const facts = readRequest(request);
  const generation = generationLaunchRoutes.find(row => row.controller === controller && row.action === action);
  if (generation) {
    try { checkGeneration(request, accessInput, generation.action); }
    catch (error) { return generationError(request, reply, error); }
    return;
  }
  if (exportJobRoutes.some(row => row.controller === controller && row.action === action))
    return exportGuard(request, reply, action);
  let result;
  if (controller === 'PartyImportController') {
    const access = partyAccess(facts, accessInput);
    if ('status' in access) result = access;
  } else if (controller === 'RecordController' && action === 'bulkDeletedRecords') {
    const access = bulkAccess(facts);
    if ('status' in access) result = access;
  } else if ((controller === 'RecordController' && action === 'resolveRelatedMetadata') ||
             (controller === 'webservice/RecordController' && action === 'getResolved')) {
    const actor = facts.context.actor;
    if (!actor || (action === 'resolveRelatedMetadata' && !facts.browserSession(actor)))
      result = relatedFailure(facts, 403);
  } else if (queryAssistanceRoutes.some(route => route.controller === controller && route.action === action)) {
    const access = assistancePrelude(facts, accessInput);
    if ('status' in access) result = access;
  } else if (configurationWriteRoutes.some(row => row.controller === controller && row.action === action)) {
    try {
      configurationWritePrelude(facts, action);
    } catch (error) {
      result = configurationWriteFailure(
        facts,
        error,
        controller.includes('DashboardConfigController'),
        !binding.route.declaration.path.includes('/api/'),
        action,
        controller === 'TranslationController'
      );
    }
  } else if (queryControllers.has(controller)) result = queryWritePrelude(facts);
  else if (harvestMutationRoutes.some(route => route.controller === controller && route.action === action))
    result = harvestMutationPrelude(facts);
  else if (controller === 'ActionController') result = recordMetadataActorPrelude(facts);
  else {
    try {
      result = recordMutationPrelude(facts);
    } catch (error) {
      result = recordMutationFailure(
        { log: { error: () => request.log.error('RECORD_MUTATION_FAILED') } },
        facts,
        error
      );
    }
  }
  if (result) return readAction(request, reply, async () => result, undefined, true);
}

/** Call on the owned request view before parsing and before the policy chain. */
export function prepareRecordMutation(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) {
  const { controller, action } = binding.route.declaration;
  if (exportJobRoutes.some(row => row.controller === controller && row.action === action) ||
      generationLaunchRoutes.some(row => row.controller === controller && row.action === action)) {
    reply.headers(jobHeaders);
    return;
  }
  if (controller === 'PartyImportController') {
    reply.headers(privateHeaders);
    if (request.method === 'POST' &&
        request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() === 'application/json') {
      selectAdminBody(request, {
        limit: 6 * PARTY_CSV_MAX_BYTES + 4096,
        inflate: true,
        reject(status) {
          throw new NativeParserError(status === 413 || status === 415 ? status : 400);
        },
      });
    }
  } else if ((controller === 'RecordController' && action === 'resolveRelatedMetadata') ||
             (controller === 'webservice/RecordController' && action === 'getResolved')) {
    reply.headers(privateHeaders);
  }
}

/** Export ownership precedes CSRF. Invoke after the configured policy chain. */
export function beforeMutationCsrf(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) {
  const { controller, action } = binding.route.declaration;
  if (exportJobRoutes.some(row => row.controller === controller && row.action === action))
    return exportGuard(request, reply, action);
}

/** Install after ordinary response policies, including on parser and guard failures. */
export function prepareJobPrivacy(app: FastifyPreparation) {
  app.addHook('onSend', async (request, reply, payload) => {
    const binding = (request.routeOptions.config as { redboxRoute?: RouteBinding }).redboxRoute;
    const target = binding?.route.declaration;
    if (target && (target.controller === 'GenerationController' ||
        exportJobRoutes.some(row => row.controller === target.controller && row.action === target.action)))
      reply.headers(jobHeaders);
    return payload;
  });
}
