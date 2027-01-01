import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  I18NextPipe,
  RecordService,
  TranslationService,
  type RecordPdfStatus,
} from '@researchdatabox/portal-ng-common';
import type { VersionedPdfConfig } from '@researchdatabox/sails-ng-common';
import { SaveButtonComponent } from './save-button.component';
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
  styles: [
    `
      .rb-versioned-pdf {
        max-inline-size: 42rem;
        border: 1px solid var(--bs-border-color, #d4d9de);
        border-radius: var(--bs-border-radius, 0.375rem);
        background: var(--bs-body-bg, white);
      }

      .rb-pdf-heading {
        padding: 0.75rem 1rem;
        background: var(--bs-tertiary-bg, #f5f6f7);
        border-block-end: 1px solid var(--bs-border-color, #d4d9de);
        border-radius: inherit;
        border-end-start-radius: 0;
        border-end-end-radius: 0;
      }

      .rb-pdf-body {
        padding: 1rem;
        overflow-wrap: anywhere;
      }

      .rb-pdf-previous {
        border-block-start: 1px solid var(--bs-border-color, #d4d9de);
        padding-block-start: 0.75rem;
        font-size: 0.9em;
      }

      .rb-pdf-previous a {
        color: inherit;
        text-decoration: underline;
      }

      @media (max-width: 575.98px) {
        .rb-pdf-action {
          inline-size: 100%;
        }
        .rb-pdf-previous a {
          display: block;
          padding-block: 0.375rem;
        }
      }
    `,
  ],
  template: `
    <section class="rb-versioned-pdf my-3" [attr.aria-labelledby]="headingId()">
      <div class="rb-pdf-heading d-flex align-items-center gap-2">
        <i class="fa fa-file-pdf-o" aria-hidden="true"></i>
        <h4 #panelHeading class="h5 mb-0" [id]="headingId()" tabindex="-1">{{ '@record-pdf-heading' | i18next }}</h4>
      </div>
      <div class="rb-pdf-body">
        @let phase = presentation();
        <p class="fw-semibold mb-1 d-flex align-items-center gap-2" role="status" aria-live="polite" aria-atomic="true">
          @if (phase === 'preparing' || phase === 'saving') {
            <span class="spinner-border spinner-border-sm text-primary" aria-hidden="true"></span>
          } @else if (phase === 'ready') {
            <i class="fa fa-check text-success" aria-hidden="true"></i>
          } @else if (phase === 'failed' || phase === 'unavailable' || phase === 'superseded') {
            <i class="fa fa-exclamation-circle text-warning" aria-hidden="true"></i>
          }
          <span>{{ '@record-pdf-state-' + phase | i18next }}</span>
        </p>
        @switch (phase) {
          @case ('empty') {
            <p class="mb-2">
              {{ (form().trimmedParams.oid() ? '@record-pdf-next-save' : '@record-pdf-save') | i18next }}
            </p>
          }
          @case ('legacy') {
            <p class="mb-2">{{ '@record-pdf-next-save' | i18next }}</p>
          }
          @case ('dirty') {
            <p class="mb-2">{{ '@record-pdf-dirty-help' | i18next }}</p>
          }
          @case ('preparing') {
            <p class="mb-2">{{ '@record-pdf-preparing-help' | i18next }}</p>
          }
          @case ('ready') {
            @if (state()?.file; as file) {
              <p class="mb-2">
                {{ '@record-pdf-created' | i18next }}
                <time [attr.datetime]="file.generatedAt">{{ formatDate(file.generatedAt) }}</time>
              </p>
            }
          }
          @case ('failed') {
            <p class="mb-2">{{ '@record-pdf-failed-help' | i18next }}</p>
          }
          @case ('unavailable') {
            <p class="mb-2">{{ '@record-pdf-unavailable-help' | i18next }}</p>
          }
          @case ('superseded') {
            <p class="mb-2">{{ '@record-pdf-superseded-help' | i18next }}</p>
            @if (dirty()) {
              <p class="mb-2">{{ '@record-pdf-reload-discard' | i18next }}</p>
            }
          }
        }

        @if ((phase === 'dirty' || (phase === 'empty' && !form().trimmedParams.oid())) && saveButton(); as save) {
          <button
            type="button"
            class="btn btn-success rb-pdf-action mt-1"
            [disabled]="save.disabled()"
            (click)="savePlan($event)"
          >
            {{ '@record-pdf-save-plan' | i18next }}
          </button>
          @if (save.disabled() && form().formGroupStatus().invalid) {
            <p class="small text-body-secondary mb-0 mt-2">{{ '@record-pdf-required-fields' | i18next }}</p>
          }
        }
        @if (phase === 'ready' && canDownload()) {
          <button
            type="button"
            class="btn btn-primary rb-pdf-action mt-1"
            (click)="downloadCurrent($event)"
            [attr.aria-disabled]="checkingDownload() ? 'true' : null"
            [attr.aria-busy]="checkingDownload() ? 'true' : null"
          >
            <i class="fa fa-download" aria-hidden="true"></i>
            {{
              (checkingDownload() ? '@record-pdf-checking' : (config().downloadLabel ?? '@record-pdf-download'))
                | i18next
            }}
          </button>
        }
        @if (phase === 'unavailable') {
          <button type="button" class="btn btn-outline-primary rb-pdf-action mt-1" (click)="checkAgain($event)">
            {{ '@record-pdf-check-again' | i18next }}
          </button>
        }
        @if (phase === 'superseded') {
          <button type="button" class="btn btn-outline-primary rb-pdf-action mt-1" (click)="reload()">
            {{ '@record-pdf-reload-plan' | i18next }}
          </button>
        }
        @if (phase === 'failed' && config().supportField) {
          <button type="button" class="btn btn-link p-0" (click)="focusSupport()">
            {{ '@record-pdf-contact-support' | i18next }}
          </button>
        }
        @if (previousFile(); as file) {
          <div class="rb-pdf-previous mt-3 text-body-secondary">
            <a [href]="downloadUrl(file)"> {{ '@record-pdf-download-previous' | i18next }} </a>
            <span class="ms-sm-2">
              <time [attr.datetime]="file.generatedAt">{{ formatDate(file.generatedAt) }}</time>
              @if (dirty()) {
                <span> · {{ '@record-pdf-previous-excludes-edits' | i18next }}</span>
              }
            </span>
          </div>
        }
      </div>
    </section>
  `,
})
export class VersionedPdfDownloadComponent {
  readonly form = input.required<FormComponent>();
  readonly config = input.required<VersionedPdfConfig>();
  private readonly recordService = inject(RecordService);
  private readonly translations = inject(TranslationService);
  private readonly panelHeading = viewChild<ElementRef<HTMLElement>>('panelHeading');
  private actionWithFocus?: HTMLElement;
  protected readonly headingId = computed(() => `${this.form().eventScopeId}-${this.config().prefix}-pdf-heading`);
  protected readonly saveButton = computed(() => {
    const name = this.config().saveButton;
    if (!name || !this.form().componentsLoaded()) return undefined;
    const action = this.form().getComponentDefByName(name)?.component;
    return action instanceof SaveButtonComponent ? action : undefined;
  });
  protected readonly dirty = computed(() => this.form().formGroupStatus().dirty);
  private readonly saving = inject(FormStateFacade).isSaving;
  private readonly saveEvent = inject(FormComponentEventBus).selectSignal(FormComponentEventType.FORM_SAVE_SUCCESS);
  private readonly destroyRef = inject(DestroyRef);
  private readonly result = signal<{ request: PdfRequest; status: RecordPdfStatus } | null>(null);
  private readonly restart = signal(0);
  protected readonly checkingDownload = signal(false);
  private downloadCheck?: Subscription;
  private statusRequestSequence = 0;

