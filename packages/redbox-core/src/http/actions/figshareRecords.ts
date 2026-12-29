import { randomUUID } from 'node:crypto';
import type { ApiRouteDefinition } from '../../api-routes/types';
import { jsonResult, type ReferenceRequest } from './reference';
import { figshareAdminSnapshotInput } from '../../api-routes/groups/figshare-admin';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { createWebAdministration } from '../../integrations/figshare/web-administration';
import { FigshareAdminError } from '../../services/figshare-v2/admin-decision';
import { failures, isAdminFailure } from '../../services/figshare-v2/admin-failures';
import { inspectionSchema, outcomeSchema, queueSchema, reconciliationSchema, reviewSchema } from '../../services/figshare-v2/admin-panel';
const headers = { 'Cache-Control': 'private, no-store' };
export interface FigshareRecordsInput {
  administration(): ReturnType<typeof createWebAdministration>;
  translate(brand: string, language: string, key: string): string;
  diagnostic(correlationId: string): void;
  adminId(id: string, name: string): string | undefined;
}
export async function figshareRecord(input: FigshareRecordsInput, req: ReferenceRequest,
  route: Pick<ApiRouteDefinition, 'request'>, action: 'queue' | 'inspect' | 'preview' | 'apply' | 'outcome' | 'reconcile',
  url: string, verified: boolean) {
  const { actor, brand, portal } = req.context;
  function refuse(code: keyof typeof failures) {
    const correlationId = randomUUID();
    const [status, key] = failures[code];
    let title = 'Figshare administration unavailable';
    try {
      const brand = req.context.brand.name;
      const language = req.session && typeof req.session === 'object' && Reflect.get(req.session, 'langCode');
      if (brand) title = input.translate(brand, typeof language === 'string' ? language : 'en', key) || title;
    } catch { /* Never forward translation failures. */ }
    if (code === 'service_unavailable') {
      try { input.diagnostic(correlationId); } catch { /* Logging must not change the refusal. */ }
    }
    return jsonResult({ errors: [{ code, title }], meta: { correlationId } }, status,
      { ...headers, 'X-Correlation-ID': correlationId });
  }
  if (!actor || !brand.name || !verified || brand.name !== req.params.branding || portal !== req.params.portal)
    return refuse('unauthenticated');
  try {
    const admin = input.adminId(brand.id, brand.name);
    if (!admin || !actor.roles.some(role => role.id === admin && role.brandId === brand.id)) return refuse('forbidden_role');
    const principal = { brandId: brand.id, brandName: brand.name, userId: actor.id, username: actor.username };
    // Read the full query, including repeated names beyond the framework parser's key limit.
    const start = url.indexOf('?');
    const raw = start < 0 ? '' : url.slice(start); // URLSearchParams consumes the first '?' itself.
    try { decodeURIComponent(raw); } catch { return refuse('invalid_input'); }
    const params = new URLSearchParams(raw);
    if (params.size !== new Set(params.keys()).size) return refuse('invalid_input');
    const validated = validateApiRouteRequest({
      params: req.params, headers: req.headers, body: req.body, query: Object.fromEntries(params),
    }, route);
    if (!validated.valid) return refuse('invalid_input');
    const { body, query } = validated;
    const oid = validated.params.oid ?? '';
    if (typeof oid !== 'string') return refuse('invalid_input');
    try {
      const domain = input.administration();
      let data;
      switch (action) {
        case 'queue': data = queueSchema.parse(await domain.queue(principal, query)); break;
        case 'inspect': data = inspectionSchema.parse(await domain.inspect(principal, oid)); break;
        case 'reconcile':
          data = reconciliationSchema.parse(await domain.reconcile(principal, oid, figshareAdminSnapshotInput.parse(body).snapshot));
          break;
        case 'preview': data = reviewSchema.parse(await domain.preview(principal, oid, body)); break;
        case 'apply': {
          const result = outcomeSchema.parse(await domain.apply(principal, oid, body));
          if (result.state === 'expired') return refuse('preview_expired');
          if (result.state === 'rejected') return refuse(result.code);
          data = result;
          break;
        }
        case 'outcome': data = outcomeSchema.parse(await domain.outcome(principal, oid, body)); break;
        default: return refuse('service_unavailable');
      }
      return jsonResult({ data, meta: {} }, 200, headers);
    } catch (error) {
      return refuse(error instanceof FigshareAdminError && typeof error.code === 'string' && isAdminFailure(error.code)
        ? error.code : 'service_unavailable');
    }
  } catch {
    return refuse('service_unavailable');
  }
}
