import {
  sanitizeFigshareEndpoint,
  sanitizeFigshareResponse,
  sanitizeFigshareText,
} from '../../services/figshare-v2/diagnostics.js';
import type { IntegrationAuditContext, Services as Audits } from '../../queries/IntegrationAudits.js';
import { type IntegrationAuditAction, IntegrationAuditName } from '../../model/storage/IntegrationAuditModel.js';
import type { FigshareRunContext } from '../../services/figshare-v2/types.js';

export function createFigshareAudit(
  service: Pick<Audits.IntegrationAuditService, 'startAudit' | 'completeAudit' | 'failAudit'> | undefined
) {
  function startFigshareAudit(
    oid: string,
    action: IntegrationAuditAction,
    context: FigshareRunContext,
    requestSummary: Record<string, unknown>,
    parent?: IntegrationAuditContext | null
  ): IntegrationAuditContext | null {
    if (typeof service?.startAudit !== 'function') return null;
    const audit: IntegrationAuditContext = {
      ...service.startAudit(oid, action, {
        integrationName: IntegrationAuditName.figshare,
        brandId: context.brandId,
        triggeredBy: context.triggerSource,
        requestSummary,
        traceId: parent?.traceId,
        parentSpanId: parent?.spanId,
      }),
    };
    // Checkpoint plain JSON; these optional producer fields cannot be undefined.
    for (const key of ['brandId', 'triggeredBy', 'parentSpanId', 'requestSummary'] as const)
      if (audit[key] === undefined) delete audit[key];
    return audit;
  }
  const completeFigshareAudit = (
    context: IntegrationAuditContext | null | undefined,
    details: Record<string, unknown>
  ) => service?.completeAudit?.(context, details);
  const failFigshareAudit = (
    context: IntegrationAuditContext | null | undefined,
    error: unknown,
    details: Record<string, unknown>
  ) => {
    if (!service?.failAudit) return;
    const summary = summarizeFigshareError(error);
    return service.failAudit(context, error, {
      ...details,
      message: sanitizeFigshareText(details.message) ?? summary.errorDetail,
      errorDetail: summary.errorDetail,
      httpStatusCode: summary.statusCode ?? details.httpStatusCode,
      responseSummary: {
        ...(details.responseSummary as Record<string, unknown>),
        error: summary.responseSummary,
      },
    });
  };
  return { startFigshareAudit, completeFigshareAudit, failFigshareAudit };
}

/** Follow explicit causes only; never infer an HTTP status from an error message. */
export function summarizeFigshareError(error: unknown): {
  statusCode?: number;
  errorDetail: string;
  responseSummary: Record<string, unknown>;
} {
  let source = error as {
    statusCode?: number;
    responseBody?: unknown;
    method?: string;
    endpoint?: string;
    cause?: unknown;
    message?: string;
    name?: string;
  };
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 5 && source != null && typeof source === 'object'; depth++) {
    const validStatus =
      typeof source.statusCode === 'number' &&
      Number.isInteger(source.statusCode) &&
      source.statusCode >= 100 &&
      source.statusCode <= 599;
    const response = sanitizeFigshareResponse(source.responseBody);
    const usefulResponse = typeof response === 'string' || response?.code != null || response?.message != null;
    if (validStatus || usefulResponse || !source.cause || seen.has(source)) break;
    seen.add(source);
    source = source.cause as typeof source;
  }
  const statusCode =
    typeof source?.statusCode === 'number' &&
    Number.isInteger(source.statusCode) &&
    source.statusCode >= 100 &&
    source.statusCode <= 599
      ? source.statusCode
      : undefined;
  const body = sanitizeFigshareResponse(source?.responseBody);
  const responseSummary: Record<string, unknown> = typeof body === 'object' ? { ...body } : {};
  if (typeof body === 'string') responseSummary.rawResponseBody = body;
  const method = sanitizeFigshareText(source?.method, 10);
  const endpoint = sanitizeFigshareEndpoint(source?.endpoint);
  if (method) responseSummary.method = method;
  if (endpoint) responseSummary.endpoint = endpoint;
  const explanation = typeof body === 'object' ? body.message : body;
  const context =
    sanitizeFigshareText(source?.message ?? (typeof error === 'string' ? error : undefined)) ??
    'Integration action failed.';
  if (!explanation) {
    responseSummary.errorType = sanitizeFigshareText(source?.name, 100) ?? typeof error;
    responseSummary.message = context;
  }
  return {
    statusCode,
    errorDetail:
      sanitizeFigshareText([context, explanation].filter(Boolean).join(': ')) ?? 'Integration action failed.',
    responseSummary,
  };
}
