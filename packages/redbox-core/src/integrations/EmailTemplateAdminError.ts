import type { EmailAdminErrorResponse } from '@researchdatabox/sails-ng-common';
import { EmailTemplateConflictError, EmailTemplateError } from './EmailTemplates';

export function mapEmailTemplateAdminError(error: unknown): { status: number; body: EmailAdminErrorResponse } {
  const code = error instanceof EmailTemplateError ? error.code : 'PERSISTENCE';
  const status =
    code === 'FORBIDDEN' || code === 'UNKNOWN_BRAND'
      ? 403
      : ['UNKNOWN_TEMPLATE', 'UNKNOWN_VERSION', 'MISSING_DEFAULT', 'UNKNOWN_RECORD_TYPE', 'PREVIEW_FRAME_UNAVAILABLE'].includes(code)
        ? 404
        : code === 'REVISION_CONFLICT'
          ? 409
          : code === 'LENGTH_LIMIT'
            ? 413
            : ['PERSISTENCE', 'SANITISATION_FAILED'].includes(code)
              ? 500
              : 400;
  const messages: Record<string, string> = {
    FORBIDDEN: 'Access denied or preview record unavailable.',
    UNKNOWN_BRAND: 'Access denied.',
    UNKNOWN_TEMPLATE: 'Unknown email template.',
    UNKNOWN_RECORD_TYPE: 'Unknown record type.',
    INVALID_SCHEMA_TARGET: 'Invalid record type or workflow stage.',
    PREVIEW_FRAME_UNAVAILABLE: 'Preview expired; render the preview again.',
    UNKNOWN_VERSION: 'Unknown email history version.',
    MISSING_DEFAULT: 'Supplied email default is unavailable.',
    REVISION_CONFLICT: 'The template changed; reload before editing.',
    LENGTH_LIMIT: 'The request exceeds an email size limit.',
    INVALID_CONTEXT: 'Preview context or search parameters are invalid.',
    INVALID_TEMPLATE:
      'Invalid template content or request parameters. Reset history cannot be restored; use the supplied default.',
    RENDER_FAILED: 'The template could not be rendered with this context.',
    SANITISATION_FAILED: 'Email HTML sanitisation is unavailable.',
    PERSISTENCE: 'Email template storage is unavailable.',
    INCOMPLETE_TRANSITION: 'This history version was not applied to the live template.',
  };
  return {
    status,
    body: {
      error: { code, message: messages[code] ?? 'Email template operation failed.' },
      diagnostics: error instanceof EmailTemplateError && error.diagnostic ? [{ code, severity: 'error', ...error.diagnostic }] : [],
      ...(error instanceof EmailTemplateConflictError && error.current ? { current: error.current } : {}),
    },
  };
}
