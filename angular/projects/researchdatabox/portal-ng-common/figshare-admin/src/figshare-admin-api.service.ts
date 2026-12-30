import { APP_BASE_HREF } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Inject, Injectable } from '@angular/core';
import { defer, distinctUntilChanged, map, Observable, switchMap, timeout } from 'rxjs';
import { ConfigService } from '@researchdatabox/portal-ng-common';
import { HttpClientService } from '@researchdatabox/portal-ng-common';
import { UtilityService } from '@researchdatabox/portal-ng-common';
import { CorrectionDetails, validFigshareId, validReference } from './figshare-admin-actions';
import {
  DraftReconciliation,
  FigshareCorrection,
  FigshareInspection,
  FigshareOutcome,
  FigsharePreview,
  FigsharePreviewInput,
  FigshareQueueFilters,
  FigshareQueuePage,
} from '@researchdatabox/portal-ng-common';

@Injectable({ providedIn: 'root' })
export class FigshareAdminApiService extends HttpClientService {
  readonly portalContext$ = this.configService.portalContext$.pipe(distinctUntilChanged());

  constructor(http: HttpClient, @Inject(APP_BASE_HREF) root: string, utility: UtilityService, config: ConfigService) {
    super(http, root, utility, config);
  }

  override async waitForInit() {
    await super.waitForInit();
    this.enableCsrfHeader();
    return this;
  }

  // Keep HttpClient's subscription cancellable, including while config is loading.
  queue(filters: FigshareQueueFilters, limit: number, cursor?: string): Observable<FigshareQueuePage> {
    const params = { ...filters, limit, ...(cursor ? { cursor } : {}) };
    return defer(() => this.waitForInit()).pipe(
      switchMap(() =>
        this.http.get<{ data: FigshareQueuePage }>(this.recordsUrl(), { params, context: this.httpContext })
      ),
      map(({ data }) => {
        if (!Array.isArray(data?.rows) || typeof data.partial !== 'boolean') throw new Error();
        const rows = data.rows.map(row => (/ReDBox draft /i.test(row.title ?? '') ? { ...row, title: null } : row));
        return { ...data, rows };
      })
    );
  }

  inspect(oid: string): Observable<FigshareInspection> {
    return defer(() => this.waitForInit()).pipe(
      switchMap(() => this.http.get<{ data: FigshareInspection }>(this.recordUrl(oid), { context: this.httpContext })),
      map(({ data }) => {
        if (data?.summary?.oid !== oid || !data.snapshot) throw new Error();
        if (/ReDBox draft /i.test(data.summary.title ?? '')) {
          return { ...data, summary: { ...data.summary, title: null } };
        }
        return data;
      })
    );
  }

  reconcile(oid: string, snapshot: string): Observable<DraftReconciliation> {
    return defer(() => this.waitForInit()).pipe(
      switchMap(() =>
        this.http.post<{ data: DraftReconciliation }>(
          this.recordUrl(oid) + '/reconcile',
          { snapshot },
          { context: this.httpContext }
        )
      ),
      map(({ data }) => {
        switch (data?.outcome) {
          case 'none':
            return { outcome: 'none' } as const;
          case 'unique':
            if (validFigshareId(data.articleId)) {
              return { outcome: 'unique', articleId: data.articleId } as const;
            }
            break;
          case 'ambiguous':
            if (Number.isSafeInteger(data.count) && data.count >= 2)
              return { outcome: 'ambiguous', count: data.count } as const;
        }
        throw new Error();
      })
    );
  }

  currentUsername(): Observable<string> {
    return defer(() => this.waitForInit()).pipe(
      switchMap(() =>
        this.http.get<{ user: { username: string } }>(this.brandingAndPortalUrl + '/user/info', {
          context: this.httpContext,
        })
      ),
      timeout(60000),
      map(data => {
        const username = data?.user?.username;
        if (typeof username !== 'string' || !username) throw new Error();
        return username;
      })
    );
  }

  preview(
    oid: string,
    details: CorrectionDetails,
    draft: Omit<FigsharePreviewInput, 'action'>
  ): Observable<FigsharePreview> {
    const input = { ...draft, action: details.action };
    return this.post<FigsharePreview>(oid, 'previews', input).pipe(
      map(data => {
        if (
          data?.target?.oid !== oid ||
          data.action !== input.action ||
          typeof data.actor !== 'string' ||
          !data.actor ||
          !validReference(data.previewId) ||
          !Number.isFinite(Date.parse(data.expiresAt)) ||
          !data.before ||
          !data.after ||
          !Array.isArray(data.checks) ||
          !Array.isArray(data.warnings) ||
          !details.validate(data, input.arguments)
        )
          throw new Error();
        if (/ReDBox draft /i.test(data.target.title ?? '')) {
          return { ...data, target: { ...data.target, title: null } };
        }
        return data;
      })
    );
  }

  apply(oid: string, previewId: string, details: CorrectionDetails) {
    return this.post<FigshareOutcome>(oid, 'apply', { previewId }).pipe(map(data => validateOutcome(data, details)));
  }

  outcome(oid: string, previewId: string, details: CorrectionDetails) {
    return this.post<FigshareOutcome>(oid, 'outcome', { previewId }).pipe(map(data => validateOutcome(data, details)));
  }

  private post<T>(oid: string, operation: string, body: object) {
    return defer(() => this.waitForInit()).pipe(
      switchMap(() =>
        this.http.post<{ data: T }>(this.recordUrl(oid) + '/' + operation, body, { context: this.httpContext })
      ),
      timeout(60000),
      map(({ data }) => data)
    );
  }

