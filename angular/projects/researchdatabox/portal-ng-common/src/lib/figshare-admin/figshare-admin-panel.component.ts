import { DecimalPipe } from '@angular/common';
import { afterNextRender, Component, ElementRef, inject, Injector, Input, OnChanges, OnDestroy, OnInit, output, signal, SimpleChanges, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { AdminDatePipe } from '../admin-date.pipe';
import { I18NextPipe } from '../i18next.pipe';
import { FigshareAdminApiService, figshareAdminError } from './figshare-admin-api.service';
import { DraftReconciliation, FigshareAdminRecordSummary, FigshareInspection } from './figshare-admin.models';
import { FigshareAdminStatusBadgeComponent, figshareStatusStyle } from './figshare-admin-status-badge.component';

@Component({
  selector: 'rb-figshare-admin-panel',
  standalone: true,
  imports: [AdminDatePipe, DecimalPipe, I18NextPipe, FigshareAdminStatusBadgeComponent],
  templateUrl: './figshare-admin-panel.component.html',
  styleUrl: './figshare-admin-panel.component.scss'
})
export class FigshareAdminPanelComponent implements OnInit, OnChanges, OnDestroy {
  @Input({ required: true }) oid!: string;
  @Input() hasUnsavedChanges = false;
  @Input() hostMode: 'embedded' | 'dashboard' = 'embedded';
  @Input() collapsedByDefault = true;
  readonly backToQueue = output<void>();
  readonly stateChanged = output<FigshareAdminRecordSummary>();

  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly failureAlert = viewChild<ElementRef<HTMLElement>>('failureAlert');
  private readonly api = inject(FigshareAdminApiService);
  private readonly context = this.api.portalContext$.pipe(takeUntilDestroyed());
  private portal: string | null = null;
  private read?: Subscription;
  private sequence = 0;
  protected readonly expanded = signal(false);
  protected readonly busy = signal<'inspect' | 'reconcile' | null>(null);
  protected readonly inspection = signal<FigshareInspection | null>(null);
  protected readonly result = signal<DraftReconciliation | null>(null);
  protected readonly error = signal<ReturnType<typeof figshareAdminError> | null>(null);
  protected guidanceStyle(summary: FigshareAdminRecordSummary) {
    if (summary.leaseActive) return figshareStatusStyle('waiting');
    if (summary.blockingReason === 'no_row' || summary.blockingReason === 'source_pending') {
      return { tone: 'info', icon: 'info-circle' };
    }
    const style = figshareStatusStyle(summary.status);
    return style.tone === 'danger' ? style : { tone: 'warning', icon: 'exclamation-circle' };
  }

  protected refreshedAt = '';

  ngOnInit() {
    if (this.hostMode === 'dashboard') {
      afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector });
    }
    this.context.subscribe(portal => {
      this.portal = portal;
      this.reset();
    });
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['oid'] && !changes['oid'].firstChange) this.reset();
  }

  ngOnDestroy() {
    this.cancel();
  }

  private cancel() {
    ++this.sequence;
    this.read?.unsubscribe();
    this.busy.set(null);
  }

  private reset() {
    this.cancel();
    this.inspection.set(null);
    this.result.set(null);
    this.error.set(null);
    this.refreshedAt = '';
    this.expanded.set(this.hostMode === 'dashboard' || !this.collapsedByDefault);
    if (this.expanded()) this.refresh();
  }

  protected toggle() {
    this.expanded.update(open => !open);
    if (this.expanded()) this.refresh();
    else this.cancel();
  }

  protected refresh() {
    if (!this.portal || !this.oid || this.busy()) return;
    const sequence = ++this.sequence;
    const oid = this.oid;
    this.inspection.set(null);
    this.error.set(null);
    this.result.set(null);
    this.busy.set('inspect');
    this.read = this.api.inspect(oid).subscribe({
      next: data => {
        if (sequence !== this.sequence || oid !== this.oid) return;
        this.refreshedAt = new Date().toISOString();
        this.inspection.set(data);
        this.busy.set(null);
        this.stateChanged.emit(data.summary);
      },
      error: error => this.failed(sequence, error)
    });
  }

  protected canReconcile(data: FigshareInspection) {
    return !data.summary.leaseActive && data.actionBlocks.reconcile === null &&
      data.availableActions.includes('reconcile');
  }

  protected reconcile() {
    const data = this.inspection();
    if (!data || this.busy() || !this.canReconcile(data)) return;
    const sequence = ++this.sequence;
    this.error.set(null);
    this.result.set(null);
    this.busy.set('reconcile');
    this.read = this.api.reconcile(this.oid, data.snapshot).subscribe({
      next: result => {
        if (sequence !== this.sequence || data.summary.oid !== this.oid) return;
        this.result.set(result);
        this.busy.set(null);
      },
      error: error => this.failed(sequence, error)
    });
  }

  private failed(sequence: number, error: unknown) {
    if (sequence !== this.sequence) return;
    const message = figshareAdminError(error);
    // The disclosure and read buttons retain focus during normal requests.
    // When a denial or stale response removes the focused control, focus the
    // explanation without pulling the user back from elsewhere in the form.
    if (message.invalidate && this.element.nativeElement.contains(document.activeElement)) {
      afterNextRender(() => {
        if (this.sequence === sequence && document.activeElement === document.body) {
          this.failureAlert()?.nativeElement.focus();
        }
      }, { injector: this.injector });
    }
    if (message.invalidate) this.inspection.set(null);
    this.error.set(message);
    this.busy.set(null);
  }

  protected reasonKey(reason: NonNullable<FigshareAdminRecordSummary['blockingReason']>) {
    // FA-09 through FA-13 also use these translations for action-specific blocks during review and recovery.
    if (reason === 'configuration_unavailable') return 'figshare-admin-block-config-unavailable';
    if (reason === 'evidence_unmet') return 'figshare-admin-error-evidence-unmet';
    return 'figshare-admin-block-' + reason.replaceAll('_', '-');
  }

  protected fileSize(bytes: number) {
    const unit = bytes < 1000 ? 0 : Math.min(4, Math.floor(Math.log10(bytes) / 3));
    return { value: bytes / 1000 ** unit, unit: ['B', 'kB', 'MB', 'GB', 'TB'][unit] };
  }
}
