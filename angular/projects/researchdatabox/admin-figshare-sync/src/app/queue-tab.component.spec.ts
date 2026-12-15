import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import {
  FigshareAdminApiService, FigshareInspection, FigshareOutcome, FigshareQueuePage, FigshareQueueRow, TranslationService
} from '@researchdatabox/portal-ng-common';
import { BehaviorSubject, EMPTY, of, Subject } from 'rxjs';
import { QueueTabComponent } from './queue-tab.component';

describe('Figshare synchronisation queue', () => {
  const portal = '/context/brand/portal';
  const row: FigshareQueueRow = {
    oid: 'record#2', title: 'Saved title', status: 'repair_required', articleId: '42', publication: 'pending',
    hasSyncRow: true, observedAt: null, blockingReason: 'uncertain_publication', operation: 'publication', errorCategory: 'repair'
  };
  const first = { rows: [row], partial: true, nextCursor: 'cursor-one' };
  const last = { rows: [row], partial: true, nextCursor: null };
  const empty = { rows: [], total: 0, counts: { all: 0, needsRepair: 0, waiting: 0, synced: 0 }, partial: false, nextCursor: null };
  const open = 'tbody .rb-admin-actions-col button';
  const back = 'rb-figshare-admin-panel .card-header button';
  const previous = '.pagination li:first-child button';
  const next = '.pagination li:last-child button';
  let fixture: ComponentFixture<QueueTabComponent>;
  let host: HTMLElement;
  let originalUrl: string;
  let api: jasmine.SpyObj<FigshareAdminApiService>;
  let context: BehaviorSubject<string | null>;
  let request: Subject<FigshareQueuePage>;
  let inspection: Subject<FigshareInspection>;

  beforeEach(() => {
    originalUrl = location.href;
    context = new BehaviorSubject<string | null>(portal);
    api = jasmine.createSpyObj('FigshareAdminApiService', ['queue', 'inspect', 'reconcile', 'preview', 'apply', 'outcome'], { portalContext$: context });
    api.queue.and.callFake(() => request = new Subject());
    api.inspect.and.callFake(() => inspection = new Subject());
    TestBed.configureTestingModule({
      providers: [
        { provide: FigshareAdminApiService, useValue: api },
        { provide: TranslationService, useValue: {
          isInitializing: () => false, translationChanges$: EMPTY,
          t: (key: string, opts?: unknown) => typeof opts === 'string' ? opts : key + (opts ? JSON.stringify(opts) : '')
        } }
      ]
    });
  });
  afterEach(() => history.replaceState(null, '', originalUrl));

  function render() {
    fixture.detectChanges();
    flushMicrotasks();
    fixture.detectChanges();
  }
  function mount(suffix = '') {
    history.replaceState(null, '', location.pathname + suffix);
    fixture = TestBed.createComponent(QueueTabComponent);
    host = fixture.nativeElement;
    render();
  }
  function respond(page: FigshareQueuePage) {
    request.next(page);
    request.complete();
    render();
  }
  function find<T extends HTMLElement = HTMLButtonElement>(selector: string) {
    return host.querySelector<T>(selector)!;
  }
  function click(selector: string) {
    find(selector).focus();
    find(selector).click();
    render();
  }
  function change(selector: string, value: string) {
    const select = find<HTMLSelectElement>(selector);
    select.focus();
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    render();
  }
  function search(value: string, enter = true) {
    const input = find<HTMLInputElement>('#queue-search');
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (enter) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    render();
  }

  it('announces loading and exact zero counts, then omits unavailable totals on refresh', fakeAsync(() => {
    mount();
    expect(api.queue).toHaveBeenCalledOnceWith({}, 25, undefined);
    expect(find('[role=status] [aria-busy=true]')).toBeTruthy();
    expect(find('select').disabled).toBeTrue();
    respond(empty);
    expect(host.querySelectorAll('.rb-admin-stat b').length).toBe(4);
    expect(find('.rb-admin-stat b').textContent).toBe('0');
    expect(find('[role=status]').textContent).toContain('admin-count-total');
    expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-legacy');
    fixture.componentInstance.refresh();
    render();
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-refreshing');
    respond(first);
    expect(find('.rb-admin-stat b')).toBeNull();
    expect(find('.alert-info').textContent).toContain('figshare-admin-queue-partial');
    expect(find('.alert-info').textContent).toContain('figshare-admin-queue-counts-unavailable');
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-showing{"count":1}');
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-refreshed');
    expect(host.querySelectorAll('th[scope=col]').length).toBe(5);
    expect(find('tbody').textContent).toContain('figshare-admin-never-observed');
    expect(find('tbody').textContent).toContain('figshare-admin-condition-uncertain_publication');
    expect(find(open).getAttribute('aria-label')).toContain(row.oid);
    expect(api.reconcile).not.toHaveBeenCalled();
  }));

  it('combines the repair group, operation, publication, category and debounced title without leaking filters into the URL', fakeAsync(() => {
    mount();
    respond(first);
    click('.rb-admin-stat:nth-child(2)');
    expect(find('#queue-status').value).toBe('needs_repair');
    expect(find('.rb-admin-stat:nth-child(2)').getAttribute('aria-pressed')).toBe('true');
    respond(last);
    change('#queue-operation', 'publication');
    respond(last);
    expect(document.activeElement).toBe(find('#queue-operation'));
    change('#queue-publication', 'pending');
    respond(last);
    change('#queue-category', 'repair');
    respond(last);
    search('  Saved title  ', false);
    tick(399);
    expect(api.queue).toHaveBeenCalledTimes(5);
    tick(1);
    render();
    expect(api.queue.calls.mostRecent().args).toEqual([{
      status: 'needs_repair', operation: 'publication', publication: 'pending', errorCategory: 'repair', query: 'Saved title'
    }, 25, undefined]);
    respond({ ...empty, counts: undefined });
    expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-no-match');
    expect(find('.rb-admin-empty .btn-outline-primary')).toBeNull();
    expect(location.search).toBe('');
    change('#queue-status', 'waiting');
    expect(find('.rb-admin-stat:nth-child(3)').getAttribute('aria-pressed')).toBe('true');
    respond(empty);
    click('.rb-admin-filter-bar button');
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, undefined]);
    expect(document.activeElement).toBe(find('#queue-search'));
  }));

  it('uses the opaque cursor stack in both directions and restarts on a size or filter change', fakeAsync(() => {
    mount();
    respond(first);
    expect(find(previous).disabled).toBeTrue();
    click(next);
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, 'cursor-one']);
    respond({ ...first, nextCursor: 'cursor-two' });
    expect(document.activeElement).toBe(find('#queue-title'));
    click(next);
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, 'cursor-two']);
    respond(last);
    expect(find(next).disabled).toBeTrue();
    click(previous);
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, 'cursor-one']);
    respond(first);
    change('.card-footer select', '50');
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 50, undefined]);
    respond(first);
    expect(document.activeElement).toBe(find('#queue-title'));
    click(next);
    respond(last);
    search('42');
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: '42' }, 50, undefined]);
    respond(last);
    expect(find('tbody code:last-child').textContent).toBe('42');
    expect(find(previous).disabled).toBeTrue();
  }));

  it('applies pending search text before paging or refreshing and cancels the debounce', fakeAsync(() => {
    mount();
    respond(first);
    search('old title', false);
    click(next);
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: 'old title' }, 25, undefined]);
    respond(first);
    search('new title', false);
    fixture.componentInstance.refresh();
    tick(500);
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: 'new title' }, 25, undefined]);
    expect(api.queue).toHaveBeenCalledTimes(3);
  }));

  it('opens the real panel by OID and returns to the same filtered page, focus and scroll while refreshing status', fakeAsync(() => {
    mount();
    respond(first);
    click('.rb-admin-stat:nth-child(2)');
    respond(first);
    click(next);
    respond(last);
    spyOnProperty(window, 'scrollY').and.returnValue(640);
    const scroll: jasmine.Spy = spyOn(window, 'scrollTo');
    click('.rb-admin-list-name');
    expect(api.inspect).toHaveBeenCalledOnceWith(row.oid);
    expect(location.search).toBe('?oid=record%232');
    expect(history.state).toBeNull();
    expect(find('table')).toBeNull();
    expect(document.activeElement).toBe(find('rb-figshare-admin-panel h2'));
    click(back);
    expect(inspection.observed).toBeFalse();
    expect(location.search).toBe('');
    expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, 'cursor-one']);
    expect(find('#queue-status').value).toBe('needs_repair');
    expect(scroll).toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
    expect(document.activeElement).toBe(find(open));
    respond({ ...last, rows: [{ ...row, status: 'failed', observedAt: '2026-12-01T00:00:00Z' }] });
    expect(document.activeElement).toBe(find(open));
    expect(find('tbody').textContent).toContain('figshare-admin-status-failed');
    expect(find('time').textContent).toMatch(/\d\d:\d\d .+/);
    expect(find(previous).disabled).toBeFalse();
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-refreshed');
    click(open);
    click(back);
    respond({ ...last, rows: [] });
    expect(document.activeElement).toBe(find('#queue-title'));
    expect(find(previous).disabled).toBeFalse();
  }));

  it('recovers one lost apply, opens refreshed history and returns to the filtered queue with only the OID in the link', fakeAsync(() => {
    const data: FigshareInspection = {
      snapshot: 'snapshot',
      summary: { ...row, ownerId: null, ownerIdRequiredForLink: false, embargoed: null, accessible: true, nextCheckAt: null, leaseActive: false,
        leaseUntil: null, sourceIntent: 'imported', sourceGeneration: 4, nextAction: 'resume' },
      publish: null, pendingMetadata: false, metadata: null, receipts: [], availableActions: ['inspect', 'resume'],
      actionBlocks: { inspect: null, reconcile: 'no_unresolved_create', resume: null,
        'confirm-publication-return': 'no_publication', 'confirm-metadata-settlement': 'metadata_mismatch',
        link: 'relink_required', relink: 'uncertain_publication', 'bind-file': 'receipt_mismatch',
        'resume-upload': 'receipt_mismatch', migrate: 'migration_disabled' },
      history: { limit: 50, corrections: [], workerObservation: null }
    };
    const before = { status: row.status, pendingCreation: false, pendingPublication: true, pendingMetadata: false,
      fileReceipts: 1, syncRequested: 4 };
    const previewId = 'p'.repeat(43);
    const correctionRef = 'c'.repeat(43);
    api.preview.and.returnValue(of({ action: 'resume', actor: 'Operator', target: row, previewId,
      expiresAt: new Date(Date.now() + 600000).toISOString(), before,
      after: { ...before, status: 'queued', syncRequested: 5 },
      checks: ['account_verified'], warnings: ['evidence_retained'],
      work: { kind: 'sync', increment: 1 }, nextStep: 'await_worker' }));
    const applying = new Subject<FigshareOutcome>();
    api.apply.and.returnValue(applying);
    api.outcome.and.returnValue(of({ state: 'applied', correctionRef, effect: 'sync_queued', refresh: true }));
    mount();
    respond(first);
    click('.rb-admin-stat:nth-child(2)');
    respond(first);
    click(open);
    inspection.next(data);
    inspection.complete();
    render();
    click('.card-body > button.btn-primary');
    const note = find<HTMLTextAreaElement>('textarea');
    note.value = 'Support 23';
    note.dispatchEvent(new Event('input'));
    render();
    click('.actions .btn-primary');
    expect(find('.actions .btn-danger')).toBeNull();
    expect(location.search).toBe('?oid=record%232');
    expect(history.state).toBeNull();
    click('.actions .btn-primary');
    expect(find(back).disabled).toBeTrue();
    applying.error(new HttpErrorResponse({ status: 0 }));
    render();
    expect(api.apply).toHaveBeenCalledOnceWith(row.oid, previewId, jasmine.objectContaining({ action: 'resume' }));
    expect(api.outcome).toHaveBeenCalledOnceWith(row.oid, previewId, jasmine.objectContaining({ action: 'resume' }));
    expect(api.inspect).toHaveBeenCalledTimes(2);
    expect(find('.alert-success h3').textContent).toContain('figshare-admin-outcome-resume');
    expect(document.activeElement).toBe(find('.alert-success h3'));
    inspection.next({ ...data, summary: { ...data.summary, status: 'queued' } });
    render();
    expect(find('details:last-child[open]')).toBeTruthy();
    expect(find('rb-figshare-admin-panel').textContent).toContain('figshare-admin-status-queued');
    expect(location.search).toBe('?oid=record%232');
    click(back);
    expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, undefined]);
    respond(empty);
    expect(location.search).toBe('');
    expect(host.textContent).not.toContain('Support 23');
  }));

  it('finds an authorised record without a sync row and offers direct inspection for an empty filtered OID result', fakeAsync(() => {
    mount();
    respond(empty);
    search('legacy-1');
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: 'legacy-1' }, 25, undefined]);
    respond({ ...last, rows: [{ ...row, oid: 'legacy-1', hasSyncRow: false, articleId: null, status: 'no_row', blockingReason: 'no_row' }] });
    expect(find('tbody').textContent).toContain('figshare-admin-status-no_row');
    click(open);
    expect(api.inspect).toHaveBeenCalledWith('legacy-1');
    click(back);
    respond(empty);
    click('.rb-admin-empty .btn-outline-primary');
    expect(api.inspect).toHaveBeenCalledTimes(2);
    inspection.error(new HttpErrorResponse({ status: 404 }));
    render();
    expect(find('[role=alert]').textContent).toContain('figshare-admin-error-not-found');
    click(back);
    expect(document.activeElement).toBe(find('#queue-search'));
    expect(find('#queue-search').value).toBe('legacy-1');
  }));

  it('opens a deep link without reading the queue, strips unrelated state and clears the OID on brand change', fakeAsync(() => {
    mount('?oid=legacy%231&action=resume&reason=secret#preview');
    expect(location.search).toBe('?oid=legacy%231');
    expect(location.hash).toBe('');
    expect(api.queue).not.toHaveBeenCalled();
    expect(api.inspect).toHaveBeenCalledOnceWith('legacy#1');
    context.next(null);
    render();
    expect(inspection.observed).toBeFalse();
    expect(host.textContent).not.toContain('legacy#1');
    context.next('/context/new/portal');
    render();
    expect(api.inspect).toHaveBeenCalledTimes(1);
    expect(api.queue).toHaveBeenCalledOnceWith({}, 25, undefined);
    expect(location.search).toBe('');
  }));

  it('rejects invalid link paths and cancels old queue reads on context change or destruction', fakeAsync(() => {
    mount('?oid=..');
    expect(api.inspect).not.toHaveBeenCalled();
    respond(first);
    search('old');
    const old = request;
    context.next(null);
    render();
    expect(old.observed).toBeFalse();
    context.next('/context/new/portal');
    render();
    old.next(first);
    expect(find('tbody')).toBeNull();
    expect(find('#queue-search').value).toBe('');
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, undefined]);
    fixture.destroy();
    expect(request.observed).toBeFalse();
  }));

  it('uses Font Awesome 6 clocks for the waiting tile and record badge', fakeAsync(() => {
    mount();
    respond({ ...last, rows: [{ ...row, status: 'waiting' }] });
    expect(find('.rb-admin-stat .fa-clock')).toBeTruthy();
    expect(find('tbody .rb-admin-badge-warning .fa-clock')).toBeTruthy();
  }));

  it('distinguishes a disabled queue and invalid filters from missing records and invalid cursors', fakeAsync(() => {
    mount();
    request.error(new HttpErrorResponse({ status: 404 }));
    render();
    expect(find('[role=alert]').textContent).toContain('figshare-admin-queue-unavailable');
    expect(host.textContent).not.toContain('figshare-admin-error-not-found');
    search('invalid');
    request.error(new HttpErrorResponse({ status: 400, error: { errors: [{ code: 'invalid_input' }] } }));
    render();
    expect(find('[role=alert]').textContent).toContain('figshare-admin-queue-invalid-filter');
    expect(host.textContent).not.toContain('figshare-admin-queue-start-over');
  }));

  it('restarts a rejected cursor on the first page with the same filters and page size', fakeAsync(() => {
    mount();
    respond(first);
    change('.card-footer select', '50');
    respond(first);
    change('#queue-status', 'needs_repair');
    respond(first);
    search('title');
    respond(first);
    click(next);
    respond({ ...first, nextCursor: 'cursor-two' });
    click(next);
    request.error(new HttpErrorResponse({ status: 400, error: {
      errors: [{ code: 'invalid_input' }], meta: { correlationId: 'ref-42' }
    } }));
    render();
    expect(find('[role=alert]').textContent).toContain('figshare-admin-queue-invalid-page');
    expect(find('[role=alert]').textContent).toContain('ref-42');
    expect(find('[role=alert] button').textContent).toContain('figshare-admin-queue-start-over');
    click('[role=alert] button');
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: 'title', status: 'needs_repair' }, 50, undefined]);
    respond(first);
    expect(find(previous).disabled).toBeTrue();
    expect(find('#queue-status').value).toBe('needs_repair');
    expect(find('#queue-search').value).toBe('title');
    expect(document.activeElement).toBe(find('#queue-title'));
  }));

  for (const [status, key] of [[401, 'session-expired'], [403, 'forbidden'], [503, 'unavailable'], [0, 'unavailable']] as const) {
    it('clears old results, maps ' + status + ' safely and retries the current page', fakeAsync(() => {
      mount();
      respond(first);
      click(next);
      respond(last);
      fixture.componentInstance.refresh();
      request.error(new HttpErrorResponse({ status, error: { errors: [{ title: 'private detail' }], meta: { correlationId: 'ref-42' } } }));
      render();
      expect(find('table')).toBeNull();
      expect(find('[role=alert]').textContent).toContain('figshare-admin-error-' + key);
      expect(find('[role=alert]').textContent).toContain('ref-42');
      expect(host.textContent).not.toContain('private detail');
      click('[role=alert] button:last-child');
      expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, 'cursor-one']);
      respond(last);
      expect(find('[role=alert]')).toBeNull();
      expect(find('tbody')).toBeTruthy();
    }));
  }
});
