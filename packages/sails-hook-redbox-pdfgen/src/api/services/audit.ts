// Hook-local audit labels and optional injected audit operations.
// Missing audit support remains non-blocking for PDF generation.

import type { IntegrationAuditAction, IntegrationAuditName } from '@researchdatabox/redbox-core/extensions/storage';

// Hook-local labels — the source of truth for PDF audit identifiers. Other
// hooks should follow the same `*Audit.ts` template; there is no central
// registration step.
export const PdfIntegrationAuditName = 'pdf' as IntegrationAuditName;

export const PdfIntegrationAuditAction = {
  generatePdf: 'generatePdf', // emitted per attempt
  generatePdfTrigger: 'generatePdfTrigger', // parent span linking attempts
} as const;
export type PdfIntegrationAuditAction = (typeof PdfIntegrationAuditAction)[keyof typeof PdfIntegrationAuditAction];

import type { PDFDependencies } from '../../dependencies';
type Audit = PDFDependencies['audit'];
export type IntegrationAuditContext = ReturnType<Audit['startAudit']>;
type StartAuditOpts = NonNullable<Parameters<Audit['startAudit']>[2]>;

export function createPdfAudit(service?: Audit) {
  function getAuditService(): Audit | undefined {
    return service;
  }

  /**
   * Starts an audit span for a PDF action. Returns `null` if the injected
   * `IntegrationAuditService` has not been wired up, or if the audit service
   * itself fails, so PDF generation remains non-blocking.
   */
  function startPdfAudit(
    oid: string,
    action: PdfIntegrationAuditAction,
    opts: StartAuditOpts = {},
    parentAuditCtx?: IntegrationAuditContext | null
  ): IntegrationAuditContext | null {
    const service = getAuditService();
    if (typeof service?.startAudit !== 'function') {
      return null;
    }
    const mergedOpts: StartAuditOpts = {
      integrationName: PdfIntegrationAuditName as IntegrationAuditName,
      ...opts,
    };
    if (parentAuditCtx != null) {
      mergedOpts.traceId = mergedOpts.traceId ?? parentAuditCtx.traceId;
      mergedOpts.parentSpanId = mergedOpts.parentSpanId ?? parentAuditCtx.spanId;
    }
    try {
      return service.startAudit(oid, action as IntegrationAuditAction, mergedOpts);
    } catch {
      return null;
    }
  }

  function completePdfAudit(ctx: IntegrationAuditContext | null | undefined, details: Record<string, unknown>): void {
    const service = getAuditService();
    if (typeof service?.completeAudit === 'function') {
      try {
        void Promise.resolve(service.completeAudit(ctx, details)).catch(() => {});
      } catch {
        // Audit failures must never turn a successful PDF generation into an error.
      }
    }
  }

  function failPdfAudit(
    ctx: IntegrationAuditContext | null | undefined,
    error: unknown,
    details: Record<string, unknown>
  ): void {
    const service = getAuditService();
    if (typeof service?.failAudit === 'function') {
      try {
        void Promise.resolve(service.failAudit(ctx, error, details)).catch(() => {});
      } catch {
        // The original PDF error is the one callers should observe.
      }
    }
  }

  return { startPdfAudit, completePdfAudit, failPdfAudit };
}
