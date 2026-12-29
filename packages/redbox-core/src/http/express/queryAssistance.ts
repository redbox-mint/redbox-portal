import express, { type Request, type RequestHandler, type Router } from 'express';
import { NAMED_QUERY_PREVIEW_LIMITS as limits } from '../../utilities/NamedQueryPreview';
import { assist, type AssistanceInput } from '../actions/queryAssistance';
import { readAction } from './readActions';
import { queryAssistanceRoutes } from '../mutationRoutes';
export { queryAssistanceRoutes };
import { hasVerifiedBearer } from './authentication';
import { httpAction } from './middleware';
import { bindHttpPolicies, pilotPolicyChain, requestContext, resolveEffectivePolicies } from './policies';
import { assistanceHeaders, sendQueryRefusal, sessionQueryCsrf } from './queryContext';
import type { QueryReadHttpInput } from './queryReads';
import { denialResponses } from './responses';

export interface QueryAssistanceInput extends AssistanceInput,
  Pick<QueryReadHttpInput, 'policies' | 'policyConfiguration' | 'csrf'> {}

// Private requests skip both the general chronicle and its body parser. Compare raw
// segments so an encoded slash in a saved name stays inside that parameter.
const paths = queryAssistanceRoutes.map(route => ({
  method: route.method.toUpperCase(), segments: route.path.toLowerCase().split('/'),
}));
export function assistanceRequest(req: Request): boolean {
  const parts = req.path.toLowerCase().replace(/\/$/, '').split('/');
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  return paths.some(path => method === path.method && parts.length === path.segments.length &&
    path.segments.every((part, i) => part.startsWith(':') ? !!parts[i] : parts[i] === part));
}

const parse = express.json({ limit: limits.inputBytes });
export const assistanceParser: RequestHandler = (req, res, next) => {
  if (!assistanceRequest(req)) return next();
  res.set(assistanceHeaders);
  denialResponses.set(req, () => sendQueryRefusal(req, res, 403, { code: 'FORBIDDEN' }));
  if (req.method !== 'POST') return next();
  parse(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return sendQueryRefusal(req, res, 413, { code: 'INPUT_LIMIT' });
    sendQueryRefusal(req, res, 400, { code: 'INVALID_REQUEST' });
  });
};

export function mountQueryAssistance(router: Router, input: QueryAssistanceInput): void {
  const mandatory = pilotPolicyChain.map(name => name.toLowerCase());
  for (const route of queryAssistanceRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const policies = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))], input.policies);
    const csrf = route.action === 'reviewUpdate' ? sessionQueryCsrf(input.csrf) : input.csrf.apiProtect;
    router[route.method](route.path, ...policies, ...(route.csrf ? [csrf] : []),
      httpAction(async (req, res) => {
        const { actor } = requestContext(req);
        if (req.headers.authorization !== undefined && (!actor || !hasVerifiedBearer(req, actor.id, actor.username)))
          return sendQueryRefusal(req, res, 401, { code: 'AUTHENTICATION_REQUIRED' });
        await readAction(req, res, {}, facts => assist(facts, input, route));
      }));
  }
}
