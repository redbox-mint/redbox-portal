import {
  Component,
  ElementRef,
  Inject,
  ViewChild,
  inject,
  afterNextRender,
  Injector,
  ChangeDetectionStrategy,
} from '@angular/core';
import { AdminDateService } from '@researchdatabox/portal-ng-common';

import { PageChangedEvent } from 'ngx-bootstrap/pagination';
import { BsDatepickerConfig } from 'ngx-bootstrap/datepicker';
import {
  BaseComponent,
  ConfigService,
  RecordService,
  LoggerService,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import {
  HarvestRunApiService,
  HarvestRunDetail,
  HarvestRunChunkSummary,
  HarvestRunEvent,
  HarvestRunListQuery,
  HarvestRunSummary,
  HarvestRunStatistics,
  ListApiResponse,
} from './harvest-run-api.service';

type EventFilters = { outcome: string; harvestId: string };

type StatusOption = {
  value: string;
  labelKey: string;
};

@Component({
  selector: 'harvest-runs',
  templateUrl: './harvest-runs.component.html',
  styleUrls: ['./harvest-runs.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class HarvestRunsComponent extends BaseComponent {
  earlyHeader?: {
    title: string;
    description: string;
    adminLabel: string;
    breadcrumbLabel: string;
    section: string;
    refresh: string;
    adminUrl: string;
  };
  readonly adminDates = inject(AdminDateService);
  recordTypes: string[] = [];
  dateFrom: Date | string | null = null;
  dateTo: Date | string | null = null;
  datePickerPlaceHolder = 'dd/mm/yyyy';
  datePickerOpts: Partial<BsDatepickerConfig> = { dateInputFormat: 'DD/MM/YYYY', containerClass: 'theme-dark-blue' };
  readonly runPageSize = 20;
  readonly eventPageSize = 20;
  readonly chunkPageSize = 20;
  readonly statusOptions: StatusOption[] = [
    { value: '', labelKey: 'admin-any-status' },
    { value: 'running', labelKey: 'harvest-runs-status-running' },
    { value: 'completed', labelKey: 'harvest-runs-status-completed' },
    { value: 'completed_with_errors', labelKey: 'harvest-runs-status-completed-with-errors' },
    { value: 'failed', labelKey: 'harvest-runs-status-failed' },
  ];

  @ViewChild('recordSection') recordSection?: ElementRef<HTMLElement>;
  selectedChunk: HarvestRunChunkSummary | null = null;
  private appliedChunkId = '';
  readonly eventOutcomes = ['', 'failed', 'created', 'updated', 'deleted', 'unchanged'];
  eventFilters: EventFilters = { outcome: '', harvestId: '' };
  private appliedEventFilters: EventFilters = { outcome: '', harvestId: '' };
  loadingEvents = false;
  loadingChunks = false;
  chunkError = '';
  chunkResponse: ListApiResponse<HarvestRunChunkSummary> = this.emptyListResponse<HarvestRunChunkSummary>();
  private chunkRequestId = 0;
  private runRequestId = 0;
  private loadedRunPage = 0;
  private loadedChunkPage = 1;

  filters: HarvestRunListQuery = this.createEmptyFilters();
  listResponse: ListApiResponse<HarvestRunSummary> = this.emptyListResponse<HarvestRunSummary>();
  eventResponse: ListApiResponse<HarvestRunEvent> = this.emptyListResponse<HarvestRunEvent>();
  private readonly viewInjector = inject(Injector);
  @ViewChild('detailHeading') detailHeading?: ElementRef<HTMLElement>;
  selectedRun: HarvestRunDetail | null = null;
  selectedRunId = '';
  loadingRuns = false;
  loadingDetail = false;
  statistics: HarvestRunStatistics | null = null;
  loadingStatistics = false;
  statisticsError = '';
  private statisticsRequestId = 0;
  listError = '';
  detailError = '';
  private detailRequestId = 0;
  // Pagination updates its bound page before emitting pageChanged.
  private loadedEventPage = 1;

  constructor(
    @Inject(ElementRef) elementRef: ElementRef,
    @Inject(ConfigService) private configService: ConfigService,
    @Inject(RecordService) private recordService: RecordService,
    @Inject(LoggerService) private loggerService: LoggerService,
    @Inject(TranslationService) private translationService: TranslationService,
    @Inject(HarvestRunApiService) private harvestRunApiService: HarvestRunApiService
  ) {
    super();
    const earlyHeader = elementRef.nativeElement.getAttribute('data-admin-header');
    if (earlyHeader) {
      this.earlyHeader = JSON.parse(earlyHeader);
      this.brandingAndPortalUrl = this.earlyHeader!.adminUrl.replace(/\/admin$/, '');
    }
    this.initDependencies = [this.translationService, this.harvestRunApiService, this.recordService];
  }

  protected async initComponent(): Promise<void> {
    this.brandingAndPortalUrl = this.harvestRunApiService.getBrandingAndPortalUrl();
    const config = await this.configService.getConfig();
    this.datePickerOpts = ConfigService._getAppConfigProperty(config, 'report', 'datePickerOpts', this.datePickerOpts);
    this.datePickerOpts = { ...this.datePickerOpts, dateInputFormat: this.adminDates.pickerFormat };
    this.datePickerPlaceHolder = this.adminDates.placeholder;
    // Filter options and the initial list are independent requests.
    await Promise.all([
      Promise.resolve(this.recordService.getAllTypes()).then(types => {
        this.recordTypes = types.map((type: { name: string }) => type.name);
      }),
      this.loadRuns(1),
    ]);
  }

  public get hasEventFilters(): boolean {
    return Object.values(this.eventFilters).some(Boolean) || Object.values(this.appliedEventFilters).some(Boolean);
  }

  get showStatistics(): boolean {
    return (
      this.loadingStatistics ||
      this.loadingRuns ||
      this.listResponse.records.length > 0 ||
      !!(
        this.statistics &&
        (this.statistics.runsLast7Days ||
          this.statistics.runningNow ||
          this.statistics.failedLast7Days ||
          this.statistics.lastSuccessfulRun)
      )
    );
  }

  public get hasFilters(): boolean {
    return Object.values(this.filters).some(Boolean);
  }

  public async refreshRuns(): Promise<void> {
    await this.loadRuns(this.loadedRunPage || 1);
    if (this.selectedRunId) {
      await this.selectRun(this.selectedRunId, true);
    }
  }

  public async applyFilters(event?: Event): Promise<void> {
    event?.preventDefault();
    const from = this.filterDate(this.dateFrom, false);
    const to = this.filterDate(this.dateTo, true);
    if (from === undefined || to === undefined || (from && to && from > to)) {
      this.listError = this.translationService.t(
        from === undefined || to === undefined ? 'export-invalid-date' : 'export-invalid-date-order'
      );
      return;
    }
    this.filters.dateFrom = from;
    this.filters.dateTo = to;
    await this.loadRuns(1);
  }

  private filterDate(value: Date | string | null, end: boolean): string | undefined {
    if (!value) {
      return '';
    }
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      return undefined;
    }
    const date = new Date(value);
    date.setHours(end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
    return date.toISOString();
  }

  public async clearFilters(): Promise<void> {
    this.dateFrom = this.dateTo = null;
    this.filters = this.createEmptyFilters();
    await this.loadRuns(1);
  }

  public async selectRun(runId: string, force = false): Promise<void> {
    const trimmedRunId = String(runId ?? '').trim();
    if (!trimmedRunId || (!force && trimmedRunId === this.selectedRunId && (this.loadingDetail || this.selectedRun))) {
      return;
    }

    const requestId = ++this.detailRequestId;
    this.loadingDetail = true;
    this.detailError = '';
    this.selectedRunId = trimmedRunId;
    this.selectedRun = null;
    ++this.chunkRequestId;
    this.loadingChunks = false;
    this.chunkError = '';
    this.chunkResponse = this.emptyListResponse<HarvestRunChunkSummary>();
    this.loadingEvents = false;
    this.selectedChunk = null;
    this.appliedChunkId = '';
    this.eventFilters = { outcome: '', harvestId: '' };
    this.appliedEventFilters = { ...this.eventFilters };
    this.eventResponse = this.emptyListResponse<HarvestRunEvent>();

    try {
      const detail = await this.harvestRunApiService.getRun(trimmedRunId);
      if (requestId !== this.detailRequestId) {
        return;
      }
      this.selectedRun = detail;
      // Move keyboard users to the newly opened detail without moving focus on refresh.
      if (!force) afterNextRender(() => this.detailHeading?.nativeElement.focus(), { injector: this.viewInjector });
      this.loadedChunkPage = 1;
      this.chunkResponse = {
        summary: { numFound: detail.chunksTotal, page: 1, start: 0 },
        records: detail.chunks,
      };
      this.loadedEventPage = 1;
      this.eventResponse = {
        summary: { numFound: detail.eventsTotal, page: 1, start: 0 },
        records: detail.events,
      };
    } catch (error) {
      if (requestId !== this.detailRequestId) {
        return;
      }
      this.detailError = this.getErrorMessage(error, 'harvest-runs-error');
      this.loggerService.error(this.detailError);
    } finally {
      if (requestId === this.detailRequestId) {
        this.loadingDetail = false;
      }
    }
  }

  public async onRunPageChanged(event: PageChangedEvent): Promise<void> {
    if (this.loadingRuns || event.page === this.loadedRunPage) {
      return;
    }
    await this.loadRuns(event.page);
  }

  public async onChunkPageChanged(event: PageChangedEvent): Promise<void> {
    if (!this.selectedRun || this.loadingChunks || event.page === this.loadedChunkPage) {
      return;
    }
    await this.loadRunChunks(event.page);
  }

  private async loadRunChunks(page: number): Promise<void> {
    const requestId = ++this.chunkRequestId;
    this.loadingChunks = true;
    this.chunkError = '';
    try {
      const chunks = await this.harvestRunApiService.listRunChunks(this.selectedRunId, page, this.chunkPageSize);
      if (requestId !== this.chunkRequestId) {
        return;
      }
      this.chunkResponse = chunks;
      this.loadedChunkPage = page;
      if (page > 1 && chunks.records.length === 0 && chunks.summary.numFound > 0) {
        await this.loadRunChunks(1);
      }
    } catch (error) {
      if (requestId !== this.chunkRequestId) {
        return;
      }
      this.chunkResponse.summary.page = this.loadedChunkPage;
      this.chunkError = this.getErrorMessage(error, 'harvest-runs-chunks-error');
      this.loggerService.error(this.chunkError);
    } finally {
      if (requestId === this.chunkRequestId) {
        this.loadingChunks = false;
      }
    }
  }

  public async applyEventFilters(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.selectedRun) {
      return;
    }
    const filters = { outcome: this.eventFilters.outcome, harvestId: this.eventFilters.harvestId.trim() };
    if (
      !this.detailError &&
      filters.outcome === this.appliedEventFilters.outcome &&
      filters.harvestId === this.appliedEventFilters.harvestId &&
      (this.selectedChunk?.id ?? '') === this.appliedChunkId
    ) {
      return;
    }
    this.appliedEventFilters = filters;
    this.appliedChunkId = this.selectedChunk?.id ?? '';
    this.eventResponse = this.emptyListResponse<HarvestRunEvent>();
    this.loadedEventPage = 0;
    await this.loadRunEvents(1);
  }

  /** Outcome the records list is filtered to, or null when a harvest ID or chunk narrows it further. */
  public get activeOutcome(): string | null {
    return this.appliedEventFilters.harvestId || this.appliedChunkId ? null : this.appliedEventFilters.outcome;
  }

  public async filterByOutcome(outcome: string): Promise<void> {
    if (this.loadingEvents) {
      return;
    }
    this.selectedChunk = null;
    this.eventFilters = { outcome, harvestId: '' };
    await this.applyEventFilters();
  }

  public async viewChunkRecords(chunk: HarvestRunChunkSummary, failuresOnly = false): Promise<void> {
    if (!chunk.id || this.loadingEvents) {
      return;
    }
    this.selectedChunk = chunk;
    this.eventFilters = { outcome: failuresOnly ? 'failed' : '', harvestId: '' };
    await this.applyEventFilters();
    this.recordSection?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  public getChunkDuration(chunk: HarvestRunChunkSummary): string {
    const start = Date.parse(chunk.submittedAt ?? '');
    const end = Date.parse(chunk.completedAt ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      return '—';
    }
    const seconds = (end - start) / 1000;
    return seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
  }

  public async clearEventFilters(): Promise<void> {
    this.selectedChunk = null;
    this.eventFilters = { outcome: '', harvestId: '' };
    await this.applyEventFilters();
  }

  public async onEventPageChanged(event: PageChangedEvent): Promise<void> {
    if (!this.selectedRun || this.loadingEvents || event.page === this.loadedEventPage) {
      return;
    }
    await this.loadRunEvents(event.page);
  }

  private async loadRunEvents(page: number): Promise<void> {
    const requestId = ++this.detailRequestId;
    this.loadingEvents = true;
    this.detailError = '';
    try {
      const events = await this.harvestRunApiService.listRunEvents(this.selectedRunId, {
        ...this.appliedEventFilters,
        ...(this.appliedChunkId ? { chunkId: this.appliedChunkId } : {}),
        page,
        pageSize: this.eventPageSize,
      });
      if (requestId !== this.detailRequestId) {
        return;
      }
      this.eventResponse = events;
      this.loadedEventPage = page;
      if (page > 1 && events.records.length === 0 && events.summary.numFound > 0) {
        await this.loadRunEvents(1);
      }
    } catch (error) {
      if (requestId !== this.detailRequestId) {
        return;
      }
      this.eventResponse.summary.page = Math.max(1, this.loadedEventPage);
      this.detailError = this.getErrorMessage(error, 'harvest-runs-error');
      this.loggerService.error(this.detailError);
    } finally {
      if (requestId === this.detailRequestId) {
        this.loadingEvents = false;
      }
    }
  }

  public formatDate(value?: string): string {
    const safeValue = String(value ?? '').trim();
    if (!safeValue) {
      return '';
    }

    return this.adminDates.format(safeValue);
  }

  public getStatusLabel(status?: string): string {
    const translationKey = this.getStatusTranslationKey(status);
    return translationKey ? this.translationService.t(translationKey) : String(status ?? '');
  }

  public getStatusVariant(status?: string): string {
    switch (String(status ?? '').trim()) {
      case 'completed':
        return 'success';
      case 'completed_with_errors':
        return 'warning';
      case 'failed':
        return 'danger';
      case 'aborted':
        return 'muted';
      case 'timed_out':
        return 'warning';
      case 'running':
        return 'info';
      default:
        return 'neutral';
    }
  }

  public getStatusBadgeClass(status?: string): string {
    return this.getBadgeClass(this.getStatusVariant(status));
  }

  public getOutcomeBadgeClass(outcome?: string): string {
    return this.getBadgeClass(this.getOutcomeVariant(outcome));
  }

  public getChunkBadgeClass(status?: string): string {
    return this.getBadgeClass(this.getChunkVariant(status));
  }

  public getRangeLabel(response: ListApiResponse<unknown>, pageSize: number): string {
    const total = response.summary.numFound;
    if (!total || response.records.length === 0) {
      return '';
    }
    const start = (Math.max(1, response.summary.page) - 1) * pageSize + 1;
    const end = Math.min(total, start + response.records.length - 1);
    return String(this.translationService.t('harvest-runs-range', { start, end, total }));
  }

  public getChunkVariant(status?: string): string {
    const value = String(status ?? '').trim();
    if (value === 'processed') {
      return 'success';
    }
    if (value === 'processing') {
      return 'info';
    }
    return 'danger';
  }

  public getOutcomeVariant(outcome?: string): string {
    switch (String(outcome ?? '').trim()) {
      case 'created':
        return 'success';
      case 'updated':
        return 'info';
      case 'deleted':
        return 'warning';
      case 'unchanged':
        return 'muted';
      case 'failed':
        return 'danger';
      default:
        return 'neutral';
    }
  }

  public getEventMessage(event: HarvestRunEvent): string {
    return [event.errorCode, event.message, event.details].filter(Boolean).join(' ').trim();
  }

  public getEventPreview(event: HarvestRunEvent): string {
    const message = this.getEventMessage(event);
    if (event.outcome !== 'failed' && event.status !== false) return message;
    const firstLine = message.split(/\r?\n/, 1)[0];
    return firstLine.length > 160 ? firstLine.slice(0, 160) + '…' : firstLine;
  }

  public getRecordUrl(oid?: string): string {
    return `${this.harvestRunApiService.getBrandingAndPortalUrl()}/record/view/${encodeURIComponent(String(oid ?? '').trim())}`;
  }

  public hasCountMismatch(): boolean {
    if (!this.selectedRun) {
      return false;
    }

    const run = this.selectedRun.run;
    const counts = this.selectedRun.aggregateCounts;
    return (
      run.totalProcessed !== counts.totalProcessed ||
      run.created !== counts.created ||
      run.updated !== counts.updated ||
      run.deleted !== counts.deleted ||
      run.unchanged !== counts.unchanged ||
      run.failed !== counts.failed ||
      run.chunksProcessed !== counts.chunksProcessed
    );
  }

  /** Record outcome totals; each `outcome` doubles as the records filter value ('' = all). */
  public getSummaryCounts(): Array<{ labelKey: string; value: number; outcome: string }> {
    const counts = this.selectedRun?.aggregateCounts;
    if (!counts) {
      return [];
    }

    return [
      { labelKey: 'harvest-runs-col-processed', value: counts.totalProcessed, outcome: '' },
      { labelKey: 'harvest-runs-col-created', value: counts.created, outcome: 'created' },
      { labelKey: 'harvest-runs-col-updated', value: counts.updated, outcome: 'updated' },
      { labelKey: 'harvest-runs-col-unchanged', value: counts.unchanged, outcome: 'unchanged' },
      { labelKey: 'harvest-runs-col-deleted', value: counts.deleted, outcome: 'deleted' },
      { labelKey: 'harvest-runs-col-failed', value: counts.failed, outcome: 'failed' },
    ];
  }

  public getLastSuccessRelativeTime(): string {
    const timestamp = this.statistics?.lastSuccessfulRun?.completedAt;
    if (!timestamp || !Number.isFinite(Date.parse(timestamp))) {
      return '—';
    }
    const seconds = (Date.parse(timestamp) - Date.now()) / 1000;
    const formatter = new Intl.RelativeTimeFormat(this.translationService.getCurrentLanguage(), {
      numeric: 'auto',
      style: 'short',
    });
    for (const [unit, size] of [
      ['year', 31536000],
      ['month', 2592000],
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
    ] as const) {
      if (Math.abs(seconds) >= size) {
        return formatter.format(Math.round(seconds / size), unit);
      }
    }
    return formatter.format(0, 'second');
  }

  private async loadStatistics(): Promise<void> {
    const requestId = ++this.statisticsRequestId;
    this.loadingStatistics = true;
    this.statisticsError = '';
    try {
      const statistics = await this.harvestRunApiService.getStatistics();
      if (requestId === this.statisticsRequestId) {
        this.statistics = statistics;
      }
    } catch {
      if (requestId === this.statisticsRequestId) {
        this.statistics = null;
        this.statisticsError = this.translationService.t('harvest-runs-statistics-error');
      }
    } finally {
      if (requestId === this.statisticsRequestId) {
        this.loadingStatistics = false;
      }
    }
  }

  private async loadRuns(page: number): Promise<void> {
    const requestId = ++this.runRequestId;
    this.loadingRuns = true;
    this.listError = '';
    const statisticsRequest = this.loadStatistics();
    try {
      const response = await this.harvestRunApiService.listRuns({
        status: this.filters.status,
        recordType: this.filters.recordType,
        sourceName: this.filters.sourceName,
        dateFrom: this.filters.dateFrom,
        dateTo: this.filters.dateTo,
        page,
        pageSize: this.runPageSize,
      });

      if (requestId !== this.runRequestId) {
        return;
      }
      this.listResponse = response;
      this.loadedRunPage = page;

      const runIds = new Set(this.listResponse.records.map(run => String(run.id ?? '').trim()).filter(Boolean));
      if (this.selectedRunId && !runIds.has(this.selectedRunId)) {
        ++this.detailRequestId;
        this.loadingDetail = false;
        this.loadingEvents = false;
        ++this.chunkRequestId;
        this.loadingChunks = false;
        this.chunkResponse = this.emptyListResponse<HarvestRunChunkSummary>();
        this.chunkError = '';
        this.detailError = '';
        this.selectedRunId = '';
        this.selectedRun = null;
        this.eventResponse = this.emptyListResponse<HarvestRunEvent>();
      }
    } catch (error) {
      if (requestId !== this.runRequestId) {
        return;
      }
      this.listError = this.getErrorMessage(error, 'harvest-runs-error');
      this.listResponse.summary.page = this.loadedRunPage || 1;
      this.loggerService.error(this.listError);
    } finally {
      await statisticsRequest;
      if (requestId === this.runRequestId) {
        this.loadingRuns = false;
      }
    }
  }

  private getBadgeClass(variant: string): string {
    const tone = variant === 'muted' || variant === 'neutral' ? 'primary' : variant;
    return `badge rb-admin-badge-${tone}`;
  }

  private getStatusTranslationKey(status?: string): string {
    const normalizedStatus = String(status ?? '')
      .trim()
      .replaceAll('_', '-');
    return normalizedStatus ? `harvest-runs-status-${normalizedStatus}` : '';
  }

  private getErrorMessage(error: unknown, fallbackKey: string): string {
    if (error && typeof error === 'object') {
      const errorRecord = error as Record<string, unknown>;
      const nestedError = errorRecord['error'] as Record<string, unknown> | undefined;
      const detail = nestedError?.['detail'];
      const message = nestedError?.['message'] ?? errorRecord['message'];
      if (typeof detail === 'string' && detail.trim()) {
        return detail;
      }
      if (typeof message === 'string' && message.trim()) {
        return message;
      }
    }

    if (error instanceof Error && error.message.trim()) {
      return error.message;
    }

    return this.translationService.t(fallbackKey);
  }

  private createEmptyFilters(): HarvestRunListQuery {
    return {
      status: '',
      recordType: '',
      sourceName: '',
      dateFrom: '',
      dateTo: '',
    };
  }

  private emptyListResponse<T>(): ListApiResponse<T> {
    return {
      summary: {
        numFound: 0,
        page: 1,
        start: 0,
      },
      records: [],
    };
  }
}