  private readonly request = computed<PdfRequest | null>(
    () => {
      const form = this.form();
      const baseline = form.recordBaseline();
      const oid = form.trimmedParams.oid();
      const event = this.saveEvent();
      const matchesSave =
        !!oid &&
        event?.oid === oid &&
        event.formScopeId === form.eventScopeId &&
        event.response?.concurrency?.resolution !== 'already-current';
      const createRevision = form.reopenedCreateRevision();
      const justSaved = matchesSave || createRevision !== undefined;
      const revision = matchesSave
        ? event.response?.concurrency?.savedRevision
        : (createRevision ?? baseline?.revision);
      return oid && typeof revision === 'number' && baseline?.oid === oid
        ? { oid, revision, prefix: this.config().prefix, justSaved }
        : null;
    },
    {
      equal: (a, b) =>
        a === b ||
        (!!a &&
          !!b &&
          a.oid === b.oid &&
          a.revision === b.revision &&
          a.prefix === b.prefix &&
          a.justSaved === b.justSaved),
    }
  );

  protected readonly state = computed(() => {
    const result = this.result();
    return result && result.request === this.request() ? result.status : null;
  });
  protected readonly canDownload = computed(
    () => !this.dirty() && !this.saving() && this.state()?.status === 'ready' && !!this.state()?.file
  );
  protected readonly presentation = computed(() => {
    const status = this.state()?.status;
    if (status === 'superseded') return 'superseded';
    if (this.saving()) return 'saving';
    if (!this.form().trimmedParams.oid()) return 'empty';
    if (this.dirty()) return 'dirty';
    if (status === 'ready' || status === 'failed') return status;
    if (status === 'unavailable' || !this.request()) return 'unavailable';
    if (status === 'untracked' && !this.request()?.justSaved) return this.state()?.previous ? 'legacy' : 'empty';
    return 'preparing';
  });

  protected readonly previousFile = computed(() => {
    const phase = this.presentation();
    if (phase === 'ready' || phase === 'superseded') return undefined;
    const status = this.state();
    if (phase === 'dirty' || phase === 'saving') return status?.file ?? status?.previous;
    if (status) return status.previous;
    // Keep the displayed file during the handoff to a newly saved revision.
    const previous = this.result();
    const request = this.request();
    if (previous && request && previous.request.oid === request.oid && previous.request.revision < request.revision) {
      return previous.status.file ?? previous.status.previous;
    }
    return undefined;
  });

