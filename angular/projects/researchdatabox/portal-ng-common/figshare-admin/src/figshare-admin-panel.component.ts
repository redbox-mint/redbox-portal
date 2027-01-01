import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  output,
  signal,
  SimpleChanges,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { map, Subscription, switchMap } from 'rxjs';
import { AdminDatePipe } from '@researchdatabox/portal-ng-common';
import { I18NextPipe } from '@researchdatabox/portal-ng-common';
import { FigshareAdminApiService, figshareAdminError } from './figshare-admin-api.service';
import {
  DraftReconciliation,
  FigshareAdminRecordSummary,
  FigshareApplied,
  FigshareCorrection,
  FigshareInspection,
} from '@researchdatabox/portal-ng-common';
import {
  CorrectionDetails,
  correctionsFor,
  fileRepair,
  fileSize,
  queuedUpload,
  refreshedSelection,
} from './figshare-admin-actions';
import { FigshareAdminPendingService, PendingCorrection } from './figshare-admin-pending.service';
import { FigshareAdminReviewComponent } from './figshare-admin-review.component';
import { FigshareAdminStatusBadgeComponent, figshareStatusStyle } from '@researchdatabox/portal-ng-common';

@Component({
  selector: 'rb-figshare-admin-panel',
  standalone: true,
  imports: [
    AdminDatePipe,
    DecimalPipe,
    NgTemplateOutlet,
    I18NextPipe,
    FigshareAdminStatusBadgeComponent,
    FigshareAdminReviewComponent,
  ],
  templateUrl: './figshare-admin-panel.component.html',
  styleUrl: './figshare-admin-panel.component.scss',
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
  private readonly pending = inject(FigshareAdminPendingService);
  protected recovery?: PendingCorrection;
  private readonly api = inject(FigshareAdminApiService);
  private readonly context = this.api.portalContext$.pipe(takeUntilDestroyed());
  protected readonly review = viewChild(FigshareAdminReviewComponent);
  protected corrections: readonly CorrectionDetails[] = [];
  protected readonly selection = signal<CorrectionDetails | null>(null);
  protected readonly success = signal<{ action: FigshareCorrection; reference: string } | null>(null);
  private readonly outcome = viewChild<ElementRef<HTMLElement>>('outcome');
  private readonly refreshButton = viewChild<ElementRef<HTMLButtonElement>>('refreshButton');
  private readonly reconcileButton = viewChild<ElementRef<HTMLButtonElement>>('reconcileButton');
  private readonly reconcileResult = viewChild<ElementRef<HTMLElement>>('reconcileResult');
  private trigger?: HTMLButtonElement;
  protected portal: string | null = null;
  private read?: Subscription;
  private sequence = 0;
  protected readonly expanded = signal(false);
  protected readonly busy = signal<'inspect' | 'reconcile' | null>(null);
  protected readonly inspection = signal<FigshareInspection | null>(null);
  readonly currentStatus = computed(() => this.inspection()?.summary.status);
  protected readonly unavailable = computed(() => {
    const data = this.inspection();
    if (!data || this.selection() || this.success()) return [];
    return this.corrections.flatMap(({ action }) => {
      const block = data.actionBlocks[action];
      if (
        !block ||
        block === data.summary.blockingReason ||
        (data.summary.blockingReason === 'duplicate_binding' && block === 'evidence_unmet') ||
        (this.waitingForWorker() && block === 'active_receipts_block_relink')
      )
        return [];
      return [{ action, block }];
    });
  });
  protected readonly successNext = computed(() => {
    const saved = this.success();
    if (!saved) return null;
    if (saved.action === 'confirm-publication-return') {
      const data = this.inspection();
      if (!data) return null;
      if (data.summary.status === 'queued') return 'figshare-admin-return-queued';
      if (data.summary.leaseActive || data.actionBlocks.resume || !data.availableActions.includes('resume'))
        return null;
    }
    return 'figshare-admin-outcome-' + saved.action + '-next';
  });
  protected readonly files = computed(() => {
    const data = this.inspection();
    if (!data) return [];
    const rows = data.receipts.map(file => {
      const actions = [fileRepair(data, 'bind-file', file), fileRepair(data, 'resume-upload', file)];
      const blocks = new Set(Object.values(file.actionBlocks));
      if (file.state === 'deleting') blocks.add('pending_file_delete');
      // Completed, linked and removed files need no upload repair.
      if (file.kind !== 'hosted' || !['initialising', 'uploading'].includes(file.state))
        blocks.delete('receipt_mismatch');
      return {
        file,
        queued: queuedUpload(data, file),
        blocks: [...blocks].filter(Boolean),
        actions: actions.filter(item => !item.hidden),
        hasChoice: actions.every(item => !item.hidden),
      };
    });
    // Keep the interrupted receipts next to the decision, ahead of completed files.
    if (data.summary.blockingReason === 'interrupted_upload' && !rows.some(row => row.queued)) {
      rows.sort((a, b) => Number(b.actions.length > 0) - Number(a.actions.length > 0));
    }
    return rows;
  });
  protected readonly hasUploadChoice = computed(() => this.files().some(row => row.hasChoice));
  protected readonly queuedRepair = computed(() => this.files().some(row => row.queued));
  protected readonly waitingForWorker = computed(() => {
    const summary = this.inspection()?.summary;
    if (summary?.status !== 'queued') return false;
    if (summary.blockingReason === 'uncertain_publication') return summary.nextAction === 'resume';
    return this.queuedRepair() && (!summary.blockingReason || summary.blockingReason === 'interrupted_upload');
  });
  protected readonly result = signal<DraftReconciliation | null>(null);
  protected readonly suggested = computed(() => {
    const summary = this.inspection()?.summary;
    if (
      !summary ||
      this.selection() ||
      this.waitingForWorker() ||
      this.queuedRepair() ||
      summary.blockingReason === 'interrupted_upload'
    )
      return null;
    const draft = this.result();
    if (draft) return draft.outcome === 'unique' ? 'resume' : null;
    if (summary.nextAction === 'resume' && summary.status === 'failed') {
      const category = this.inspection()?.history.workerObservation?.errorCategory;
      if (category !== 'http' && category !== 'transport') return null;
    }
    return summary.nextAction;
  });
  protected correctionFailed = false;
  protected refreshRequired = false;
  protected refreshError?: string;
  protected readonly changeAction = computed(() => {
    const key = this.error()?.key;
    return (
      key === 'figshare-admin-error-newer-version-visible' ||
      key === 'figshare-admin-block-file-completed' ||
      key === 'figshare-admin-block-file-not-completed'
    );
  });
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

  protected start(details: CorrectionDetails, button: HTMLButtonElement) {
    if (this.hasUnsavedChanges || this.busy() || this.selection()) return;
    this.trigger = button;
    this.success.set(null);
    this.clearFailure();
    this.selection.set(details);
  }

  private closeReview() {
    this.review()?.stop();
    this.selection.set(null);
    this.recovery = undefined;
    this.trigger = undefined;
  }

  protected restoreFocus() {
    const button = this.trigger;
    this.closeReview();
    if (this.refreshRequired && !this.busy()) this.refresh();
    else if (this.correctionFailed) this.clearFailure();
    this.success.set(null);
    afterNextRender(
      () => {
        if (!button?.isConnected || button.disabled) {
          this.refreshButton()?.nativeElement.focus();
          return;
        }
        const disclosure = button.closest('details');
        if (disclosure) disclosure.open = true;
        button.focus();
      },
      { injector: this.injector }
    );
  }

  protected recorded(action: CorrectionDetails, result: FigshareApplied) {
    this.closeReview();
    this.success.set({ action: action.action, reference: result.correctionRef });
    this.refresh();
    afterNextRender(() => this.outcome()?.nativeElement.focus(), { injector: this.injector });
  }

  protected refused(message: ReturnType<typeof figshareAdminError> & { keepDraft?: boolean }) {
    if (!message.keepDraft) this.closeReview();
    if (message.invalidate) {
      this.inspection.set(null);
      this.result.set(null);
    }
    this.correctionFailed = true;
    this.refreshRequired = !!message.keepDraft;
    this.error.set({
      ...message,
      retry: true,
      warning: message.warning || message.status === 409 || message.key === 'figshare-admin-error-preview-expired',
    });
    afterNextRender(() => this.failureAlert()?.nativeElement.focus(), { injector: this.injector });
  }

  protected clearFailure() {
    this.error.set(null);
    this.correctionFailed = false;
    this.refreshRequired = false;
    this.refreshError = undefined;
  }

  private reset() {
    this.closeReview();
    this.success.set(null);
    this.cancel();
    this.inspection.set(null);
    this.result.set(null);
    this.clearFailure();
    this.refreshedAt = '';
    this.expanded.set(this.hostMode === 'dashboard' || !this.collapsedByDefault);
    if (this.expanded()) this.refresh();
  }

  guardsHistoryBack() {
    const review = this.review();
    return review && (review.locked() || review.hasDraft());
  }

  requestExit(action: 'toggle' | 'back' | 'refresh' | 'reconcile') {
    if (action === 'refresh' && this.refreshRequired && !this.changeAction()) return this.refresh(true);
    const leave = () => {
      if (action === 'back') this.backToQueue.emit();
      else if (action === 'toggle') this.toggle();
      else if (action === 'reconcile') this.reconcile();
      else this.refresh();
    };
    const review = this.review();
    if (review) review.confirmDiscard(leave);
    else leave();
  }

  private toggle() {
    this.expanded.update(open => !open);
    if (this.expanded()) this.refresh();
    else {
      this.closeReview();
      this.success.set(null);
      this.cancel();
    }
  }

  private refresh(retainDraft = false) {
    if (!this.portal || !this.oid || this.busy() || (this.selection() && this.review()?.locked())) return;
    const prior = retainDraft ? this.inspection() : null;
    if (!prior && this.selection()) this.closeReview();
    const sequence = ++this.sequence;
    const oid = this.oid;
    const previous = this.error();
    this.refreshError = undefined;
    if (!prior) {
      this.inspection.set(null);
      this.clearFailure();
    }
    this.result.set(null);
    this.busy.set('inspect');
    const portal = this.portal;
    this.read = this.api
      .inspect(oid)
      .pipe(switchMap(data => this.pending.lookup(portal, oid).pipe(map(pending => ({ data, pending })))))
      .subscribe({
        next: ({ data, pending }) => {
          if (sequence !== this.sequence || oid !== this.oid) return;
          const corrections = correctionsFor(data);
          const returnQueued =
            this.success()?.action === 'confirm-publication-return' && data.summary.status === 'queued';
          this.corrections = corrections.filter(item => !item.hidden && !(returnQueued && item.action === 'resume'));
          const selected = this.selection();
          if (prior && selected) {
            const next = refreshedSelection(prior, data, selected);
            this.refreshRequired = false;
            if (next && !pending) {
              this.selection.set(next);
              this.review()?.clearFieldFailure();
            } else {
              this.closeReview();
              this.clearFailure();
              if (!pending)
                this.refused({
                  ...figshareAdminError(null),
                  key: 'figshare-admin-review-target-changed',
                  warning: true,
                });
            }
          }
          if (pending) {
            const details = corrections.find(item => item.action === pending.action);
            if (!details) return this.failed(sequence, new Error());
            this.recovery = pending;
            this.selection.set(details);
          }
          this.refreshedAt = new Date().toISOString();
          this.inspection.set(data);
          this.busy.set(null);
          this.stateChanged.emit(data.summary);
        },
        error: error => {
          if (prior && sequence === this.sequence && this.selection()) {
            const failure = figshareAdminError(error);
            if (!failure.invalidate) {
              this.busy.set(null);
              this.refreshError = failure.key;
              this.failureAlert()?.nativeElement.focus();
              return;
            }
            this.closeReview();
            this.clearFailure();
          }
          // A premature refresh must not replace recovery guidance with a same-tab sign-in link.
          if (previous?.key === 'figshare-admin-review-unresolved' && sequence === this.sequence) {
            this.busy.set(null);
            this.refused({ ...previous, correlationId: null });
          } else this.failed(sequence, error);
        },
      });
  }

  protected signInDestination() {
    // The protected edit route runs checkAuth, which saves the local URL in
    // the session before redirecting to login. The dashboard itself returns 401.
    if (!this.portal) return null;
    const base = new URL(this.portal, location.origin);
    if (base.origin !== location.origin || base.pathname.startsWith('//')) return null;
    if (!this.oid || this.oid === '.' || this.oid === '..' || /[/\\]/.test(this.oid)) return null;
    return base.pathname + '/record/edit/' + encodeURIComponent(this.oid);
  }

  protected canReconcile(data: FigshareInspection) {
    return (
      !data.summary.leaseActive && data.actionBlocks.reconcile === null && data.availableActions.includes('reconcile')
    );
  }

  private reconcile() {
    const data = this.inspection();
    if (!data || this.busy() || this.review()?.locked() || !this.canReconcile(data)) return;
    this.closeReview();
    const sequence = ++this.sequence;
    this.clearFailure();
    this.result.set(null);
    this.busy.set('reconcile');
    this.read = this.api.reconcile(this.oid, data.snapshot).subscribe({
      next: result => {
        if (sequence !== this.sequence || data.summary.oid !== this.oid) return;
        this.result.set(result);
        this.busy.set(null);
        afterNextRender(
          () => {
            if (sequence !== this.sequence || document.activeElement !== this.reconcileButton()?.nativeElement) return;
            const region = this.reconcileResult()?.nativeElement;
            if (!region) return;
            const { top, bottom } = region.getBoundingClientRect();
            if (top < 0 || bottom > window.innerHeight) {
              region.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
            }
          },
          { injector: this.injector }
        );
      },
      error: error => this.failed(sequence, error),
    });
  }

  private failed(sequence: number, error: unknown) {
    if (sequence !== this.sequence) return;
    const message = figshareAdminError(error);
    // Keep recovery next in the tab order without interrupting edits elsewhere on the form.
    afterNextRender(
      () => {
        if (this.sequence !== sequence || this.success()) return;
        if (document.activeElement === document.body || this.element.nativeElement.contains(document.activeElement)) {
          this.failureAlert()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
    if (message.invalidate) this.inspection.set(null);
    this.error.set(message);
    this.busy.set(null);
  }

  protected reasonKey(reason: NonNullable<FigshareAdminRecordSummary['blockingReason']>) {
    if (reason === 'configuration_unavailable') return 'figshare-admin-block-config-unavailable';
    if (reason === 'evidence_unmet') {
      return this.inspection()?.actionBlocks.link === reason
        ? 'figshare-admin-binding-repair'
        : 'figshare-admin-error-evidence-unmet';
    }
    return 'figshare-admin-block-' + reason.replaceAll('_', '-');
  }

  protected readonly fileSize = fileSize;
}
