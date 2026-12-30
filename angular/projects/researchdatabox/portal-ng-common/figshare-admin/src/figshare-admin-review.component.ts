import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  NgZone,
  OnDestroy,
  OnInit,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Subscription, take } from 'rxjs';
import { AdminDatePipe } from '@researchdatabox/portal-ng-common';
import { AdminDiscardDialogComponent } from '@researchdatabox/portal-ng-common';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { I18NextPipe } from '@researchdatabox/portal-ng-common';
import { FigshareAdminApiService, figshareAdminError } from './figshare-admin-api.service';
import { CorrectionDetails, fileSize } from './figshare-admin-actions';
import { FigshareAdminPendingService, PendingCorrection } from './figshare-admin-pending.service';
import {
  FigshareAcknowledgement,
  FigshareApplied,
  FigshareArgument,
  FigshareInspection,
  FigshareOutcome,
  FigsharePreview,
  FigsharePreviewInput,
} from '@researchdatabox/portal-ng-common';

type Failure = ReturnType<typeof figshareAdminError>;
type Phase = 'details' | 'previewing' | 'review' | 'applying' | 'checking' | 'pending';

@Component({
  selector: 'rb-figshare-admin-review',
  standalone: true,
  imports: [DecimalPipe, NgTemplateOutlet, AdminDatePipe, AdminDiscardDialogComponent, I18NextPipe],
  templateUrl: './figshare-admin-review.component.html',
  styleUrl: './figshare-admin-review.component.scss',
})
export class FigshareAdminReviewComponent implements OnInit, OnDestroy {
  readonly portal = input.required<string>();
  readonly recovery = input<PendingCorrection>();
  readonly inspection = input.required<FigshareInspection>();
  readonly details = input.required<CorrectionDetails>();
  readonly dashboard = input(false);
  readonly refreshRequired = input(false);
  readonly dirty = input.required<boolean>();
  readonly cancelled = output<void>();
  readonly previewing = output<void>();
  readonly applied = output<FigshareApplied>();
  readonly refused = output<Failure & { keepDraft?: boolean }>();

  private readonly translations = inject(TranslationService);
  private readonly api = inject(FigshareAdminApiService);
  private readonly injector = inject(Injector);
  private readonly zone = inject(NgZone);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly alert = viewChild<ElementRef<HTMLElement>>('alert');
  private readonly requests = new Subscription();
  private previewRequest?: Subscription;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly pending = inject(FigshareAdminPendingService);
  private submission?: PendingCorrection;

  protected readonly phase = signal<Phase>('details');
  readonly locked = computed(() => ['applying', 'checking', 'pending'].includes(this.phase()));
  protected readonly review = signal<FigsharePreview | null>(null);
  protected readonly expiresSoon = signal(false);
  protected readonly failure = signal<Failure | null>(null);
  protected readonly discard = signal<(() => void) | null>(null);
  protected reason = '';
  protected edited = false;
  protected fieldFailure?: { field: FigshareArgument; key: string };
  protected fields: FigsharePreviewInput['arguments'] = {};
  protected confirmations: FigsharePreviewInput['acknowledgements'] = {};

  constructor() {
    this.focus();
  }

  ngOnInit() {
    this.submission = this.recovery();
    if (this.submission) {
      this.phase.set('pending');
      afterNextRender(() => this.checkOutcome(), { injector: this.injector });
    }
  }

  private focus(error = false) {
    afterNextRender(() => (error ? this.alert() : this.heading())?.nativeElement.focus(), { injector: this.injector });
  }

  ngOnDestroy() {
    this.stop();
  }

  stop() {
    clearTimeout(this.timer);
    this.requests.unsubscribe();
  }

  protected readonly fileSize = fileSize;

  protected get validReason() {
    const length = this.reason.trim().length;
    return length > 0 && length <= 400 && !/\p{Cc}/u.test(this.reason);
  }

