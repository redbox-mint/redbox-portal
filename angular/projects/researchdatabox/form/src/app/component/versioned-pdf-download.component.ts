import { Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { I18NextPipe, RecordService, type RecordPdfStatus } from '@researchdatabox/portal-ng-common';
import { Subscription, timeout } from 'rxjs';
import type { FormComponent } from '../form.component';
import { FormComponentEventBus, FormComponentEventType, FormStateFacade } from '../form-state';

const pollIntervalMs = 2000;
const readyPollIntervalMs = 10000;
const enqueueGraceMs = 6000;
const pollBudgetMs = 120000;
const requestTimeoutMs = 8000;

type PdfRequest = { oid: string; revision: number; prefix: string; justSaved: boolean };

@Component({
  selector: 'redbox-versioned-pdf-download',
  imports: [I18NextPipe],
  template: `
    <div class="rb-versioned-pdf mt-3">
      <p role="status" aria-live="polite" aria-atomic="true" class="mb-2">{{ message() | i18next }}</p>
      <div class="d-flex flex-wrap align-items-center gap-2">
        @if (canDownload()) {
          <button type="button" class="btn btn-default" (click)="downloadCurrent()" [disabled]="checkingDownload()">
            <i class="fa fa-download" aria-hidden="true"></i>
            {{ (config().downloadLabel ?? '@record-pdf-download') | i18next }}
          </button>
        }
        @if (state()?.status === 'unavailable') {
          <button type="button" class="btn btn-default" (click)="checkAgain()">{{ '@record-pdf-check-again' | i18next }}</button>
        }
        @if (state()?.status === 'superseded') {
          <button type="button" class="btn btn-default" (click)="reload()">{{ '@record-pdf-reload' | i18next }}</button>
        }
        @if (previousFile(); as file) {
          <a [href]="downloadUrl(file.fileId)">
            {{ '@record-pdf-download-previous' | i18next }}
          </a>
          <time class="text-muted" [attr.datetime]="file.generatedAt">{{ formatDate(file.generatedAt) }}</time>
        }
      </div>
    </div>
  `
})
export class VersionedPdfDownloadComponent {
  readonly form = input.required<FormComponent>();
  readonly config = input.required<{ prefix: string; downloadLabel?: string; fileName?: string }>();
  private readonly recordService = inject(RecordService);
  private readonly dirty = computed(() => this.form().formGroupStatus().dirty);
  private readonly saving = inject(FormStateFacade).isSaving;
  private readonly saveEvent = inject(FormComponentEventBus).selectSignal(FormComponentEventType.FORM_SAVE_SUCCESS);
  private readonly destroyRef = inject(DestroyRef);
  private readonly result = signal<{ request: PdfRequest; status: RecordPdfStatus } | null>(null);
  private readonly restart = signal(0);
  protected readonly checkingDownload = signal(false);
  private downloadCheck?: Subscription;

  private readonly request = computed<PdfRequest | null>(() => {
    const form = this.form();
    const baseline = form.recordBaseline();
    const oid = form.trimmedParams.oid();
    const event = this.saveEvent();
    const matchesSave = !!oid && event?.oid === oid && event.formScopeId === form.eventScopeId &&
      event.response?.concurrency?.resolution !== 'already-current';
    const createRevision = form.reopenedCreateRevision();
    const justSaved = matchesSave || createRevision !== undefined;
    const revision = matchesSave ? event.response?.concurrency?.savedRevision : createRevision ?? baseline?.revision;
    return oid && typeof revision === 'number' && baseline?.oid === oid
      ? { oid, revision, prefix: this.config().prefix, justSaved }
      : null;
  }, {
    equal: (a, b) => a === b || !!a && !!b && a.oid === b.oid && a.revision === b.revision &&
      a.prefix === b.prefix && a.justSaved === b.justSaved
  });

  protected readonly state = computed(() => {
    const result = this.result();
    return result && result.request === this.request() ? result.status : null;
  });
  protected readonly canDownload = computed(() =>
    !this.dirty() && !this.saving() && this.state()?.status === 'ready' && !!this.state()?.file
  );
  protected readonly previousFile = computed(() =>
    this.dirty() ? this.state()?.file ?? this.state()?.previous : this.state()?.previous
  );

  protected readonly message = computed(() => {
    const status = this.state()?.status;
    if (status === 'superseded') return '@record-pdf-superseded';
    if (this.dirty() || !this.form().trimmedParams.oid()) return '@record-pdf-save';
    if (status === 'ready') return '@record-pdf-ready';
    if (status === 'failed') return '@record-pdf-failed';
    if (status === 'unavailable' || !this.request()) return '@record-pdf-unavailable';
    if (status === 'untracked' && !this.request()?.justSaved) return '@record-pdf-save';
    return '@record-pdf-preparing';
  });

  constructor() {
    effect(onCleanup => {
      const request = this.request();
      this.restart();
      this.downloadCheck?.unsubscribe();
      this.checkingDownload.set(false);
      if (!request) return;

      let timer: ReturnType<typeof setTimeout> | undefined;
      let subscription: Subscription | undefined;
      const started = Date.now();
      const deadline = started + pollBudgetMs;
      const poll = () => {
        if (this.request() !== request) return;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          if (this.state()?.status !== 'ready') this.unavailable(request);
          return;
        }
        subscription = this.recordService.getVersionedPdfStatus(request.oid, request.revision, request.prefix)
          .pipe(timeout(Math.min(remaining, requestTimeoutMs))).subscribe({
            next: status => {
              if (!this.acceptStatus(request, status)) return;
              if (status.status === 'failed' || status.status === 'superseded') return;
              if (status.status === 'untracked' && !request.justSaved && Date.now() - started >= enqueueGraceMs) return;
              timer = setTimeout(poll, status.status === 'ready' ? readyPollIntervalMs : pollIntervalMs);
            },
            error: () => {
              if (this.request() !== request) return;
              this.unavailable(request);
              timer = setTimeout(poll, pollIntervalMs);
            }
          });
      };
      untracked(poll);
      onCleanup(() => {
        clearTimeout(timer);
        subscription?.unsubscribe();
      });
    });
    this.destroyRef.onDestroy(() => this.downloadCheck?.unsubscribe());
  }

  protected checkAgain(): void {
    this.restart.update(value => value + 1);
  }

  protected downloadCurrent(): void {
    const request = this.request();
    if (!request || !this.canDownload() || this.checkingDownload()) return;
    this.checkingDownload.set(true);
    this.downloadCheck = this.recordService.getVersionedPdfStatus(request.oid, request.revision, request.prefix)
      .pipe(timeout(requestTimeoutMs)).subscribe({
        next: status => {
          this.checkingDownload.set(false);
          if (!this.acceptStatus(request, status)) return;
          if (status.status === 'ready' && status.file && this.canDownload()) {
            window.location.assign(this.downloadUrl(status.file.fileId));
          }
        },
        error: () => {
          this.checkingDownload.set(false);
          if (this.request() === request) this.unavailable(request);
        }
      });
  }

  protected reload(): void {
    window.location.reload();
  }

  protected formatDate(date: string): string {
    return new Date(date).toLocaleString();
  }

  protected downloadUrl(fileId: string): string {
    const oid = encodeURIComponent(this.form().trimmedParams.oid());
    const fileName = encodeURIComponent(this.config().fileName ?? 'record.pdf');
    return `${this.recordService.brandingAndPortalUrl}/record/${oid}/datastream?datastreamId=${encodeURIComponent(fileId)}&fileName=${fileName}`;
  }

  private acceptStatus(request: PdfRequest, status: RecordPdfStatus): boolean {
    if (this.request() !== request || this.state()?.status === 'superseded') return false;
    this.result.set({ request, status });
    return true;
  }

  private unavailable(request: PdfRequest): void {
    const previous = this.state()?.file ?? this.state()?.previous;
    this.acceptStatus(request, { status: 'unavailable', previous });
  }
}
