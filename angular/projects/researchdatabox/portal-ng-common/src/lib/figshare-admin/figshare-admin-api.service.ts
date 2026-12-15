import { APP_BASE_HREF } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Inject, Injectable } from '@angular/core';
import { defer, distinctUntilChanged, map, Observable, switchMap } from 'rxjs';
import { ConfigService } from '../config.service';
import { HttpClientService } from '../httpClient.service';
import { UtilityService } from '../utility.service';
import { DraftReconciliation, FigshareInspection, FigshareQueueFilters, FigshareQueuePage } from './figshare-admin.models';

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
      switchMap(() => this.http.get<{ data: FigshareQueuePage }>(this.recordsUrl(), { params, context: this.httpContext })),
      map(({ data }) => {
        if (!Array.isArray(data?.rows) || typeof data.partial !== 'boolean') throw new Error();
        const rows = data.rows.map(row => /ReDBox draft /i.test(row.title ?? '') ? { ...row, title: null } : row);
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
      switchMap(() => this.http.post<{ data: DraftReconciliation }>(
        this.recordUrl(oid) + '/reconcile', { snapshot }, { context: this.httpContext })),
      map(({ data }) => {
        switch (data?.outcome) {
          case 'none': return { outcome: 'none' } as const;
          case 'unique':
            if (typeof data.articleId === 'string' && /^[1-9][0-9]{0,19}$/.test(data.articleId)) {
              return { outcome: 'unique', articleId: data.articleId } as const;
            }
            break;
          case 'ambiguous':
            if (Number.isSafeInteger(data.count) && data.count >= 2) return { outcome: 'ambiguous', count: data.count } as const;
        }
        throw new Error();
      })
    );
  }

  private recordsUrl() {
    return `${this.brandingAndPortalUrl}/api/figshare-admin/records`;
  }

  private recordUrl(oid: string) {
    return `${this.recordsUrl()}/${encodeURIComponent(oid)}`;
  }
}

const errorKeys = new Map<string, string>([
  ['invalid_input', 'error-invalid-input'], ['unauthenticated', 'error-session-expired'],
  ['csrf_invalid', 'error-csrf'], ['forbidden_role', 'error-forbidden'], ['record_not_found', 'error-not-found'],
  ['stale_snapshot', 'error-stale'], ['evidence_unmet', 'error-evidence-unmet'],
  ['account_mismatch', 'block-account-mismatch'], ['owner_mismatch', 'block-owner-mismatch'],
  ['duplicate_binding', 'block-duplicate-binding'], ['article_inaccessible', 'error-inaccessible'],
  ['configuration_unavailable', 'block-config-unavailable'], ['provider_unavailable', 'error-provider-unavailable'],
  ['feature_disabled', 'error-disabled'], ['rate_limited', 'error-rate-limited']
]);

export function figshareAdminError(error: unknown) {
  const response = error instanceof HttpErrorResponse ? error : undefined;
  const code = response?.error?.errors?.[0]?.code;
  const reference = response?.error?.meta?.correlationId;
  const status = response?.status ?? 0;
  const fallback: Record<number, string> = {
    400: 'error-invalid-input', 401: 'error-session-expired', 403: 'error-forbidden',
    404: 'error-not-found', 409: 'error-stale', 422: 'error-evidence-unmet', 429: 'error-rate-limited'
  };
  return {
    key: 'figshare-admin-' + (errorKeys.get(code) ?? fallback[status] ?? 'error-unavailable'),
    correlationId: typeof reference === 'string' && /^[\w-]{1,100}$/.test(reference) ? reference : null,
    retry: status !== 401 && status !== 403,
    invalidate: [401, 403, 404, 409].includes(status) || code === 'feature_disabled',
    warning: code === 'feature_disabled' || code === 'configuration_unavailable'
  };
}
