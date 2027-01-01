import { Component, ElementRef, Inject, ChangeDetectionStrategy } from '@angular/core';
import {
  AuditFieldChange,
  BaseComponent,
  IntegrationAuditTraceEvent,
  IntegrationAuditTraceRecord,
  IntegrationAuditTabResponse,
  LoggerService,
  RecordAuditTabResponse,
  RecordPermissionsSummary,
  RecordService,
  TranslationService,
} from '@researchdatabox/portal-ng-common';

type RecordAuditTabName = 'audit' | 'permissions' | 'integration';

@Component({
  selector: 'record-audit',
  templateUrl: './record-audit.component.html',
  styleUrls: ['./record-audit.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RecordAuditComponent extends BaseComponent {
  readonly auditActionOptions = ['', 'created', 'updated', 'deleted', 'destroyed', 'restored'] as const;
  readonly integrationStatusOptions = ['', 'started', 'success', 'failed'] as const;
  private readonly relativeTimeFormatter =
    typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function'
      ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' })
      : null;
  private readonly timestampDateFormatter =
    typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
      ? new Intl.DateTimeFormat(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : null;
  private readonly timestampTimeFormatter =
    typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
      ? new Intl.DateTimeFormat(undefined, {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : null;

  title = '@researchdatabox/record-audit';
  oid = '';
  branding = '';
  portal = '';
  isAdmin = false;
  activeTab: RecordAuditTabName = 'audit';

  auditTab: {
    loading: boolean;
    error: string;
    summary: { returnedCount: number };
    rawAuditUrl: string;
    filters: {
      dateFrom: string;
      dateTo: string;
      action: string;
      workflowState: string;
    };
    records: Array<RecordAuditTabResponse['records'][number] & { expanded?: boolean; technicalExpanded?: boolean }>;
  } = {
    loading: true,
    error: '',
    summary: { returnedCount: 0 },
    rawAuditUrl: '',
    filters: {
      dateFrom: '',
      dateTo: '',
      action: '',
      workflowState: '',
    },
    records: [],
  };

  permissionsTab: {
    loaded: boolean;
    loading: boolean;
    error: string;
    data: RecordPermissionsSummary | null;
  } = {
    loaded: false,
    loading: false,
    error: '',
    data: null,
  };

  integrationTab: {
    loaded: boolean;
    loading: boolean;
    error: string;
    data: IntegrationAuditTabResponse;
    expandedTraces: Record<string, boolean>;
    expandedEvents: Record<string, boolean>;
    filters: {
      dateFrom: string;
      dateTo: string;
      integrationName: string;
      status: string;
    };
  } = {
    loaded: false,
    loading: false,
    error: '',
    data: { summary: { numFound: 0, page: 1, pageSize: 20, totalPages: 0 }, records: [] },
    expandedTraces: {},
    expandedEvents: {},
    filters: {
      dateFrom: '',
      dateTo: '',
      integrationName: '',
      status: '',
    },
  };

  constructor(
    elementRef: ElementRef,
    @Inject(LoggerService) private readonly loggerService: LoggerService,
    @Inject(TranslationService) public readonly translationService: TranslationService,
    @Inject(RecordService) private readonly recordService: RecordService
  ) {
    super();
    this.initDependencies = [this.translationService, this.recordService];
    this.oid = elementRef.nativeElement.getAttribute('oid') || '';
    this.branding = elementRef.nativeElement.getAttribute('branding') || '';
    this.portal = elementRef.nativeElement.getAttribute('portal') || '';
    this.isAdmin = elementRef.nativeElement.getAttribute('is-admin') === 'true';
  }

  protected override async initComponent(): Promise<void> {
    this.loggerService.debug(`Initialising record audit for ${this.oid}`);
    await this.loadAuditTab();
  }

  async activateTab(tab: RecordAuditTabName) {
    this.activeTab = tab;
    if (tab === 'permissions' && this.isAdmin && !this.permissionsTab.loaded && !this.permissionsTab.loading) {
      await this.loadPermissionsTab();
    }
    if (tab === 'integration' && this.isAdmin && !this.integrationTab.loaded && !this.integrationTab.loading) {
      await this.loadIntegrationTab();
    }
  }

  async loadAuditTab() {
    this.auditTab.loading = true;
    this.auditTab.error = '';
    try {
      const response = await this.recordService.getRecordAuditTab(this.oid, {
        dateFrom: this.auditTab.filters.dateFrom || undefined,
        dateTo: this.auditTab.filters.dateTo || undefined,
        action: this.auditTab.filters.action || undefined,
        workflowState: this.normalizedAuditWorkflowStateFilter() || undefined,
      });
      this.auditTab.summary = response.summary;
      this.auditTab.rawAuditUrl = response.rawAuditUrl;
      this.auditTab.records = response.records.map(record => ({
        ...record,
        expanded: false,
        technicalExpanded: false,
      }));
    } catch (_error) {
      this.auditTab.error = '@record-audit-error';
    } finally {
      this.auditTab.loading = false;
    }
  }

  async loadPermissionsTab() {
    if (this.permissionsTab.loading) {
      return;
    }
    this.permissionsTab.loading = true;
    this.permissionsTab.error = '';
    try {
      this.permissionsTab.data = await this.recordService.getRecordPermissionsTab(this.oid);
      this.permissionsTab.loaded = true;
    } catch (_error) {
      this.permissionsTab.error = '@record-audit-error';
    } finally {
      this.permissionsTab.loading = false;
    }
  }

  async loadIntegrationTab(page = 1) {
    if (this.integrationTab.loading) {
      return;
    }
    this.integrationTab.loading = true;
    this.integrationTab.error = '';
    try {
      this.integrationTab.data = await this.recordService.getRecordIntegrationAuditTab(this.oid, {
        page,
        pageSize: this.integrationTab.data.summary.pageSize || 20,
        dateFrom: this.integrationTab.filters.dateFrom || undefined,
        dateTo: this.integrationTab.filters.dateTo || undefined,
        integrationName: this.normalizedIntegrationNameFilter() || undefined,
        status: this.integrationTab.filters.status || undefined,
      });
      this.integrationTab.expandedTraces = {};
      this.integrationTab.expandedEvents = {};
      this.integrationTab.loaded = true;
    } catch (_error) {
      this.integrationTab.error = '@record-audit-error';
    } finally {
      this.integrationTab.loading = false;
    }
  }

  toggleDiff(rowId: string) {
    const row = this.auditTab.records.find(record => record.id === rowId);
    if (row) {
      row.expanded = !row.expanded;
    }
  }

  toggleAuditTechnical(rowId: string) {
    const row = this.auditTab.records.find(record => record.id === rowId);
    if (row) {
      row.technicalExpanded = !row.technicalExpanded;
    }
  }

  async applyAuditFilters() {
    await this.loadAuditTab();
  }

  async clearAuditFilters() {
    this.auditTab.filters = {
      dateFrom: '',
      dateTo: '',
      action: '',
      workflowState: '',
    };
    await this.loadAuditTab();
  }

  hasActiveAuditFilters() {
    return !!(
      this.auditTab.filters.dateFrom ||
      this.auditTab.filters.dateTo ||
      this.auditTab.filters.action ||
      this.normalizedAuditWorkflowStateFilter()
    );
  }

  normalizedAuditWorkflowStateFilter() {
    return this.auditTab.filters.workflowState.trim();
  }

  toggleIntegrationTrace(traceId: string) {
    this.integrationTab.expandedTraces[traceId] = !this.integrationTab.expandedTraces[traceId];
  }

  toggleIntegrationTechnical(eventId: string) {
    this.integrationTab.expandedEvents[eventId] = !this.integrationTab.expandedEvents[eventId];
  }

  formatEntriesCount(count: number) {
    return this.translationService.t('@record-audit-entries-count', { count });
  }

  formatChangedFields(changeSummary: { count: number }) {
    return this.translationService.t('@record-audit-changed-fields-count', { count: changeSummary.count });
  }

  formatPaginationLabel(page: number, totalPages: number) {
    return this.translationService.t('@record-audit-pagination-page-of', { page, totalPages });
  }

  noteText(noteKey?: string) {
    return noteKey ? this.translationService.t(noteKey) : '';
  }

  changeKindLabel(change: AuditFieldChange) {
    return change.kind.charAt(0).toUpperCase() + change.kind.slice(1);
  }

  changeTrackBy(_index: number, change: AuditFieldChange) {
    return `${change.pathText}:${change.kind}`;
  }

  canGoToPreviousPage() {
    return this.integrationTab.data.summary.page > 1 && !this.integrationTab.loading;
  }

  canGoToNextPage() {
    return (
      this.integrationTab.data.summary.page < this.integrationTab.data.summary.totalPages &&
      !this.integrationTab.loading
    );
  }

  async applyIntegrationFilters() {
    await this.loadIntegrationTab(1);
  }

  async clearIntegrationFilters() {
    this.integrationTab.filters = {
      dateFrom: '',
      dateTo: '',
      integrationName: '',
      status: '',
    };
    await this.loadIntegrationTab(1);
  }

  hasActiveIntegrationFilters() {
    return !!(
      this.integrationTab.filters.dateFrom ||
      this.integrationTab.filters.dateTo ||
      this.normalizedIntegrationNameFilter() ||
      this.integrationTab.filters.status
    );
  }

  normalizedIntegrationNameFilter() {
    return this.integrationTab.filters.integrationName.trim();
  }

  /**
   * Format an ISO timestamp into a human-readable date string.
   */
  formatTimestamp(isoString: string | null | undefined): string {
    if (!isoString) return '-';
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return isoString;
      const datePart = this.timestampDateFormatter?.format(date) ?? date.toLocaleDateString();
      const timePart = this.timestampTimeFormatter?.format(date) ?? date.toLocaleTimeString();
      return `${datePart}, ${timePart}.${String(date.getMilliseconds()).padStart(3, '0')}`;
    } catch {
      return isoString;
    }
  }

  /**
   * Return a relative time string like "2 hours ago" or "3 days ago".
   */
  formatRelativeTime(isoString: string | null | undefined): string {
    if (!isoString || this.relativeTimeFormatter == null) return '';
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return '';

      const diffSeconds = Math.round((date.getTime() - Date.now()) / 1000);
      const absoluteSeconds = Math.abs(diffSeconds);

      if (absoluteSeconds < 45) {
        return this.relativeTimeFormatter.format(0, 'second');
      }
      if (absoluteSeconds < 60 * 60) {
        return this.relativeTimeFormatter.format(Math.round(diffSeconds / 60), 'minute');
      }
      if (absoluteSeconds < 60 * 60 * 24) {
        return this.relativeTimeFormatter.format(Math.round(diffSeconds / (60 * 60)), 'hour');
      }
      if (absoluteSeconds < 60 * 60 * 24 * 30) {
        return this.relativeTimeFormatter.format(Math.round(diffSeconds / (60 * 60 * 24)), 'day');
      }
      if (absoluteSeconds < 60 * 60 * 24 * 365) {
        return this.relativeTimeFormatter.format(Math.round(diffSeconds / (60 * 60 * 24 * 30)), 'month');
      }
      return this.relativeTimeFormatter.format(Math.round(diffSeconds / (60 * 60 * 24 * 365)), 'year');
    } catch {
      return '';
    }
  }

  /**
   * Return a Bootstrap badge class based on the action label key.
   */
  getActionBadgeClass(actionLabelKey: string): string {
    if (actionLabelKey.includes('created')) return 'text-bg-success';
    if (actionLabelKey.includes('updated')) return 'text-bg-info';
    if (actionLabelKey.includes('deleted')) return 'text-bg-danger';
    if (actionLabelKey.includes('destroyed')) return 'text-bg-danger';
    if (actionLabelKey.includes('restored')) return 'text-bg-warning';
    return 'text-bg-secondary';
  }

  /**
   * Return a Font Awesome icon class based on the action label key.
   */
  getActionIcon(actionLabelKey: string): string {
    if (actionLabelKey.includes('created')) return 'fa-solid fa-plus';
    if (actionLabelKey.includes('updated')) return 'fa-solid fa-pen';
    if (actionLabelKey.includes('deleted')) return 'fa-solid fa-trash';
    if (actionLabelKey.includes('destroyed')) return 'fa-solid fa-xmark';
    if (actionLabelKey.includes('restored')) return 'fa-solid fa-rotate-left';
    return 'fa-solid fa-circle-info';
  }

  /**
   * Return a CSS class for the change kind in the diff table.
   */
  getChangeKindClass(change: AuditFieldChange): string {
    switch (change.kind) {
      case 'change':
        return 'rb-diff-change';
      case 'add':
        return 'rb-diff-add';
      case 'delete':
        return 'rb-diff-remove';
      default:
        return '';
    }
  }

  /**
   * Return a Font Awesome icon class for a change kind.
   */
  getChangeKindIcon(change: AuditFieldChange): string {
    switch (change.kind) {
      case 'change':
        return 'fa-solid fa-right-left';
      case 'add':
        return 'fa-solid fa-circle-plus';
      case 'delete':
        return 'fa-solid fa-circle-minus';
      default:
        return 'fa-solid fa-circle';
    }
  }

  /**
   * Return a Bootstrap badge class for integration audit status.
   */
  getStatusBadgeClass(status: string): string {
    switch (status?.toLowerCase()) {
      case 'success':
        return 'text-bg-success';
      case 'failed':
      case 'error':
        return 'text-bg-danger';
      case 'started':
      case 'pending':
      case 'in_progress':
        return 'text-bg-warning';
      default:
        return 'text-bg-secondary';
    }
  }

  formatDuration(durationMs: number | null | undefined): string {
    if (durationMs == null || Number.isNaN(durationMs)) {
      return '-';
    }
    if (durationMs < 10000) {
      return `${Math.round(durationMs)}ms`;
    }
    if (durationMs < 60000) {
      return `${this.formatSeconds(durationMs / 1000)}s`;
    }
    const totalSeconds = Math.floor(durationMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${seconds}s`;
  }

  private formatSeconds(seconds: number): string {
    return seconds.toFixed(3).replace(/\.?0+$/, '');
  }

  formatTraceActions(actions: string[] | null | undefined): string {
    return actions != null && actions.length > 0 ? actions.join(', ') : '-';
  }

  getIntegrationTraceLabel(trace: IntegrationAuditTraceRecord): string {
    return trace.traceId || trace.id || '-';
  }

  getIntegrationNameLabel(trace: IntegrationAuditTraceRecord): string {
    return trace.integrationName?.trim() || '-';
  }

  getIntegrationEventIndent(event: IntegrationAuditTraceEvent): string {
    const depth = Number.isFinite(event.depth) ? event.depth : 0;
    return `${Math.max(0, depth) * 20}px`;
  }
}