  constructor() {
    afterRenderEffect(() => {
      this.presentation();
      const heading = this.panelHeading()?.nativeElement;
      const action = this.actionWithFocus;
      if (action && !action.isConnected) {
        this.actionWithFocus = undefined;
        if (heading && heading.ownerDocument.activeElement === heading.ownerDocument.body) {
          heading.focus({ preventScroll: true });
        }
      }
    });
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
          if (!this.checkingDownload() && this.state()?.status !== 'ready') this.unavailable(request);
          return;
        }
        if (this.checkingDownload()) {
          timer = setTimeout(poll, pollIntervalMs);
          return;
        }
        const sequence = ++this.statusRequestSequence;
        subscription = this.recordService
          .getVersionedPdfStatus(request.oid, request.revision, request.prefix)
          .pipe(timeout(Math.min(remaining, requestTimeoutMs)))
          .subscribe({
            next: status => {
              if (sequence !== this.statusRequestSequence) {
                timer = setTimeout(poll, pollIntervalMs);
                return;
              }
              if (!this.acceptStatus(request, status)) return;
              if (status.status === 'failed' || status.status === 'superseded') return;
              if (status.status === 'untracked' && !request.justSaved && Date.now() - started >= enqueueGraceMs) return;
              timer = setTimeout(poll, status.status === 'ready' ? readyPollIntervalMs : pollIntervalMs);
            },
            error: () => {
              if (this.request() !== request) return;
              if (sequence === this.statusRequestSequence) this.unavailable(request);
              timer = setTimeout(poll, pollIntervalMs);
            },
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

  protected savePlan(event: MouseEvent): void {
    this.rememberActionFocus(event);
    void this.saveButton()?.save();
  }

  protected checkAgain(event: MouseEvent): void {
    this.rememberActionFocus(event);
    this.restart.update(value => value + 1);
  }

  protected downloadCurrent(event: MouseEvent): void {
    const request = this.request();
    if (!request || !this.canDownload() || this.checkingDownload()) return;
    this.rememberActionFocus(event);
    this.checkingDownload.set(true);
    ++this.statusRequestSequence;
    this.downloadCheck = this.recordService
      .getVersionedPdfStatus(request.oid, request.revision, request.prefix)
      .pipe(timeout(requestTimeoutMs))
      .subscribe({
        next: status => {
          this.checkingDownload.set(false);
          if (!this.acceptStatus(request, status)) return;
          if (status.status === 'ready' && status.file && this.canDownload()) {
            window.location.assign(this.downloadUrl(status.file));
          }
        },
        error: () => {
          this.checkingDownload.set(false);
          if (this.request() === request) this.unavailable(request);
        },
      });
  }

  protected focusSupport(): void {
    const field = this.config().supportField;
    const element: HTMLElement | undefined = field
      ? this.form().getComponentDefByName(field)?.componentRef?.location.nativeElement
      : undefined;
    element?.querySelector('a')?.focus();
  }

  protected reload(): void {
    window.location.reload();
  }

  protected formatDate(date: string): string {
    return new Intl.DateTimeFormat(this.translations.getCurrentLanguage() || undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(date));
  }

  protected downloadUrl(file: NonNullable<RecordPdfStatus['file']>): string {
    const oid = encodeURIComponent(this.form().trimmedParams.oid());
    const generatedAt = new Date(file.generatedAt);
    const localDate = [generatedAt.getFullYear(), generatedAt.getMonth() + 1, generatedAt.getDate()]
      .map(part => String(part).padStart(2, '0'))
      .join('-');
    const localTime = [generatedAt.getHours(), generatedAt.getMinutes(), generatedAt.getSeconds()]
      .map(part => String(part).padStart(2, '0'))
      .join('');
    const baseName = (this.config().fileName ?? 'record.pdf').replace(/\.pdf$/i, '');
    const fileName = encodeURIComponent(`${baseName}-${localDate}-${localTime}.pdf`);
    return `${this.recordService.brandingAndPortalUrl}/record/${oid}/datastream?datastreamId=${encodeURIComponent(file.fileId)}&fileName=${fileName}`;
  }

  private rememberActionFocus(event: MouseEvent): void {
    const target = event.currentTarget;
    if (target instanceof HTMLElement && target.ownerDocument.activeElement === target) {
      this.actionWithFocus = target;
    }
  }

  private acceptStatus(request: PdfRequest, status: RecordPdfStatus): boolean {
    if (this.request() !== request || this.state()?.status === 'superseded') return false;
    this.result.set({ request, status });
    return true;
  }

  private unavailable(request: PdfRequest): void {
    const previous = this.state()?.file ?? this.previousFile();
    this.acceptStatus(request, { status: 'unavailable', previous });
  }
}