  protected fieldError(key: FigshareArgument) {
    if (this.fieldFailure?.field === key) return this.fieldFailure.key;
    const value = this.fields[key];
    return value === undefined ? null : this.details().argumentError?.(key, value);
  }

  protected get missingArguments() {
    return this.details().fields.filter(key => !this.fields[key]?.trim() || this.fieldError(key));
  }

  protected get missingItems() {
    const items: string[] = this.missingArguments.map(key => (key === 'articleId' ? 'article' : 'owner'));
    if (this.missingAcknowledgement) items.push('ack');
    if (!this.validReason) items.push('reason');
    return new Intl.ListFormat(this.translations.getCurrentLanguage?.() || 'en').format(
      items.map(item => String(this.translations.t('figshare-admin-review-input-' + item)))
    );
  }

  protected get missingAcknowledgement() {
    return this.details().acknowledgements.some(key => !this.confirmations[key]);
  }

  protected setArgument(key: FigshareArgument, value: string) {
    if (this.fields[key] === value && this.fieldFailure?.field !== key) return;
    this.fields[key] = value;
    if (this.fieldFailure?.field === key) this.clearFieldFailure();
    this.confirmations = {};
    this.failure.set(null);
  }

  protected get needsInput() {
    return (
      this.refreshRequired() || !this.validReason || this.missingArguments.length > 0 || this.missingAcknowledgement
    );
  }

  protected get ready() {
    return this.phase() === 'details' && !this.dirty() && !this.needsInput;
  }

  protected confirm(key: FigshareAcknowledgement, checked: boolean) {
    if (checked) this.confirmations[key] = true;
    else delete this.confirmations[key];
  }

  protected cancel() {
    this.confirmDiscard(() => this.cancelled.emit());
  }

  hasDraft() {
    return (
      !!this.review() ||
      !!this.reason ||
      Object.values(this.fields).some(Boolean) ||
      !!Object.keys(this.confirmations).length
    );
  }

  confirmDiscard(leave: () => void) {
    if (this.locked() || this.discard()) return;
    if (this.phase() === 'previewing') {
      this.previewRequest?.unsubscribe();
      this.phase.set('details');
    }
    if (this.hasDraft()) {
      this.discard.set(leave);
    } else leave();
  }

  protected requestPreview() {
    if (!this.ready || this.discard()) return;
    const data = this.inspection();
    const file = this.details().file;
    this.failure.set(null);
    this.previewing.emit();
    this.phase.set('previewing');
    this.previewRequest = this.api
      .preview(data.summary.oid, this.details(), {
        snapshot: data.snapshot,
        reason: this.reason.trim(),
        arguments: file ? { receiptRef: file.receiptRef, fileId: file.fileId } : { ...this.fields },
        acknowledgements: { ...this.confirmations },
      })
      .pipe(take(1))
      .subscribe({
        next: result => {
          this.review.set(result);
          this.phase.set('review');
          this.focus();
          this.watchExpiry(Date.parse(result.expiresAt));
        },
        error: err => {
          const failure = figshareAdminError(err, undefined, this.details().action);
          if (failure.invalidate) return this.refused.emit({ ...failure, refused: false });
          this.phase.set('details');
          this.markField(failure);
          this.failure.set(failure);
          this.focus(true);
        },
      });
    this.requests.add(this.previewRequest);
  }

  private watchExpiry(expires: number) {
    const left = expires - Date.now();
    if (!Number.isFinite(left) || left <= 0) return this.refused.emit(figshareAdminError(null, 'preview_expired'));
    this.expiresSoon.set(left <= 120000);
    this.zone.runOutsideAngular(() => {
      this.timer = setTimeout(
        () => this.zone.run(() => this.watchExpiry(expires)),
        this.expiresSoon() ? left : left - 120000
      );
    });
  }

  protected edit() {
    if (this.phase() !== 'review') return;
    clearTimeout(this.timer);
    this.review.set(null);
    this.confirmations = {};
    this.edited = true;
    this.phase.set('details');
    this.focus();
  }

