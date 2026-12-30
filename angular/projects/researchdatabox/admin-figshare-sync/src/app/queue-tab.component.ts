import { FigshareAdminPanelComponent } from '@researchdatabox/portal-ng-common/figshare-admin';
import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  inject,
  Injector,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import {
  AdminAutoFilterDirective,
  AdminCountPipe,
  AdminDatePipe,
  FigshareAdminStatusBadgeComponent,
  FigshareQueueFilters,
  FigshareQueuePage,
  FigshareQueueRow,
  I18NextPipe,
} from '@researchdatabox/portal-ng-common';
import { FigshareAdminApiService, figshareAdminError } from '@researchdatabox/portal-ng-common/figshare-admin';
import { Subscription } from 'rxjs';

function validOid(value: string | null): value is string {
  // Match the record route and exclude URL dot segments.
  // oxlint-disable-next-line no-control-regex
  return !!value && value.length <= 256 && value !== '.' && value !== '..' && !/[\x00-\x1f\x7f-\x9f\s/\\]/.test(value);
}

function queueFailure(error: unknown, paged: boolean) {
  const { key, correlationId } = figshareAdminError(error);
  const status = error instanceof HttpErrorResponse ? error.status : 0;
  if (status === 404) return { key: 'figshare-admin-queue-unavailable', correlationId, restart: false };
  if (status === 400)
    return {
      key: paged ? 'figshare-admin-queue-invalid-page' : 'figshare-admin-queue-invalid-filter',
      correlationId,
      restart: paged,
    };
  return { key, correlationId, restart: false };
}

function linkedOid() {
  const oid = new URLSearchParams(location.search).get('oid');
  return validOid(oid) ? oid : null;
}

