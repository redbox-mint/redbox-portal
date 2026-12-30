import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import {
  FigshareInspection,
  FigshareOutcome,
  FigshareQueuePage,
  FigshareQueueRow,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import { FigshareAdminApiService } from '@researchdatabox/portal-ng-common/figshare-admin';
import { BehaviorSubject, EMPTY, of, Subject } from 'rxjs';
import { QueueTabComponent } from './queue-tab.component';

describe('Figshare synchronisation queue', () => {
  const portal = '/context/brand/portal';
  const row = {
    oid: 'record#2',
    title: 'Saved title',
    status: 'repair_required',
    articleId: '42',
    publication: 'pending',
    hasSyncRow: true,
    observedAt: null,
    blockingReason: 'uncertain_publication',
    operation: 'publication',
    errorCategory: 'repair',
  } satisfies FigshareQueueRow;
  const first = { rows: [row], partial: true, nextCursor: 'cursor-one' };
  const last = { rows: [row], partial: true, nextCursor: null };
  const empty = {
    rows: [],
    total: 0,
    counts: { all: 0, needsRepair: 0, waiting: 0, synced: 0 },
    partial: false,
    nextCursor: null,
  };
  const open = 'tbody .rb-admin-actions-col button';
  const back = 'rb-figshare-admin-panel .card-header button';
  const previous = '.pagination li:first-child button';
  const next = '.pagination li:last-child button';
  let fixture: ComponentFixture<QueueTabComponent>;
  let host: HTMLElement;
  let originalUrl: string;
  let pushStateSpy: jasmine.Spy;
  let backSpy: jasmine.Spy;
  let api: jasmine.SpyObj<FigshareAdminApiService>;
  let context: BehaviorSubject<string | null>;
  let request: Subject<FigshareQueuePage>;
  let inspection: Subject<FigshareInspection>;

  beforeEach(() => {
    originalUrl = location.href;
    // Keep Karma on its own history entry. Exercise the same popstate handler
    // for the panel button and for simulated browser traversal.
    pushStateSpy = spyOn(history, 'pushState').and.callFake((state, title, url) =>
      history.replaceState(state, title, url)
    );
    backSpy = spyOn(history, 'back').and.callFake(() => traverse(''));
    context = new BehaviorSubject<string | null>(portal);
    api = jasmine.createSpyObj(
      'FigshareAdminApiService',
      ['queue', 'inspect', 'reconcile', 'preview', 'apply', 'outcome'],
      { portalContext$: context }
    );
    api.queue.and.callFake(() => (request = new Subject()));
    api.inspect.and.callFake(() => (inspection = new Subject()));
    TestBed.configureTestingModule({
      providers: [
        { provide: FigshareAdminApiService, useValue: api },
        {
          provide: TranslationService,
          useValue: {
            isInitializing: () => false,
            translationChanges$: EMPTY,
            t: (key: string, opts?: unknown) =>
              typeof opts === 'string' ? opts : key + (opts ? JSON.stringify(opts) : ''),
          },
        },
      ],
    });
  });
  afterEach(() => history.replaceState(null, '', originalUrl));

  function traverse(suffix: string) {
    history.replaceState(null, '', location.pathname + suffix);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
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
    const current = request;
    current.next(page);
    current.complete();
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

  it('wraps the filters before clipping a translated publication option', fakeAsync(() => {
    mount();
    respond(first);
    // Reproduce the portal flex container and native select sizing in the isolated component.
    const bar = find<HTMLElement>('.rb-admin-filter-bar');
    bar.style.cssText = 'display:flex; flex-wrap:wrap; width:640px';
    bar.querySelectorAll<HTMLElement>('.rb-admin-field').forEach(field => (field.style.minWidth = '0'));
    const select = find<HTMLSelectElement>('#queue-publication');
    select.options[0].text = 'All publication states for this repository';
    select.style.cssText = 'font:16px monospace; width:max-content';
    const intrinsic = select.offsetWidth;
    select.style.width = '100%';
    expect(select.offsetWidth).toBeGreaterThanOrEqual(intrinsic);
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
  }));

  it('announces loading and exact zero counts, then marks unavailable totals on refresh', fakeAsync(() => {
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
    expect(host.querySelectorAll('.segmented .rb-admin-stat[aria-pressed] i').length).toBe(4);
    expect(find('.rb-admin-stat b, .rb-admin-stat .visually-hidden')).toBeNull();
    expect(find('.segmented + .alert-info')).toBeTruthy();
    expect(find('.alert-info').textContent).toContain('figshare-admin-queue-partial');
    expect(find('[role=status][aria-atomic=true]').textContent).toMatch(/partial-announcement.*queue-showing/s);
    expect(find('.alert-info').textContent).toContain('figshare-admin-queue-counts-unavailable');
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-showing{"count":1}');
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-refreshed');
    expect(host.querySelectorAll('th[scope=col]').length).toBe(5);
    expect(find('tbody').textContent).toContain('figshare-admin-never-observed');
    expect(find('tbody').textContent).toContain('figshare-admin-condition-uncertain_publication');
    expect(find('tbody').textContent).toContain('figshare-admin-queue-category-repair');
    expect(host.querySelectorAll('tbody button').length).toBe(1);
    expect(find(open).getAttribute('aria-label')).toContain('Saved title');
    expect(api.reconcile).not.toHaveBeenCalled();
  }));

  it('labels the pending filter for both outcomes and still queries pending', fakeAsync(() => {
    mount();
    respond(first);
    expect(find('#queue-publication option[value="pending"]').textContent?.trim()).toBe(
      'figshare-admin-queue-publication-pending'
    );
    change('#queue-publication', 'pending');
    expect(api.queue.calls.mostRecent().args).toEqual([{ publication: 'pending' }, 25, undefined]);
    respond(last);
    expect(find('tbody .queue-detail').textContent).toContain('figshare-admin-publication-pending');
  }));

  it('distinguishes a rejection awaiting return confirmation from pending curation while both remain Waiting', fakeAsync(() => {
    mount();
    respond({
      ...last,
      rows: [
        { ...row, status: 'waiting', articleId: '700110', blockingReason: 'rejected', errorCategory: null },
        {
          ...row,
          oid: 'curation',
          status: 'waiting',
          articleId: '700104',
          blockingReason: 'curation',
          errorCategory: null,
        },
        { ...row, oid: 'other', operation: null, publication: 'private', blockingReason: 'rejected' },
      ],
    });
    expect(find('tbody tr').textContent).toContain('figshare-admin-condition-rejected');
    expect(find('tbody .queue-detail').textContent).toMatch(
      /operation-publication\s*·\s*figshare-admin-publication-rejected/
    );
    expect(find('tbody tr:nth-child(2) .queue-detail').textContent).toContain('figshare-admin-publication-pending');
    expect(find('tbody').textContent?.match(/figshare-admin-status-waiting/g)?.length).toBe(2);
    expect(find('tbody .queue-detail span[aria-hidden=true]').textContent).toBe('·');
    expect(find('tbody tr:last-child .queue-detail').textContent?.trim()).toBe('figshare-admin-publication-private');
  }));

  it('keeps Decision needed in the narrow status column only for a waiting rejection', fakeAsync(() => {
    mount();
    respond({
      ...last,
      rows: [
        { ...row, status: 'waiting', blockingReason: 'rejected', errorCategory: null },
        { ...row, oid: 'curation', status: 'waiting', blockingReason: 'curation', errorCategory: null },
        { ...row, oid: 'other', blockingReason: 'rejected' },
      ],
    });
    find('.table-responsive').style.width = '320px';
    expect(find('tbody .queue-detail').offsetWidth).toBe(0);
    const status = find('tbody td:nth-child(2)');
    expect(status.innerText).toMatch(/figshare-admin-decision-needed\s*figshare-admin-condition-rejected/);
    expect(find('tbody').textContent?.match(/figshare-admin-decision-needed/g)?.length).toBe(1);
  }));

  it('returns a rejected article to Pending when a refresh reports an active curation wait', fakeAsync(() => {
    const waiting: FigshareQueueRow = { ...row, status: 'waiting', blockingReason: 'rejected', errorCategory: null };
    mount();
    respond({ ...last, rows: [waiting] });
    expect(find('tbody .queue-detail').textContent).toContain('figshare-admin-publication-rejected');
    fixture.componentInstance.refresh();
    render();
    respond({ ...last, rows: [{ ...waiting, blockingReason: 'curation' }] });
    expect(find('tbody').textContent).toContain('figshare-admin-status-waiting');
    expect(find('tbody').textContent).toContain('figshare-admin-condition-curation');
    expect(find('tbody .queue-detail').textContent).toContain('figshare-admin-publication-pending');
    expect(find('tbody').textContent).not.toContain('rejected');
  }));

  it('omits only the generic failure reason when a Failed row already shows a category', fakeAsync(() => {
    mount();
    respond({
      ...last,
      rows: [
        { ...row, status: 'failed', blockingReason: 'failed', errorCategory: 'permissions' },
        { ...row, oid: 'uncategorised', status: 'failed', blockingReason: 'failed', errorCategory: null },
        { ...row, oid: 'specific', status: 'failed', blockingReason: 'interrupted_upload', errorCategory: 'provider' },
      ],
    });
    expect(find('tbody tr').textContent).toContain('figshare-admin-status-failed');
    expect(find('tbody tr').textContent).toContain('figshare-admin-queue-category-permissions');
    expect(find('tbody tr').textContent).not.toContain('figshare-admin-condition-failed');
    expect(find('tbody tr:nth-child(2)').textContent).toContain('figshare-admin-condition-failed');
    expect(find('tbody tr:last-child').textContent).toContain('figshare-admin-condition-interrupted_upload');
  }));

  for (const placeholder of ['record', 'oid']) {
    it(
      'names each Open button with the ' + placeholder + ' placeholder and explains duplicate bindings',
      fakeAsync(() => {
        TestBed.overrideProvider(TranslationService, {
          useValue: {
            isInitializing: () => false,
            translationChanges$: EMPTY,
            t: (key: string, options: Record<string, string>) =>
              key === 'figshare-admin-queue-open-label' ? 'Open ' + options[placeholder] : key,
          },
        });
        mount();
        respond({
          ...first,
          rows: [
            { ...row, operation: 'binding', blockingReason: 'duplicate_binding' },
            { ...row, oid: 'other', title: 'Another record' },
            { ...row, oid: 'no-title', title: null },
          ],
        });
        expect(Array.from(host.querySelectorAll(open), button => button.getAttribute('aria-label'))).toEqual([
          'Open Saved title',
          'Open Another record',
          'Open no-title',
        ]);
        expect(find('tbody tr').textContent).toMatch(/condition-duplicate_binding.*block-duplicate-binding/s);
      })
    );
  }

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
    expect(api.queue.calls.mostRecent().args).toEqual([
      {
        status: 'needs_repair',
        operation: 'publication',
        publication: 'pending',
        errorCategory: 'repair',
        query: 'Saved title',
      },
      25,
      undefined,
    ]);
    respond({ ...empty, counts: undefined });
    expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-no-match');
    expect(find('.rb-admin-empty .btn-primary')).toBeNull();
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

  it('keeps accepting the rest of an OID during a debounced search', fakeAsync(() => {
    mount();
    respond(first);
    search('11111', false);
    tick(400);
    render();
    const partial = request;
    expect(partial.observed).toBeTrue();
    expect(find<HTMLInputElement>('#queue-search').readOnly).toBeFalse();
    const oid = '11111111-2222-3333-4444-555555555555';
    search(oid);
    expect(partial.observed).toBeFalse();
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: oid }, 25, undefined]);
    respond(empty);
    expect(find('.rb-admin-empty .btn-primary').textContent).toContain(oid);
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
    click(open);
    expect(api.inspect).toHaveBeenCalledOnceWith(row.oid);
    expect(location.search).toBe('?oid=record%232');
    expect(history.state).toBeNull();
    expect(find('table')).toBeNull();
    expect(document.activeElement).toBe(find('rb-figshare-admin-panel h2'));
    click(back);
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(inspection.observed).toBeFalse();
    expect(location.search).toBe('');
    expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, 'cursor-one']);
    expect(find('#queue-status').value).toBe('needs_repair');
    const reveal = spyOn(find(open), 'scrollIntoView');
    const bounds = spyOn(find(open), 'getBoundingClientRect').and.returnValue(
      new DOMRect(30, window.innerHeight, 60, 32)
    );
    tick(16);
    expect(reveal).toHaveBeenCalledOnceWith({ block: 'nearest', behavior: 'instant' });
    bounds.and.returnValue(new DOMRect(30, 30, 60, 32));
    expect(scroll).toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
    expect(document.activeElement).toBe(find(open));
    respond({ ...last, rows: [{ ...row, status: 'failed', observedAt: '2026-12-01T00:00:00Z' }] });
    expect(document.activeElement).toBe(find(open));
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(find('tbody').textContent).toContain('figshare-admin-status-failed');
    expect(find('time').textContent).toMatch(/\d\d:\d\d .+/);
    expect(find(previous).disabled).toBeFalse();
    expect(find('[role=status]').textContent).toContain('figshare-admin-queue-refreshed');
    expect(find('[role=status]').textContent).toContain('figshare-admin-status-failed');
    click(open);
    click(back);
    respond({ ...last, rows: [] });
    expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, undefined]);
    respond({ ...last, rows: [{ ...row, oid: 'other' }] });
    expect(document.activeElement).toBe(find('#queue-title'));
    expect(find(previous).disabled).toBeTrue();
    expect(find(open).value).toBe('other');
  }));

  it('preserves a visible return position and reveals Open if the refresh moves it off screen', fakeAsync(() => {
    mount();
    respond(first);
    click(open);
    click(back);
    const reveal = spyOn(find(open), 'scrollIntoView');
    const bounds = spyOn(find(open), 'getBoundingClientRect').and.returnValue(new DOMRect(30, 30, 60, 32));
    tick(16);
    expect(reveal).not.toHaveBeenCalled();
    bounds.and.returnValue(new DOMRect(30, -10, 60, 32));
    respond(last);
    expect(reveal).toHaveBeenCalledOnceWith({ block: 'nearest', behavior: 'instant' });
  }));

  it('keeps empty split-store ranges navigable even on return from a repair', fakeAsync(() => {
    mount();
    respond({ ...first, rows: [] });
    expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-empty-range');
    expect(find(next).disabled).toBeFalse();
    click(next);
    respond(last);
    click(open);
    click(back);
    respond({ ...first, rows: [], nextCursor: 'scan-boundary' });
    expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-empty-range');
    expect(document.activeElement).toBe(find('#queue-title'));
    expect(find(previous).disabled).toBeFalse();
    click(next);
    expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, 'scan-boundary']);
    respond(last);
    search('legacy-1');
    respond({ ...last, rows: [] });
    expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-empty-range');
    expect(find('.rb-admin-empty .btn-primary')).toBeTruthy();
  }));

  for (const continuation of [null, 'scan-boundary']) {
    it(
      'remembers a populated cursor after 503 and ' +
        (continuation ? 'keeps an empty scan range' : 'backs up from a vanished page'),
      fakeAsync(() => {
        mount();
        respond(first);
        click('.rb-admin-stat:nth-child(2)');
        respond(first);
        click(next);
        respond(last);
        click(open);
        click(back);
        request.error(new HttpErrorResponse({ status: 503 }));
        render();
        expect(find('table')).toBeNull();
        click('[role=alert] button:last-child');
        expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, 'cursor-one']);
        respond({ ...last, rows: [], nextCursor: continuation });
        if (continuation) {
          expect(find(previous).disabled).toBeFalse();
          expect(find('.rb-admin-empty').textContent).toContain('figshare-admin-queue-empty-range');
          click(next);
          expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, continuation]);
        } else {
          expect(api.queue.calls.mostRecent().args).toEqual([{ status: 'needs_repair' }, 25, undefined]);
          respond({ ...last, rows: [{ ...row, oid: 'other' }] });
          expect(find(previous).disabled).toBeTrue();
          expect(find(open).value).toBe('other');
        }
        expect(find('#queue-status').value).toBe('needs_repair');
        expect(find('[role=status]').textContent).not.toContain('figshare-admin-queue-status-changed');
      })
    );
  }

  it('announces only the returning record’s changed status once, including after Retry', fakeAsync(() => {
    mount();
    respond(last);
    click(open);
    click(back);
    request.error(new HttpErrorResponse({ status: 503 }));
    render();
    click('[role=alert] button:last-child');
    const updated: FigshareQueuePage = {
      ...last,
      rows: [
        { ...row, oid: 'other', status: 'failed' },
        { ...row, status: 'queued' },
      ],
    };
    respond(updated);
    const message = find('[role=status]').textContent!;
    expect(message).toContain('figshare-admin-queue-status-changed');
    expect(message.match(/figshare-admin-status-queued/g)?.length).toBe(1);
    expect(message).not.toContain('figshare-admin-status-failed');
    click(open);
    click(back);
    respond(updated);
    expect(find('[role=status]').textContent).not.toContain('figshare-admin-queue-status-changed');
  }));

  it('traverses Back and Forward without another history entry or a stale read', fakeAsync(() => {
    mount();
    respond(first);
    change('#queue-operation', 'publication');
    respond(first);
    click(next);
    respond(last);
    click(open);
    const record = location.search;
    expect(pushStateSpy).toHaveBeenCalledOnceWith(null, '', location.pathname + record);
    traverse('');
    render();
    const interrupted = request;
    expect(document.activeElement).toBe(find(open));
    traverse(record);
    render();
    expect(interrupted.observed).toBeFalse();
    expect(api.inspect).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(find('rb-figshare-admin-panel h2'));
    click(back);
    expect(pushStateSpy).toHaveBeenCalledTimes(1);
    expect(api.queue.calls.mostRecent().args).toEqual([{ operation: 'publication' }, 25, 'cursor-one']);
    respond(last);
    expect(document.activeElement).toBe(find(open));
    expect(find('#queue-operation').value).toBe('publication');
  }));

  it('returns from a direct link without navigating away from the dashboard', fakeAsync(() => {
    mount('?oid=legacy');
    click(back);
    expect(backSpy).not.toHaveBeenCalled();
    expect(location.search).toBe('');
    expect(api.queue).toHaveBeenCalledOnceWith({}, 25, undefined);
    respond(empty);
    expect(document.activeElement).toBe(find('#queue-search'));
  }));

  function resumeInspection(): FigshareInspection {
    return {
      snapshot: 'snapshot',
      summary: {
        ...row,
        ownerId: null,
        ownerIdRequiredForLink: false,
        embargoed: null,
        accessible: true,
        nextCheckAt: null,
        leaseActive: false,
        leaseUntil: null,
        sourceIntent: 'imported',
        sourceGeneration: 4,
        nextAction: 'resume',
      },
      publish: null,
      pendingMetadata: false,
      metadata: null,
      receipts: [],
      availableActions: ['inspect', 'resume'],
      actionBlocks: {
        inspect: null,
        reconcile: 'no_unresolved_create',
        resume: null,
        'confirm-publication-return': 'no_publication',
        'confirm-metadata-settlement': 'metadata_mismatch',
        link: 'relink_required',
        relink: 'uncertain_publication',
        'bind-file': 'receipt_mismatch',
        'resume-upload': 'receipt_mismatch',
      },
      history: { limit: 50, corrections: [], workerObservation: null },
    };
  }

  it('keeps the full OID accessible and expands the abbreviated OID when a row button receives focus', fakeAsync(() => {
    mount();
    const oid = '11111111-2222-3333-4444-555555555555';
    respond({ ...last, rows: [{ ...row, oid, title: null, operation: null }] });
    expect(find('tbody .queue-detail').textContent?.trim()).toBe('figshare-admin-publication-pending');
    expect(find('.queue-oid .short').textContent).toBe('11111111…5555');
    expect(find('.queue-oid .short').getAttribute('aria-hidden')).toBe('true');
    expect(find('.queue-oid .full').textContent).toBe(oid);
    expect(find(open).getAttribute('aria-label')).toContain(oid);
    find(open).focus();
    expect(getComputedStyle(find('.queue-oid .short')).display).toBe('none');
    expect(getComputedStyle(find('.queue-oid .full')).position).toBe('static');
  }));

  it('restores the history position for Keep editing, traverses once on Discard and allows Forward', fakeAsync(() => {
    mount();
    respond(last);
    click(open);
    const record = location.search;
    spyOn(history, 'forward').and.callFake(() => traverse(record));
    inspection.next(resumeInspection());
    render();
    click('.card-body > button.btn-primary');
    const note = find<HTMLTextAreaElement>('textarea');
    note.value = 'Private draft';
    note.dispatchEvent(new Event('input'));
    render();
    traverse('');
    render();
    click('[role=alertdialog] .btn-outline-secondary');
    tick();
    expect(find<HTMLTextAreaElement>('textarea')).toBe(note);
    expect(note.value).toBe('Private draft');
    expect(location.search).toBe(record);
    expect(history.state).toBeNull();
    expect(api.inspect).toHaveBeenCalledTimes(1);
    expect(api.queue).toHaveBeenCalledTimes(1);
    traverse('');
    render();
    click('[role=alertdialog] .rb-admin-danger-confirm');
    tick();
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(location.search).toBe('');
    expect(api.queue).toHaveBeenCalledTimes(2);
    respond(last);
    history.forward();
    render();
    inspection.next(resumeInspection());
    render();
    expect(api.inspect).toHaveBeenCalledTimes(2);
    expect(find('textarea')).toBeNull();
    expect(pushStateSpy).toHaveBeenCalledOnceWith(null, '', location.pathname + record);
    expect(history.state).toBeNull();
  }));

  function submitReviewedResume() {
    const data = resumeInspection();
    const before = {
      status: row.status,
      pendingCreation: false,
      pendingPublication: true,
      pendingMetadata: false,
      fileReceipts: 1,
      syncRequested: 4,
    };
    const previewId = 'p'.repeat(43);
    const correctionRef = 'c'.repeat(43);
    api.preview.and.returnValue(
      of({
        action: 'resume',
        actor: 'Operator',
        target: row,
        previewId,
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        before,
        after: { ...before, status: 'queued', syncRequested: 5 },
        checks: ['account_verified'],
        warnings: ['evidence_retained'],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      })
    );
    const applying = new Subject<FigshareOutcome>();
    api.apply.and.returnValue(applying);
    api.outcome.and.returnValue(of({ state: 'applied', correctionRef, effect: 'sync_queued', refresh: true }));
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
    return { applying, data, previewId, correctionRef };
  }

  it('applies a reviewed correction and refreshes the same filtered cursor page on browser Back', fakeAsync(() => {
    mount();
    respond(first);
    search('Saved title');
    respond(first);
    click(next);
    respond(last);
    const { applying, data, correctionRef } = submitReviewedResume();
    applying.next({ state: 'applied', correctionRef, effect: 'sync_queued', refresh: true });
    inspection.next({ ...data, summary: { ...data.summary, status: 'queued' } });
    render();
    expect(api.outcome).not.toHaveBeenCalled();
    expect(find('.alert-success h3')).toBeTruthy();
    traverse('');
    render();
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: 'Saved title' }, 25, 'cursor-one']);
    respond({ ...last, rows: [{ ...row, status: 'queued' }] });
    expect(find('tbody').textContent).toContain('figshare-admin-status-queued');
    expect(find('#queue-search').value).toBe('Saved title');
    expect(document.activeElement).toBe(find(open));
    expect(find(previous).disabled).toBeFalse();
    traverse('?oid=record%232');
    render();
    expect(api.inspect).toHaveBeenCalledTimes(3);
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('Support 23');
  }));

  it('recovers one lost apply, opens refreshed history and updates filtered counts with only the OID in the link', fakeAsync(() => {
    mount();
    respond(first);
    change('#queue-operation', 'publication');
    respond({ ...empty, rows: [row], total: 1, counts: { ...empty.counts, all: 1, needsRepair: 1 } });
    expect(find('.rb-admin-stat:nth-child(2) b').textContent).toBe('1');
    const { applying, data, previewId } = submitReviewedResume();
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
    expect(api.queue.calls.mostRecent().args).toEqual([{ operation: 'publication' }, 25, undefined]);
    respond({ ...empty, rows: [{ ...row, status: 'queued' }], total: 1, counts: { ...empty.counts, all: 1 } });
    expect(find('.rb-admin-stat:nth-child(2) b').textContent).toBe('0');
    expect(find('tbody').textContent).toContain('figshare-admin-status-queued');
    expect(document.activeElement).toBe(find(open));
    expect(location.search).toBe('');
    expect(host.textContent).not.toContain('Support 23');
  }));

  it('finds an authorised record without a sync row and offers direct inspection for an empty filtered OID result', fakeAsync(() => {
    mount();
    respond(empty);
    search('legacy-1');
    expect(api.queue.calls.mostRecent().args).toEqual([{ query: 'legacy-1' }, 25, undefined]);
    respond({
      ...last,
      rows: [
        { ...row, oid: 'legacy-1', hasSyncRow: false, articleId: null, status: 'no_row', blockingReason: 'no_row' },
      ],
    });
    expect(find('tbody').textContent).toContain('figshare-admin-status-no_row');
    click(open);
    expect(api.inspect).toHaveBeenCalledWith('legacy-1');
    click(back);
    respond(empty);
    expect(find('.rb-admin-filter-bar .btn-outline-secondary').textContent).toContain('queue-clear');
    expect(host.textContent?.match(/figshare-admin-queue-clear/g)?.length).toBe(1);
    expect(find('.rb-admin-empty button:only-of-type').textContent).toContain('queue-inspect');
    click('.rb-admin-empty .btn-primary');
    expect(api.inspect).toHaveBeenCalledTimes(2);
    inspection.error(new HttpErrorResponse({ status: 404 }));
    render();
    expect(find('[role=alert]').textContent).toContain('figshare-admin-error-not-found');
    click(back);
    expect(document.activeElement).toBe(find('#queue-search'));
    expect(find('#queue-search').value).toBe('legacy-1');
    const reveal = spyOn(find('#queue-search'), 'scrollIntoView');
    const scroll = spyOn(window, 'scrollTo');
    respond(empty);
    tick(16);
    expect(reveal).toHaveBeenCalledOnceWith({ block: 'nearest', behavior: 'instant' });
    expect(scroll).not.toHaveBeenCalled();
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
    request.error(
      new HttpErrorResponse({
        status: 400,
        error: {
          errors: [{ code: 'invalid_input' }],
          meta: { correlationId: 'ref-42' },
        },
      })
    );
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

  for (const [status, key] of [
    [401, 'session-expired'],
    [403, 'forbidden'],
    [503, 'unavailable'],
    [0, 'unavailable'],
  ] as const) {
    it(
      'clears old results, maps ' + status + ' safely and retries the current page',
      fakeAsync(() => {
        mount();
        respond(first);
        click(next);
        respond(last);
        fixture.componentInstance.refresh();
        request.error(
          new HttpErrorResponse({
            status,
            error: { errors: [{ title: 'private detail' }], meta: { correlationId: 'ref-42' } },
          })
        );
        render();
        expect(find('table')).toBeNull();
        expect(find('[role=alert]').textContent).toContain('figshare-admin-error-' + key);
        expect(document.activeElement).toBe(find('[role=alert][tabindex="-1"]'));
        expect(find('[role=alert].d-flex.gap-2 small.d-block').textContent).toContain('ref-42');
        expect(host.textContent).not.toContain('private detail');
        click('[role=alert] button:last-child');
        expect(api.queue.calls.mostRecent().args).toEqual([{}, 25, 'cursor-one']);
        respond(last);
        expect(find('[role=alert]')).toBeNull();
        expect(find('tbody')).toBeTruthy();
      })
    );
  }
});
