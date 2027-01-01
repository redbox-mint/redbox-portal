import { FigshareAdminPanelComponent } from '@researchdatabox/portal-ng-common/figshare-admin';
import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { VersionedPdfDownloadComponent } from './versioned-pdf-download.component';
import {
  Component,
  computed,
  effect,
  HostListener,
  inject,
  signal,
  OnDestroy,
  viewChild,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
} from '@angular/core';
import { FormFieldBaseComponent, I18NextPipe } from '@researchdatabox/portal-ng-common';
import {
  IntegrationStatusComponentName,
  IntegrationStatusFieldComponentConfigOutline,
} from '@researchdatabox/sails-ng-common';
import { FormComponentEventBus, FormComponentEventType } from '../form-state';
import { RecordService, IntegrationStatusItem, TranslationService } from '@researchdatabox/portal-ng-common';

@Component({
  selector: 'redbox-form-integration-status',
  template: `
    @if (isVisible && versionedPdf; as pdf) {
      @defer (on immediate) {
        <redbox-versioned-pdf-download [form]="formComponent" [config]="pdf" />
      }
    } @else if (isVisible && oid() && (shouldRender() || showAdministration)) {
      <div
        class="rb-integration-status panel panel-default"
        role="region"
        attr.aria-label="{{ headingText() | i18next }}"
      >
        <div class="panel-heading d-flex align-items-center">
          <span class="panel-title flex-grow-1">{{ headingText() | i18next }}</span>
          @if (isPolling()) {
            <i class="fa fa-refresh me-2" aria-hidden="true"></i>
          }
          <button
            type="button"
            class="btn btn-link btn-sm p-0 text-decoration-none rb-int-collapse"
            [attr.aria-expanded]="!collapsed()"
            aria-controls="integration-status-body"
            (click)="collapsed.set(!collapsed())"
            attr.aria-label="{{
              (collapsed() ? '@integration-status-expand' : '@integration-status-collapse') | i18next
            }}"
          >
            <i class="fa" [ngClass]="collapsed() ? 'fa-chevron-down' : 'fa-chevron-up'" aria-hidden="true"></i>
          </button>
        </div>
        <div id="integration-status-body" [hidden]="collapsed()">
          <!-- The administration panel announces its own updates. Keep review edits out of the audit feed. -->
          <div [attr.aria-live]="hasError() ? 'assertive' : 'polite'">
            @if (hasError() && canSeeTechnicalDetails()) {
              <div class="panel-body">
                <p class="text-danger rb-int-meta mb-0">
                  <i class="fa fa-exclamation-circle fa-fw" aria-hidden="true"></i>
                  {{ '@integration-status-error' | i18next }}
                </p>
              </div>
            } @else if (displayIntegrations().length === 0) {
              <div class="panel-body">
                <p class="text-muted rb-int-meta mb-0">
                  <i class="fa fa-info-circle fa-fw" aria-hidden="true"></i>
                  {{ '@integration-status-empty' | i18next }}
                </p>
              </div>
            } @else {
              <ul class="list-group list-group-flush">
                @for (item of displayIntegrations(); track item.traceId) {
                  <li class="list-group-item">
                    @let adminReport = showAdministration && item.integrationName === 'figshare';
                    @if (adminReport) {
                      <strong class="d-block mb-2">{{ 'figshare-admin-last-report' | i18next }}</strong>
                    }
                    @if (item.outcome; as outcome) {
                      <div class="rb-int-summary d-flex flex-wrap align-items-center">
                        @if (!adminReport || outcome.labelKey !== '@figshare-live-' + adminPanel()?.currentStatus()) {
                          <span class="badge rb-int-badge" [ngClass]="reportBadge(item)">
                            @if (outcome.severity === 'in-progress') {
                              <i class="fa fa-spinner fa-pulse fa-fw" aria-hidden="true"></i>
                            } @else if (outcome.severity === 'success') {
                              <i class="fa fa-check fa-fw" aria-hidden="true"></i>
                            } @else if (outcome.severity === 'error' || outcome.severity === 'warning') {
                              <i class="fa fa-exclamation-triangle fa-fw" aria-hidden="true"></i>
                            }
                            {{ outcome.labelKey | i18next }}
                          </span>
                        }
                        <div>
                          <span class="fw-semibold d-block">{{
                            integrationLabel(item.integrationName) | i18next
                          }}</span>
                          @if (!item.synthesized) {
                            <span class="text-muted rb-int-meta d-block">{{ timestampText(item) }}</span>
                          }
                        </div>
                      </div>
                      @if (
                        outcome.helpKey &&
                        !(adminReport && outcome.helpKey === '@integration-status-outcome-figshare-error-help')
                      ) {
                        <div class="rb-int-meta mt-2 ms-1 ps-3 border-start text-muted">
                          <i class="fa fa-info-circle fa-fw" aria-hidden="true"></i>
                          {{ outcome.helpKey | i18next }}
                        </div>
                      }
                      @if (item.integrationName === 'figshare') {
                        @let publication = getKeyResult(item, 'publication');
                        @if (publication && !(publication === 'pending' && outcome.state === 'publication_rejected')) {
                          <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                            {{ '@figshare-publication-' + publication | i18next }}
                          </div>
                        }
                        @if (item.keyResult?.['embargoed'] === true) {
                          <div class="rb-int-meta mt-1 ms-1 ps-3 border-start">
                            {{ '@figshare-embargoed' | i18next }}
                          </div>
                        }
                      }
                      @if (getKeyResult(item, 'doi'); as doi) {
                        @if (outcome.severity !== 'error' && outcome.severity !== 'none') {
                          <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                            <strong>{{ doiKeyLabel(outcome.state) | i18next }}</strong>
                            <a href="https://doi.org/{{ doi }}" target="_blank" rel="noopener noreferrer" class="ms-2"
                              >{{ doi }} <i class="fa fa-external-link fa-fw" aria-hidden="true"></i
                            ></a>
                          </div>
                        }
                      }
                      @if (getKeyResult(item, 'articleId'); as articleId) {
                        <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                          <strong>{{ '@integration-status-keyresult-figshare' | i18next }}</strong>
                          <span class="rb-int-article">{{ articleId }}</span>
                        </div>
                      }
                    } @else {
                      <div class="rb-int-summary d-flex flex-wrap align-items-center">
                        <span class="badge rb-int-badge" [ngClass]="reportBadge(item, true)">
                          @if (item.status === 'started') {
                            <i class="fa fa-spinner fa-pulse fa-fw" aria-hidden="true"></i>
                          } @else if (item.status === 'success') {
                            <i class="fa fa-check fa-fw" aria-hidden="true"></i>
                          } @else if (item.status === 'failed') {
                            <i class="fa fa-exclamation-triangle fa-fw" aria-hidden="true"></i>
                          }
                          {{ statusLabel(item.status) | i18next }}
                        </span>
                        <div>
                          <span class="fw-semibold d-block">{{
                            integrationLabel(item.integrationName) | i18next
                          }}</span>
                          <span class="text-muted rb-int-meta d-block">{{ timestampText(item) }}</span>
                        </div>
                      </div>
                      @if (getKeyResult(item, 'doi'); as doi) {
                        <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                          <strong>{{ '@integration-status-keyresult-doi' | i18next }}</strong>
                          <a href="https://doi.org/{{ doi }}" target="_blank" rel="noopener noreferrer" class="ms-2"
                            >{{ doi }} <i class="fa fa-external-link fa-fw" aria-hidden="true"></i
                          ></a>
                        </div>
                      }
                      @if (getKeyResult(item, 'articleId'); as articleId) {
                        <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                          <strong>{{ '@integration-status-keyresult-figshare' | i18next }}</strong>
                          <span class="rb-int-article">{{ articleId }}</span>
                        </div>
                      }
                      @if (item.message && item.status === 'failed') {
                        <div class="rb-int-meta mt-2 ms-1 ps-3 border-start border-danger text-danger">
                          <i class="fa fa-info-circle fa-fw" aria-hidden="true"></i>
                          {{ item.message }}
                        </div>
                      }
                    }
                  </li>
                }
              </ul>
              @let report = technicalRows()[0];
              @let repeatsSummary =
                technicalRows().length === 1 &&
                displayIntegrations().length === 1 &&
                displayIntegrations()[0] === report &&
                liveFigshareLabel(report);
              @if (
                canSeeTechnicalDetails() &&
                technicalRows().length &&
                (!repeatsSummary ||
                  report.updatedAt ||
                  report.startedBy ||
                  report.message ||
                  getKeyResult(report, 'doi'))
              ) {
                <div class="rb-int-technical-toggle border-top py-2 px-3">
                  <button
                    type="button"
                    class="btn btn-sm btn-link"
                    [attr.aria-expanded]="technicalOpen()"
                    aria-controls="integration-technical-details"
                    (click)="technicalOpen.set(!technicalOpen())"
                  >
                    <i class="fa fa-cog fa-fw" aria-hidden="true"></i>
                    {{ '@integration-status-technical-toggle' | i18next }}
                  </button>
                </div>
                @if (technicalOpen()) {
                  <ul id="integration-technical-details" class="list-group list-group-flush">
                    @for (item of technicalRows(); track item.traceId) {
                      <li class="list-group-item">
                        <div class="rb-int-summary d-flex flex-wrap align-items-center">
                          @if (!repeatsSummary) {
                            <span class="badge rb-int-badge" [ngClass]="reportBadge(item, true)">
                              @if (item.status === 'started') {
                                <i class="fa fa-spinner fa-pulse fa-fw" aria-hidden="true"></i>
                              } @else if (item.status === 'success') {
                                <i class="fa fa-check fa-fw" aria-hidden="true"></i>
                              } @else if (item.status === 'failed') {
                                <i class="fa fa-exclamation-triangle fa-fw" aria-hidden="true"></i>
                              }
                              {{ liveFigshareLabel(item) || statusLabel(item.status) | i18next }}
                            </span>
                          }
                          <div>
                            @if (!repeatsSummary) {
                              <span class="fw-semibold d-block">{{
                                integrationLabel(item.integrationName) | i18next
                              }}</span>
                              <span class="text-muted rb-int-meta d-block">{{ timestampText(item) }}</span>
                            }
                            @if (item.updatedAt) {
                              @if (item.completedAt) {
                                <span class="text-muted rb-int-meta d-block">
                                  {{ '@asynch-dateStarted' | i18next }} · {{ item.startedAt | date: 'medium' }}
                                </span>
                              }
                              <span class="text-muted rb-int-meta d-block">
                                {{ '@asynch-lastUpdate' | i18next }} · {{ item.updatedAt | date: 'medium' }}
                              </span>
                            }
                            @if (item.startedBy) {
                              <span class="text-muted rb-int-meta d-block"
                                >{{ '@asynch-startedBy' | i18next }} · {{ item.startedBy }}</span
                              >
                            }
                          </div>
                        </div>
                        @if (getKeyResult(item, 'doi'); as doi) {
                          <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                            <strong>{{ '@integration-status-keyresult-doi' | i18next }}</strong>
                            <a href="https://doi.org/{{ doi }}" target="_blank" rel="noopener noreferrer" class="ms-2"
                              >{{ doi }} <i class="fa fa-external-link fa-fw" aria-hidden="true"></i
                            ></a>
                          </div>
                        }
                        @if (technicalArticleId(item); as articleId) {
                          <div class="rb-int-meta mt-2 ms-1 ps-3 border-start">
                            <strong>{{ '@integration-status-keyresult-figshare' | i18next }}</strong>
                            <span class="rb-int-article">{{ articleId }}</span>
                          </div>
                        }
                        @if (item.message) {
                          <div
                            class="rb-int-meta mt-2 ms-1 ps-3 border-start"
                            [ngClass]="item.status === 'failed' ? 'border-danger text-danger' : 'text-muted'"
                          >
                            <i class="fa fa-info-circle fa-fw" aria-hidden="true"></i>
                            @if (failureCategory(item); as category) {
                              <strong>{{ 'figshare-admin-category-' + category | i18next }}.</strong>
                            }
                            {{ item.message }}
                          </div>
                        }
                      </li>
                    }
                  </ul>
                }
              }
            }
          </div>
          @if (showAdministration) {
            @defer (on immediate) {
              <rb-figshare-admin-panel
                #administrationPanel
                class="print-hidden"
                [oid]="oid()!"
                [hasUnsavedChanges]="formComponent.hasChangesToSave() || !!formComponent.conflictState()"
              />
            }
          }
        </div>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [CommonModule, I18NextPipe, VersionedPdfDownloadComponent, FigshareAdminPanelComponent],
})
export class IntegrationStatusComponent extends FormFieldBaseComponent<undefined> implements OnDestroy {
  public override logName = IntegrationStatusComponentName;
  private readonly eventBus = inject(FormComponentEventBus);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private formEvents?: Subscription;
  private readonly recordService = inject(RecordService);
  private readonly translationService = inject(TranslationService);

  // A form can configure multiple Integration Status fields. Only its first
  // visible Figshare field hosts the disclosure, independently of audit rows.
  private static readonly hosts = new WeakMap<object, Set<IntegrationStatusComponent>>();
  private siblings?: Set<IntegrationStatusComponent>;
  private formBrand?: string;
  private readonly printing = signal(window.matchMedia('print').matches);

  @HostListener('window:beforeprint')
  protected beforePrint() {
    this.printing.set(true);
  }

  @HostListener('window:afterprint')
  protected afterPrint() {
    this.printing.set(false);
  }

  private get permitsFigshare(): boolean {
    const names = this.integrationNames;
    return (
      this.isVisible &&
      !this.versionedPdf &&
      (!names?.length || names.some(name => name.trim().toLowerCase() === 'figshare'))
    );
  }

  protected get showAdministration(): boolean {
    if (!this.siblings || this.printing() || !this.permitsFigshare) return false;
    const host = this.formComponent;
    const meta = host.formConfigMeta;
    if (
      meta?.figshareAdministration !== true ||
      meta.oid !== this.oid() ||
      host.trimmedParams.oid() !== meta.oid ||
      host.trimmedParams.branding() !== this.formBrand
    )
      return false;
    return Array.from(this.siblings).find(field => field.permitsFigshare) === this;
  }

  protected readonly adminPanel = viewChild<FigshareAdminPanelComponent>('administrationPanel');
  protected readonly oid = signal<string | null>(null);
  protected readonly integrations = signal<IntegrationStatusItem[]>([]);
  protected readonly technicalRows = computed(() => this.integrations().filter(item => !item.synthesized));
  // Action-scoped responses include recent attempts, newest first. Keep the full
  // list for technical details and use one current attempt per integration elsewhere.
  private readonly currentIntegrations = computed(() => {
    const latest = new Map<string, IntegrationStatusItem>();
    for (const item of this.integrations()) {
      const name = item.integrationName.toLowerCase();
      if (!latest.has(name)) latest.set(name, item);
    }
    return Array.from(latest.values());
  });
  protected readonly isPolling = signal(false);
  protected readonly hasError = signal(false);
  protected readonly gracePollActive = signal(false);
  protected readonly canSeeTechnicalDetails = signal(false);
  protected readonly technicalOpen = signal(false);
  protected readonly collapsed = signal(false);
  protected readonly waitingForStatus = signal(false);
  // Trace IDs observed in-progress during this session (not persisted, so a
  // reload starts empty). Drives the researcher "show success only if it was live" rule.
  protected readonly seenInProgress = signal<Set<string>>(new Set<string>());
  private pollTimerId: number | null = null;
  private pollAttempts = 0;
  private graceRemaining = 0;
  private saveStatusTimeout: ReturnType<typeof setTimeout> | null = null;
  /** When set, rapid-poll at 100ms after each response instead of the normal interval. */
  private rapidPollUntil: number | null = null;

  private get config(): IntegrationStatusFieldComponentConfigOutline | undefined {
    return this.componentDefinition?.config as IntegrationStatusFieldComponentConfigOutline | undefined;
  }

  protected get versionedPdf() {
    return this.config?.versionedPdf;
  }

  private get integrationNames(): string[] | undefined {
    return this.config?.integrationNames;
  }

  private get pollIntervalMs(): number {
    return this.config?.pollIntervalMs ?? 5000;
  }

  private get maxPollAttempts(): number {
    return this.config?.maxPollAttempts ?? 60;
  }

  private get rapidPollDurationMs(): number {
    return this.config?.rapidPollDurationMs ?? 3000;
  }

  private get rapidPollIntervalMs(): number {
    return this.config?.rapidPollIntervalMs ?? 100;
  }

  private get technicalDetailRoles(): string[] {
    return this.config?.technicalDetailRoles ?? ['Admin', 'Librarians'];
  }

  // When true the idle/empty panel is suppressed for every role: the panel only renders
  // while there is integration activity worth showing (in-progress or failure), so the
  // privileged "always visible" summary is gated the same way as the researcher view.
  private get hideWhenInactive(): boolean {
    return this.config?.hideWhenInactive === true;
  }

  protected readonly headingText = computed(() => {
    return this.config?.heading || '@integration-status-heading';
  });

  // Privileged roles see the full integration summary. Researchers only see
  // in-progress, failures, or integrations that went in-progress during this
  // session so completed background work is not shown on a fresh load.
  protected readonly displayIntegrations = computed<IntegrationStatusItem[]>(() => {
    const all = this.currentIntegrations();
    if (this.canSeeTechnicalDetails() && !this.hideWhenInactive) {
      return all;
    }
    const seen = this.seenInProgress();
    return all.filter(
      item =>
        this.isInProgress(item) ||
        this.isError(item) ||
        (item.integrationName === 'figshare' && item.outcome?.severity === 'pending') ||
        seen.has(item.traceId)
    );
  });

  // Privileged roles can see the panel empty state; researchers only render
  // when there is an integration worth showing or a save is waiting for status.
  // With hideWhenInactive the privileged always-on is dropped so every role is
  // gated to active/error integrations (or a pending save).
  protected readonly shouldRender = computed<boolean>(() => {
    if (this.hideWhenInactive) {
      return this.waitingForStatus() || this.displayIntegrations().length > 0;
    }
    return this.canSeeTechnicalDetails() || this.waitingForStatus() || this.displayIntegrations().length > 0;
  });

  constructor() {
    super();

    const readySignal = this.eventBus.selectSignal(FormComponentEventType.FORM_DEFINITION_READY);
    const saveSuccessSignal = this.eventBus.selectSignal(FormComponentEventType.FORM_SAVE_SUCCESS);

    effect(() => {
      readySignal();
      if (this.versionedPdf) return;
      this.initRoleResolution();
      this.resolveOidAndFetch();
    });

    effect(() => {
      const saveEvent = saveSuccessSignal();
      if (saveEvent && !this.versionedPdf) {
        const eventOid = (saveEvent as any)?.oid;
        if (eventOid) {
          this.oid.set(eventOid);
        }
        if (this.saveStatusTimeout !== null) {
          clearTimeout(this.saveStatusTimeout);
          this.saveStatusTimeout = null;
        }
        this.stopPolling();
        // Rapid-poll: check immediately, then poll after each response
        // for the configured duration before falling back to normal polling.
        this.waitingForStatus.set(true);
        this.rapidPollUntil = Date.now() + this.rapidPollDurationMs;
        this.graceRemaining = 3;
        this.gracePollActive.set(true);
        this.fetchStatus();
      }
    });
  }

  private initRoleResolution(): void {
    try {
      // RecordController supplies only roles belonging to the active brand.
      const host = this.formComponent;
      // Form dirtiness is mutable state; keep the deferred panel's guards current
      // even when this OnPush host has no new integration status to render.
      this.formEvents?.unsubscribe();
      this.formEvents = host.form?.events.subscribe(() => this.changeDetector.markForCheck());
      if (host.formConfigMeta?.figshareAdministration === true && !this.siblings) {
        this.formBrand = host.trimmedParams.branding();
        this.siblings = IntegrationStatusComponent.hosts.get(host) ?? new Set();
        this.siblings.add(this);
        IntegrationStatusComponent.hosts.set(host, this.siblings);
      }
      const roles = host.getExpressionRuntimeContext()?.user?.roles;
      this.canSeeTechnicalDetails.set(
        Array.isArray(roles) && roles.some(role => this.technicalDetailRoles.includes(role))
      );
    } catch {
      this.canSeeTechnicalDetails.set(false);
    }
  }

  private resolveOidAndFetch(): void {
    try {
      const fc = this.formComponent;
      const formOid = fc?.trimmedParams?.oid?.() ?? fc?.oid?.() ?? '';
      if (formOid) {
        this.oid.set(formOid);
        this.fetchStatus();
      }
    } catch {
      // formComponent not available (e.g. in tests), skip fetch
    }
  }

  private async fetchStatus(): Promise<void> {
    const currentOid = this.oid();
    if (!currentOid) {
      this.integrations.set([]);
      return;
    }

    try {
      const response = await this.recordService.getRecordIntegrationStatus(currentOid, {
        integrationName: this.integrationNames?.join(','),
      });
      this.integrations.set(response.integrations);
      this.hasError.set(false);
      const current = this.currentIntegrations();
      this.recordSeenInProgress(current);

      if (current.length > 0) {
        this.waitingForStatus.set(false);
      }

      // Rapid polling: fire again 100ms after each response, for up to 3s.
      if (this.rapidPollUntil !== null) {
        if (Date.now() < this.rapidPollUntil) {
          this.isPolling.set(true);
          setTimeout(() => this.fetchStatus(), this.rapidPollIntervalMs);
          return;
        }
        this.rapidPollUntil = null;
      }

      const hasInFlight = current.some(
        i =>
          !i.synthesized &&
          (i.status === 'started' || (i.integrationName === 'figshare' && i.outcome?.severity === 'pending'))
      );
      if (hasInFlight) {
        this.graceRemaining = 0;
        this.gracePollActive.set(false);
        this.startPolling();
      } else if (this.graceRemaining > 0) {
        this.graceRemaining--;
        this.gracePollActive.set(true);
        this.startPolling();
      } else {
        this.stopPolling();
      }
    } catch {
      this.hasError.set(true);
      this.waitingForStatus.set(false);
      this.stopPolling();
    }
  }

  private startPolling(): void {
    if (this.pollTimerId !== null) {
      return;
    }
    this.isPolling.set(true);
    this.pollAttempts = 0;
    this.pollTimerId = window.setInterval(() => {
      this.pollAttempts++;
      if (this.pollAttempts >= this.maxPollAttempts) {
        this.stopPolling();
        return;
      }
      this.fetchStatus();
    }, this.pollIntervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimerId !== null) {
      window.clearInterval(this.pollTimerId);
      this.pollTimerId = null;
    }
    this.isPolling.set(false);
    this.gracePollActive.set(false);
  }

  protected isInProgress(item: IntegrationStatusItem): boolean {
    return item.status === 'started' || item.outcome?.severity === 'in-progress';
  }

  protected isError(item: IntegrationStatusItem): boolean {
    return item.status === 'failed' || item.outcome?.severity === 'error';
  }

  private recordSeenInProgress(items: IntegrationStatusItem[]): void {
    const afterSave = this.waitingForStatus();
    const visible = items.filter(
      item =>
        !item.synthesized &&
        (afterSave ||
          this.isInProgress(item) ||
          (item.integrationName === 'figshare' && item.outcome?.severity === 'pending'))
    );
    if (visible.length) {
      this.seenInProgress.update(previous => new Set([...previous, ...visible.map(item => item.traceId)]));
    }
  }

  private readonly figshareReport = computed(() =>
    this.displayIntegrations().find(item => item.integrationName === 'figshare')
  );

  protected technicalArticleId(item: IntegrationStatusItem) {
    const articleId = this.getKeyResult(item, 'articleId');
    const report = this.figshareReport();
    return report && item.integrationName === 'figshare' && articleId === this.getKeyResult(report, 'articleId')
      ? null
      : articleId;
  }

  protected failureCategory(item: IntegrationStatusItem) {
    // Separate attempts can share the same last article observation. Use only the report's own status.
    if (item.status !== 'failed' || !this.liveFigshareLabel(item)) return null;
    switch (item.outcome?.state) {
      case 'repair_required':
        return 'repair';
      case 'configuration_error':
        return 'configuration_or_operation';
      default:
        return null;
    }
  }

  protected liveFigshareLabel(item: IntegrationStatusItem) {
    const label = item.outcome?.labelKey;
    return item.integrationName === 'figshare' && label?.startsWith('@figshare-live-') ? label : null;
  }

  protected reportBadge(item: IntegrationStatusItem, technical = false): string {
    const figshare = item.integrationName === 'figshare';
    const live = this.liveFigshareLabel(item);
    const outcome = technical && !live ? undefined : item.outcome;
    const prefix = figshare ? 'rb-int-figshare rb-int-' : 'text-bg-';
    if (live && outcome?.state === 'queued') return prefix + 'info';
    if (!outcome && item.status === 'pending') return prefix + 'secondary';
    switch (outcome?.severity ?? item.status) {
      case 'started':
      case 'in-progress':
        return prefix + 'info';
      case 'success':
        return prefix + 'success';
      case 'failed':
      case 'error':
        return prefix + 'danger';
      case 'pending':
      case 'warning':
        return prefix + 'warning';
      default:
        return prefix + 'secondary';
    }
  }

  protected statusLabel(status: string): string {
    switch (status) {
      case 'started':
        return '@integration-status-started';
      case 'success':
        return '@integration-status-success';
      case 'failed':
        return '@integration-status-failed';
      default:
        return status;
    }
  }

  protected doiKeyLabel(state: string): string {
    return state === 'published' ? '@integration-status-keyresult-doi-published' : '@integration-status-keyresult-doi';
  }

  protected integrationLabel(name: string): string {
    // Convention-based key so hooks can supply a friendly label for custom
    // integration names by shipping `@integration-status-name-<name>` i18n keys.
    // Built-in doi/figshare keys follow the same convention.
    return `@integration-status-name-${name}`;
  }

  protected getKeyResult(item: IntegrationStatusItem, key: string): string | null {
    const kr = item.keyResult;
    if (kr && typeof kr === 'object' && key in kr) {
      const val = (kr as Record<string, unknown>)[key];
      return typeof val === 'string' ? val : null;
    }
    return null;
  }

  protected timestampText(item: IntegrationStatusItem): string {
    const started = item.startedAt ? new Date(item.startedAt) : null;
    const completed = item.completedAt ? new Date(item.completedAt) : null;
    const ts = this.translationService;
    const noEscape = { interpolation: { escapeValue: false } };

    if (item.status === 'started' && started) {
      return ts.t('@integration-status-timestamp-started', { date: started.toLocaleString(), ...noEscape });
    }
    if (completed) {
      if (item.durationMs != null) {
        const secs = (item.durationMs / 1000).toFixed(1);
        return ts.t('@integration-status-timestamp-completed-with-duration', {
          date: completed.toLocaleString(),
          seconds: secs,
          ...noEscape,
        });
      }
      return ts.t('@integration-status-timestamp-completed', { date: completed.toLocaleString(), ...noEscape });
    }
    if (started) {
      return ts.t('@integration-status-timestamp-started', { date: started.toLocaleString(), ...noEscape });
    }
    return '';
  }

  ngOnDestroy(): void {
    this.formEvents?.unsubscribe();
    this.siblings?.delete(this);
    this.stopPolling();
    if (this.saveStatusTimeout !== null) {
      clearTimeout(this.saveStatusTimeout);
      this.saveStatusTimeout = null;
    }
  }
}
