import type { ApiRouteDefinition } from '../../api-routes/types';
import { safeApiVersion } from '../apiResponses';
import { referenceData, referenceErrors, referenceValidationErrors, type ReferenceRequest } from './reference';
import { reportingQuerySchema } from '../../reporting/query';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PathRules } from '../../authorization/PathRules';
import { ReportingError, type ReportingApi, type ReportingPrincipal } from '../../reporting/types';
export interface ReportingInput {
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
  reporting: {
    resolvePrincipal(brand: string, id: string): Promise<ReportingPrincipal>;
    service: ReportingApi;
  };
  translate(key: string, brand: string, language: string): string;
}

const statuses = {
  INVALID_QUERY: 400, AUTHENTICATION_REQUIRED: 401, FORBIDDEN: 403,
  NOT_FOUND: 404, LIMIT_EXCEEDED: 413, UNAVAILABLE: 503,
} satisfies Record<ReportingError['code'], number>;

export async function report(input: ReportingInput, req: ReferenceRequest,
  contract: Pick<ApiRouteDefinition, 'request'>, action: 'schema' | 'query',
  transport: { path: string; authenticated: boolean; json: boolean; branding?: string; portal?: string; language?: string }) {
  const { actor, brand, portal } = req.context;
  try {
    if (!actor?.id || !actor.username || !transport.authenticated)
      throw new ReportingError('AUTHENTICATION_REQUIRED');
    if (!brand.name || brand.name !== req.params.branding || portal !== req.params.portal ||
        (transport.branding !== undefined && transport.branding !== brand.name) ||
        (transport.portal !== undefined && transport.portal !== portal)) throw new ReportingError('FORBIDDEN');
    const rules = input.pathRules.getRulesFromPath(transport.path, brand);
    if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name))
      throw new ReportingError('FORBIDDEN');

    // Never echo Zod messages containing unrecognized caller keys or values.
    if (Object.keys(req.query).some(key => key !== 'apiVersion' && key !== 'apiversion'))
      return referenceValidationErrors(req, [{ path: 'query', message: 'Invalid reporting parameters' }]);
    if (action === 'query' && !transport.json)
      return referenceValidationErrors(req, [{ path: 'body', message: 'Expected JSON' }]);
    const validated = validateApiRouteRequest(req, { request: { ...contract.request, strictInput: true } });
    if (!validated.valid) return referenceValidationErrors(req, validated.issues.map(issue => ({
      path: issue.path, message: 'Invalid reporting request',
    })));

    const principal = await input.reporting.resolvePrincipal(brand.name, actor.id);
    if (principal.user.id !== actor.id || principal.user.username !== actor.username ||
        (actor.type !== undefined && principal.user.type !== actor.type))
      throw new ReportingError('AUTHENTICATION_REQUIRED');
    const currentRules = input.pathRules.getRulesFromPath(transport.path, brand);
    if (principal.brand.id !== brand.id || principal.brand.name !== brand.name ||
        !principal.roles.length || !principal.roles.every(role => {
          const owner = typeof role.branding === 'object' ? role.branding?.id : role.branding;
          return owner === brand.id && principal.brand.roles.some(local => local.id === role.id);
        }) || !currentRules?.length || !input.pathRules.canRead(currentRules, principal.roles, brand.name))
      throw new ReportingError('FORBIDDEN');

    switch (action) {
      case 'schema':
        return referenceData(req, await input.reporting.service.getReportingSchema(
          principal, { recordType: String(validated.params?.recordType) }, { channel: 'rest' }));
      case 'query':
        const parsed = reportingQuerySchema.safeParse(validated.body);
        if (!parsed.success) return referenceValidationErrors(req, [{ path: 'body', message: 'Invalid reporting request' }]);
        return referenceData(req, await input.reporting.service.execute(
          principal, parsed.data, { channel: 'rest' }));
      default:
        throw new ReportingError('UNAVAILABLE');
    }
  } catch (error) {
    const code = error instanceof ReportingError && typeof error.code === 'string' && Object.hasOwn(statuses, error.code)
      ? error.code : 'UNAVAILABLE';
    const detail = 'Reporting request could not be completed.';
    if (safeApiVersion(req) === '1.0') return referenceErrors(req, statuses[code], [{ title: code, detail }]);
    const language = transport.language;
    let translated = detail;
    try {
      translated = input.translate(detail, String(req.params.branding), typeof language === 'string' ? language : 'en');
    } catch {
      // A translation outage must not replace the safe domain error.
    }
    return referenceErrors(req, statuses[code], [{ code, detail: translated }]);
  }
}