  private recordsUrl() {
    return `${this.brandingAndPortalUrl}/api/figshare-admin/records`;
  }

  private recordUrl(oid: string) {
    return `${this.recordsUrl()}/${encodeURIComponent(oid)}`;
  }
}

function validateOutcome(data: FigshareOutcome, details: CorrectionDetails) {
  switch (data?.state) {
    case 'applied':
      if (data.effect === details.effect && data.refresh === true && validReference(data.correctionRef)) return data;
      break;
    case 'rejected':
    case 'expired':
    case 'pending':
    case 'unresolved':
      return data;
  }
  // An unreadable apply response is ambiguous. Look it up just like a lost response.
  throw new Error();
}

const errorKeys = new Map<string, string>([
  ['invalid_input', 'error-invalid-input'],
  ['unauthenticated', 'error-session-expired'],
  ['csrf_invalid', 'error-csrf'],
  ['forbidden_role', 'error-forbidden'],
  ['record_not_found', 'error-not-found'],
  ['preview_expired', 'error-preview-expired'],
  ['lease_active', 'block-lease-active'],
  ['missing_sync_policy', 'block-missing-sync-policy'],
  ['unresolved_create', 'block-uncertain-legacy-create'],
  ['action_unavailable', 'error-action-unavailable'],
  ['service_unavailable', 'error-unavailable'],
  ['stale_snapshot', 'error-stale'],
  ['evidence_unmet', 'error-evidence-unmet'],
  ['no_publication', 'block-no-publication'],
  ['return_unconfirmed', 'error-return-unconfirmed'],
  ['newer_version_visible', 'error-newer-version-visible'],
  ['curation_locked', 'block-curation'],
  ['article_mismatch', 'error-article-mismatch'],
  ['receipt_mismatch', 'block-receipt-mismatch'],
  ['pending_file_delete', 'block-pending-file-delete'],
  ['file_identity_unknown', 'block-file-identity-unknown'],
  ['file_descriptor_mismatch', 'block-file-mismatch'],
  ['file_id_mismatch', 'block-file-id-mismatch'],
  ['file_not_completed', 'block-file-not-completed'],
  ['file_completed', 'block-file-completed'],
  ['metadata_mismatch', 'block-metadata-mismatch'],
  ['pending_metadata', 'block-pending-metadata'],
  ['account_mismatch', 'block-account-mismatch'],
  ['owner_mismatch', 'block-owner-mismatch'],
  ['duplicate_binding', 'block-duplicate-binding'],
  ['article_inaccessible', 'error-inaccessible'],
  ['configuration_unavailable', 'block-config-unavailable'],
  ['provider_unavailable', 'error-provider-unavailable'],
  ['feature_disabled', 'error-disabled'],
  ['rate_limited', 'error-rate-limited'],
]);

const returnErrors = new Map<string, string>([
  ['evidence_unmet', 'error-return-evidence'],
  ['article_inaccessible', 'error-return-inaccessible'],
]);

const bindingErrors = new Map<string, string>([
  ['owner_mismatch', 'error-owner-account'],
  ['author_user_id', 'error-owner-account'],
  ['owner_id_required', 'block-owner-required'],
  ['same_article', 'error-same-article'],
  ['no_binding', 'block-no-binding'],
  ['relink_required', 'block-relink-required'],
  ['unresolved_create', 'block-unresolved-create'],
  ['uncertain_legacy_create', 'block-uncertain-legacy-create'],
  ['uncertain_publication', 'block-uncertain-publication'],
  ['active_receipts_block_relink', 'block-active-receipts-block-relink'],
  ['invalid_article_id', 'binding-repair'],
  ['evidence_unmet', 'binding-repair'],
  ['article_inaccessible', 'binding-inaccessible'],
  ['service_unavailable', 'binding-unavailable'],
]);

export function figshareAdminError(error: unknown, rejectedCode?: string, action?: FigshareCorrection) {
  const response = error instanceof HttpErrorResponse ? error : undefined;
  const code = rejectedCode ?? response?.error?.errors?.[0]?.code;
  const actionError =
    action === 'confirm-publication-return'
      ? returnErrors.get(code)
      : action === 'link' || action === 'relink'
        ? bindingErrors.get(code)
        : (action === 'bind-file' || action === 'resume-upload') && code === 'evidence_unmet'
          ? 'error-file-evidence'
          : undefined;
  const reference = response?.error?.meta?.correlationId;
  const status = response?.status ?? 0;
  const fallback: Record<number, string> = {
    400: 'error-invalid-input',
    401: 'error-session-expired',
    403: 'error-forbidden',
    404: 'error-not-found',
    409: 'error-stale',
    422: 'error-evidence-unmet',
    429: 'error-rate-limited',
  };
  return {
    status,
    refused:
      [400, 401, 403, 404, 409, 422, 429].includes(status) ||
      (status === 503 &&
        ['provider_unavailable', 'action_unavailable', 'configuration_unavailable', 'feature_disabled'].includes(code)),
    key: 'figshare-admin-' + (actionError ?? errorKeys.get(code) ?? fallback[status] ?? 'error-unavailable'),
    correlationId: typeof reference === 'string' && /^[\w-]{1,100}$/.test(reference) ? reference : null,
    retry: status !== 401 && status !== 403,
    invalidate:
      [401, 403, 404, 409].includes(status) || ['feature_disabled', 'stale_snapshot', 'lease_active'].includes(code),
    warning: code === 'feature_disabled' || code === 'configuration_unavailable',
  };
}