  protected apply() {
    const review = this.review();
    if (this.dirty() || this.phase() !== 'review' || this.discard() || !review) return;
    clearTimeout(this.timer);
    if (Date.now() >= Date.parse(review.expiresAt))
      return this.refused.emit(figshareAdminError(null, 'preview_expired'));
    // Consume the review synchronously, before any request. Only outcome lookup may reuse the ID.
    this.submission = { actor: review.actor, action: review.action, previewId: review.previewId };
    this.pending.remember(this.portal(), review.target.oid, this.submission);
    this.review.set(null);
    this.phase.set('applying');
    this.requests.add(
      this.api
        .apply(review.target.oid, review.previewId, this.details())
        .pipe(take(1))
        .subscribe({
          next: result => this.resolve(result),
          error: err => {
            const failure = figshareAdminError(err, undefined, this.details().action);
            if (failure.refused) {
              this.finish();
              // Apply returns unresolved if access is lost during recovery after a possible write.
              if (failure.status === 403 && err.error?.errors?.[0]?.code === 'forbidden_role') {
                failure.key = 'figshare-admin-apply-forbidden';
              }
              this.reject(failure);
            } else this.checkOutcome();
          },
        })
    );
  }

  protected checkOutcome() {
    if (!this.submission || this.requests.closed || this.phase() === 'checking') return;
    this.phase.set('checking');
    this.failure.set(null);
    this.requests.add(
      this.api
        .outcome(this.inspection().summary.oid, this.submission.previewId, this.details())
        .pipe(take(1))
        .subscribe({
          next: result => this.resolve(result),
          // A failed lookup says nothing about the write. Keep its reference private until access is verified.
          error: () => this.unresolved(),
        })
    );
  }

  fieldForError(key: string) {
    const fields = this.details().fields;
    if (
      fields.includes('ownerId') &&
      ['figshare-admin-error-owner-account', 'figshare-admin-block-owner-required'].includes(key)
    ) {
      return 'ownerId';
    }
    if (
      fields.includes('articleId') &&
      [
        'figshare-admin-block-duplicate-binding',
        'figshare-admin-error-same-article',
        'figshare-admin-binding-inaccessible',
      ].includes(key)
    )
      return 'articleId';
    return null;
  }

  private markField({ key }: Failure) {
    const field = this.fieldForError(key);
    if (field) this.fieldFailure = { field, key };
  }

  clearFieldFailure() {
    this.fieldFailure = undefined;
  }

  private reject(failure: Failure) {
    // A consumed preview cannot be reused. Keep only this tab's editable draft.
    const keepDraft = !failure.invalidate && !this.recovery() && failure.key !== 'figshare-admin-error-preview-expired';
    if (keepDraft) {
      this.markField(failure);
      this.confirmations = {};
      this.edited = false;
      this.phase.set('details');
    }
    this.refused.emit({ ...failure, refused: true, keepDraft });
  }

  private unresolved(correlationId: string | null = null) {
    this.refused.emit({
      ...figshareAdminError(null),
      key: 'figshare-admin-review-unresolved',
      invalidate: true,
      correlationId,
    });
  }

  private finish() {
    if (this.submission) this.pending.finish(this.portal(), this.inspection().summary.oid, this.submission);
    this.submission = undefined;
  }

  private resolve(result: FigshareOutcome) {
    if (result.state !== 'pending' && result.state !== 'unresolved') this.finish();
    switch (result.state) {
      case 'applied':
        return this.applied.emit(result);
      case 'expired':
        return this.refused.emit(figshareAdminError(null, 'preview_expired'));
      case 'rejected':
        return this.reject(figshareAdminError(null, result.code, this.details().action));
      case 'unresolved':
        return this.unresolved(this.submission?.previewId);
      case 'pending':
        this.phase.set('pending');
        this.focus(true);
    }
  }
}