@Component({
  selector: 'rb-figshare-queue',
  standalone: true,
  imports: [
    FormsModule,
    AdminAutoFilterDirective,
    AdminCountPipe,
    AdminDatePipe,
    I18NextPipe,
    FigshareAdminPanelComponent,
    FigshareAdminStatusBadgeComponent,
  ],
  templateUrl: './queue-tab.component.html',
  styleUrl: './queue-tab.component.scss',
})
export class QueueTabComponent implements OnInit, OnDestroy {
  private readonly api = inject(FigshareAdminApiService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly context = this.api.portalContext$.pipe(takeUntilDestroyed());
  private readonly injector = inject(Injector);
  private readonly autoFilter = viewChild(AdminAutoFilterDirective);
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly table = viewChild<ElementRef<HTMLElement>>('table');
  private readonly openButtons = viewChildren<ElementRef<HTMLButtonElement>>('openRow');
  private readonly failureAlert = viewChild<ElementRef<HTMLElement>>('failureAlert');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private read?: Subscription;
  private portal: string | null = null;
  private readonly scrollRestoration = history.scrollRestoration;
  private returning = false;
  private restoring = false;
  private readonly panel = viewChild(FigshareAdminPanelComponent);
  private origin?: { oid: string | null; top: number; left: number };
  private applied: FigshareQueueFilters = {};
  private refreshFrom?: { hadRows: boolean; row?: Pick<FigshareQueueRow, 'oid' | 'status'> };

  readonly selectedOid = signal(linkedOid());
  readonly busy = signal(true);
  protected readonly page = signal<FigshareQueuePage | null>(null);
  protected readonly error = signal<ReturnType<typeof queueFailure> | null>(null);
  protected readonly groups = [
    { key: 'all', status: '', icon: 'list' },
    { key: 'needsRepair', status: 'needs_repair', icon: 'exclamation-triangle' },
    { key: 'waiting', status: 'waiting', icon: 'clock' },
    { key: 'synced', status: 'synced', icon: 'check-circle' },
  ] as const;
  protected readonly statuses = [
    'needs_repair',
    'failed',
    'configuration_error',
    'waiting',
    'retrying',
    'queued',
    'running',
    'synced',
    'cancelled',
  ];
  protected readonly operations = ['publication', 'metadata', 'files', 'binding'];
  protected readonly publications = ['private', 'pending', 'published', 'unknown'];
  protected readonly categories = ['repair', 'configuration', 'provider', 'permissions'];
  protected draft = this.emptyFilters();
  protected cursors: string[] = [];
  protected limit = 25;
  protected refreshed = false;
  protected changedStatus?: FigshareQueueRow['status'];

  ngOnInit() {
    // Both views restore their own focus and scroll after Angular renders.
    history.scrollRestoration = 'manual';
    this.context.subscribe(portal => {
      this.read?.unsubscribe();
      this.autoFilter()?.cancel();
      this.page.set(null);
      this.error.set(null);
      this.busy.set(true);
      this.draft = this.emptyFilters();
      this.applied = {};
      this.cursors = [];
      this.limit = 25;
      this.returning = false;
      this.restoring = false;
      this.origin = undefined;
      this.refreshFrom = undefined;
      this.select(this.portal ? null : this.selectedOid());
      this.portal = portal;
      // Context can change while the queue is already busy; refresh plain filter bindings too.
      this.changeDetector.markForCheck();
      if (portal && !this.selectedOid()) this.load();
    });
  }

  ngOnDestroy() {
    history.scrollRestoration = this.scrollRestoration;
    this.read?.unsubscribe();
  }

  private emptyFilters() {
    return { query: '', status: '', operation: '', publication: '', errorCategory: '' };
  }

  protected get filtered() {
    return Object.values(this.draft).some(value => value.trim());
  }

  private get pendingQuery() {
    return this.draft.query.trim() !== (this.applied.query ?? '');
  }

  protected get lookupOid() {
    const query = this.applied.query ?? '';
    return !this.pendingQuery && validOid(query) ? query : null;
  }

  protected applyFilters(reason: 'filter' | 'page' = 'filter') {
    this.cursors = [];
    const filters = { ...this.draft, query: this.draft.query.trim() };
    this.applied = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
    this.load(reason);
  }

  protected filterStatus(status: string) {
    if (this.busy()) return;
    this.draft.status = status;
    this.applyFilters();
  }

  protected clear() {
    this.draft = this.emptyFilters();
    this.search()?.nativeElement.focus();
    this.applyFilters();
  }

  protected changeLimit(limit: string) {
    this.limit = Number(limit);
    this.applyFilters('page');
  }

  protected move(next: boolean) {
    const cursor = this.page()?.nextCursor;
    if (this.busy() || (next ? !cursor : !this.cursors.length)) return;
    if (this.pendingQuery) return this.applyFilters();
    if (next && cursor) this.cursors.push(cursor);
    else this.cursors.pop();
    this.load('page');
  }

  refresh() {
    if (this.busy() || this.selectedOid()) return;
    if (this.pendingQuery) this.applyFilters();
    else this.load('refresh');
  }

  private load(reason: 'filter' | 'page' | 'refresh' = 'filter', originOid?: string | null) {
    if (!this.portal || this.selectedOid()) return;
    this.autoFilter()?.cancel();
    this.read?.unsubscribe();
    this.error.set(null);
    this.busy.set(true);
    this.refreshed = false;
    this.changedStatus = undefined;
    const previous = this.page();
    if (reason !== 'refresh') {
      this.refreshFrom = undefined;
      this.page.set(null);
    } else if (previous) {
      // A failed refresh discards the rows. Keep only what a retry needs to
      // recognise a vanished page or announce the returning record's status.
      const row = previous.rows.find(item => item.oid === originOid);
      this.refreshFrom = { hadRows: previous.rows.length > 0, row: row && { oid: row.oid, status: row.status } };
    }
    const focused = document.activeElement;
    this.read = this.api.queue(this.applied, this.limit, this.cursors.at(-1)).subscribe({
      next: page => {
        const refresh = this.refreshFrom;
        this.refreshFrom = undefined;
        // A correction can remove the last match on the final page. Step back
        // once, but never skip an empty scan range that still has a continuation.
        if (refresh?.hadRows && this.cursors.length && !page.rows.length && !page.nextCursor) {
          this.cursors.pop();
          this.load('page');
          return;
        }
        const origin = refresh?.row;
        if (origin) {
          const status = page.rows.find(row => row.oid === origin.oid)?.status;
          if (status !== origin.status) this.changedStatus = status;
        }
        const active = document.activeElement;
        const rowRemoved = this.openButtons().some(
          button => button.nativeElement === active && !page.rows.some(row => row.oid === button.nativeElement.value)
        );
        this.page.set(page);
        this.busy.set(false);
        this.refreshed = reason === 'refresh';
        afterNextRender(
          () => {
            if (
              origin &&
              active === document.activeElement &&
              active instanceof HTMLButtonElement &&
              active.value === origin.oid
            ) {
              this.revealButton(active);
            }
            if (document.activeElement !== document.body) return;
            if (reason === 'page' || rowRemoved || (focused instanceof HTMLButtonElement && !focused.isConnected)) {
              this.heading()?.nativeElement.focus();
            } else if (focused instanceof HTMLSelectElement) {
              // NgModel re-enables the select in a microtask after rendering.
              queueMicrotask(() => {
                if (document.activeElement === document.body) focused.focus();
              });
            }
          },
          { injector: this.injector }
        );
      },
      error: error => {
        this.busy.set(false);
        this.page.set(null);
        this.error.set(queueFailure(error, this.cursors.length > 0));
        afterNextRender(() => this.failureAlert()?.nativeElement.focus(), { injector: this.injector });
      },
    });
  }

  // Only the OID belongs in a shareable URL. Keep the list and its position in this component.
  private select(oid: string | null, push = false) {
    this.selectedOid.set(oid);
    const url = location.pathname + (oid ? '?oid=' + encodeURIComponent(oid) : '');
    if (push) history.pushState(null, '', url);
    else if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
  }

  @HostListener('window:popstate')
  protected navigate() {
    const oid = linkedOid();
    if (this.restoring && oid === this.selectedOid()) {
      this.restoring = false;
      this.panel()?.requestExit('back');
      return;
    }
    // A queue-opened record is one entry ahead. Restore it before asking so
    // Keep editing needs no navigation and Discard follows the panel's Back path.
    if (!oid && this.origin && !this.returning && this.panel()?.guardsHistoryBack()) {
      this.restoring = true;
      history.forward();
      return;
    }
    this.returning = false;
    if (oid === this.selectedOid()) return this.select(oid);
    if (!oid) return this.showQueue();
    this.open(oid, !this.page()?.rows.some(row => row.oid === oid), false);
  }

  protected open(oid: string, lookup = false, push = true) {
    if (!validOid(oid)) return;
    this.read?.unsubscribe();
    this.origin = { oid: lookup ? null : oid, top: window.scrollY, left: this.table()?.nativeElement.scrollLeft ?? 0 };
    this.draft.query = this.applied.query ?? '';
    this.select(oid, push);
  }

  protected back() {
    // Direct links have no in-app entry to traverse.
    if (!this.origin) return this.showQueue();
    if (this.returning) return;
    this.returning = true;
    history.back();
  }

  private revealButton(button: HTMLButtonElement) {
    const rect = button.getBoundingClientRect();
    // Leave room for the two-pixel outline and its offset.
    if (rect.top < 5 || rect.bottom > window.innerHeight - 5 || rect.left < 5 || rect.right > window.innerWidth - 5) {
      button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }

  private showQueue() {
    const origin = this.origin;
    this.origin = undefined;
    this.select(null);
    this.load('refresh', origin?.oid);
    afterNextRender(
      () => {
        const button = this.openButtons().find(ref => ref.nativeElement.value === origin?.oid);
        const target = button?.nativeElement ?? this.search()?.nativeElement;
        target?.focus({ preventScroll: !!origin });
        if (origin) {
          const table = this.table()?.nativeElement;
          if (table) table.scrollLeft = origin.left;
          // A smooth keyboard scroll to Back can still be finishing during
          // popstate. Restore on the next frame, unless focus has moved on.
          requestAnimationFrame(() => {
            if (!target?.isConnected || document.activeElement !== target) return;
            if (button) {
              window.scrollTo({ top: origin.top, behavior: 'instant' });
              this.revealButton(button.nativeElement);
            } else target.scrollIntoView({ block: 'nearest', behavior: 'instant' });
          });
        }
      },
      { injector: this.injector }
    );
  }
}
