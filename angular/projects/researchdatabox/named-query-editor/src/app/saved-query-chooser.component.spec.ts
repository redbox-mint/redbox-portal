import { provideZonelessChangeDetection } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import type { NamedQueryPromotionDraft, SavedExplorerQuerySummary } from '@researchdatabox/sails-ng-common';
import { NamedQueryApiService } from './named-query-api.service';
import { SavedQueryChooserComponent } from './saved-query-chooser.component';

const summary = (id = 'a'.repeat(24), revision = 3): SavedExplorerQuerySummary => ({
  id,
  revision,
  name: 'Saved research plans',
  mode: 'graphql',
  recordType: 'rdmp',
  recordTypeLabel: 'Research plans',
  updatedAt: null,
  updatedBy: null,
  publishedAs: [],
});
const prepared: NamedQueryPromotionDraft = {
  definition: {
    source: 'graphql',
    graphql: {
      document: '{ records(recordType:"rdmp") { nodes { oid } } }',
      variables: {},
      resultPath: ['records', 'nodes'],
    },
  },
  variableValues: {},
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => (resolve = yes));
  return { resolve, promise };
}

describe('Saved query chooser', () => {
  let api: jasmine.SpyObj<NamedQueryApiService>;
  beforeEach(async () => {
    api = jasmine.createSpyObj('api', ['savedQueries', 'fromSavedQuery'], { brandingAndPortalUrl: '/brand/portal' });
    api.savedQueries.and.resolveTo({ grids: [summary()], next: null });
    api.fromSavedQuery.and.resolveTo(prepared);
    await TestBed.configureTestingModule({
      imports: [SavedQueryChooserComponent],
      providers: [
        { provide: NamedQueryApiService, useValue: api },
        {
          provide: TranslationService,
          useValue: { translationChanges$: new Subject(), isInitializing: () => false, t: (key: string) => key },
        },
      ],
    }).compileComponents();
  });
  it('enables Continue when the catalogue arrives after a database selection in a zoneless app', async () => {
    const pending = deferred<{ grids: SavedExplorerQuerySummary[]; next: null }>();
    api.savedQueries.and.returnValue(pending.promise);
    const host = document.createElement('nq-saved-query-chooser');
    document.body.appendChild(host);
    const app = await createApplication({
      providers: [
        provideZonelessChangeDetection(),
        { provide: NamedQueryApiService, useValue: api },
        { provide: TranslationService, useValue: TestBed.inject(TranslationService) },
      ],
    });
    const rendered = () =>
      new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    try {
      app.bootstrap(SavedQueryChooserComponent, host);
      app.tick();
      await rendered();
      const radio = host.querySelectorAll<HTMLInputElement>('input[name="nq-start"]')[2];
      radio.click();
      await rendered();
      const continueButton = host.querySelector<HTMLButtonElement>('.modal-footer .btn-primary')!;
      expect(continueButton.disabled).toBeTrue();
      pending.resolve({ grids: [summary()], next: null });
      await rendered();
      expect(continueButton.disabled).toBeFalse();
    } finally {
      app.destroy();
      host.remove();
    }
  });
  it('defaults to saved queries and prepares the exact selected revision without publishing', async () => {
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    const c = f.componentInstance;
    expect(f.nativeElement.querySelector('#nq-start-title').textContent.trim()).toBe('named-query-create-button');
    expect(f.nativeElement.querySelector('legend').textContent.trim()).toBe('nq-ux-how-start');
    expect(f.nativeElement.querySelector('.rb-admin-segmented-field .rb-admin-filter-label')).not.toBeNull();
    expect(c.start).toBe('saved');
    expect(c.selected).toBeNull();
    const emit = spyOn(c.chosen, 'emit');
    const radios = f.nativeElement.querySelectorAll('input[name="nq-saved"]');
    radios[0].click();
    f.detectChanges();
    await c.continue();
    expect(api.fromSavedQuery).toHaveBeenCalledOnceWith('a'.repeat(24), 3);
    expect(emit).toHaveBeenCalledOnceWith({ summary: summary(), prepared });
    expect(f.nativeElement.querySelector('[role="dialog"]').getAttribute('aria-modal')).toBe('true');
    f.destroy();
  });
  it('passes server search/mode/cursor and retains earlier pages', fakeAsync(() => {
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    flushMicrotasks();
    const c = f.componentInstance;
    c.search = '[plans]';
    c.mode = 'visual';
    c.filtersChanged();
    tick(250);
    flushMicrotasks();
    expect(api.savedQueries).toHaveBeenCalledWith({ q: '[plans]', mode: 'visual' });
    c.next = 'b'.repeat(24);
    api.savedQueries.and.resolveTo({ grids: [summary('c'.repeat(24))], next: null });
    void c.load(true);
    flushMicrotasks();
    expect(api.savedQueries).toHaveBeenCalledWith({ q: '[plans]', mode: 'visual', after: 'b'.repeat(24) });
    expect(c.rows.length).toBe(2);
    expect(c.next).toBeNull();
    f.destroy();
  }));
  it('rejects a stale filter response and clears a selection before applying new filters', fakeAsync(() => {
    const pending = deferred<{ grids: SavedExplorerQuerySummary[]; next: null }>();
    api.savedQueries.and.returnValue(pending.promise);
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    const c = f.componentInstance;
    c.selected = summary();
    c.search = 'current';
    c.filtersChanged();
    expect(c.selected).toBeNull();
    pending.resolve({ grids: [summary()], next: null });
    flushMicrotasks();
    expect(c.rows).toEqual([]);
    api.savedQueries.and.resolveTo({ grids: [], next: null });
    tick(250);
    flushMicrotasks();
    expect(c.rows).toEqual([]);
    f.destroy();
  }));
  for (const status of [409, 404])
    it(`explains ${status}, refreshes and requires a fresh selection`, async () => {
      const f = TestBed.createComponent(SavedQueryChooserComponent);
      f.detectChanges();
      await f.whenStable();
      const c = f.componentInstance;
      c.selected = summary();
      api.fromSavedQuery.and.rejectWith({ status });
      await c.continue();
      f.detectChanges();
      expect(c.error).toBe(status === 409 ? 'nq-ux-source-conflict' : 'nq-ux-source-gone');
      expect(c.selected).toBeNull();
      expect(api.savedQueries).toHaveBeenCalledTimes(2);
      f.destroy();
    });
  it('offers an explorer link for an empty catalogue and retry for a failed request', async () => {
    api.savedQueries.and.resolveTo({ grids: [], next: null });
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    expect(f.nativeElement.querySelector('.rb-admin-empty a').getAttribute('href')).toBe(
      '/brand/portal/admin/data-grids'
    );
    api.savedQueries.and.rejectWith({ status: 503 });
    await f.componentInstance.load();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('nq-ux-chooser-load-error');
    f.destroy();
  });
  it('shows publication links and emits the database choice', async () => {
    api.savedQueries.and.resolveTo({
      grids: [
        {
          ...summary(),
          publishedAs: [{ name: 'published_plans', publishedRevision: 3, changedSincePublished: false }],
        },
      ],
      next: null,
    });
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    expect(f.nativeElement.querySelector('tbody a').getAttribute('href')).toBe(
      '/brand/portal/admin/named-query#query=published_plans'
    );
    const c = f.componentInstance;
    const published = spyOn(c.publishedSelected, 'emit');
    f.nativeElement.querySelector('tbody a').click();
    expect(published).toHaveBeenCalledWith('published_plans');
    const emit = spyOn(c.database, 'emit');
    c.start = 'database';
    await c.continue();
    expect(emit).toHaveBeenCalledOnceWith();
    expect(api.fromSavedQuery).not.toHaveBeenCalled();
    f.destroy();
  });
  it('traps focus, excludes the portal and restores the opening control on Escape', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    expect(trigger.inert).toBeTrue();
    expect(document.activeElement).toBe(f.nativeElement.querySelector('.modal-header button'));
    const close = spyOn(f.componentInstance.closed, 'emit');
    f.nativeElement
      .querySelector('[role="dialog"]')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(close).toHaveBeenCalled();
    f.destroy();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(trigger.inert).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
  it('retains the draft on permission errors and prevents duplicate preparation/dismissal', async () => {
    const pending = deferred<NamedQueryPromotionDraft>();
    api.fromSavedQuery.and.returnValue(pending.promise);
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    const c = f.componentInstance;
    c.selected = summary();
    const close = spyOn(c.closed, 'emit');
    const saving = c.continue();
    await c.continue();
    c.close();
    expect(close).not.toHaveBeenCalled();
    expect(api.fromSavedQuery).toHaveBeenCalledTimes(1);
    pending.resolve(prepared);
    await saving;
    api.fromSavedQuery.and.rejectWith({ status: 403 });
    await c.continue();
    expect(c.error).toBe('nq-ux-source-denied');
    expect(c.selected).toEqual(summary());
    f.destroy();
  });
  it('clears stale choices immediately when a keyboard user filters before tabbing', fakeAsync(() => {
    const fixture = TestBed.createComponent(SavedQueryChooserComponent);
    fixture.detectChanges();
    flushMicrotasks();
    fixture.detectChanges();
    const search = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;
    search.focus();
    const component = fixture.componentInstance;
    expect(component.rows.length).toBeGreaterThan(0);
    component.search = 'different';
    component.filtersChanged();
    fixture.detectChanges();
    expect(component.rows).toEqual([]);
    expect(fixture.nativeElement.querySelector('input[name="nq-saved"]')).toBeNull();
    expect(document.activeElement).toBe(search);
    tick(250);
    flushMicrotasks();
    fixture.destroy();
  }));

  it('filters From a saved query by Visual, GraphQL and All using the rendered controls', fakeAsync(() => {
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    flushMicrotasks();
    f.detectChanges();
    const buttons = f.nativeElement.querySelectorAll(
      '[aria-labelledby="nq-mode-label"] button'
    ) as NodeListOf<HTMLButtonElement>;
    for (const [index, mode] of [
      [1, 'visual'],
      [2, 'graphql'],
      [0, ''],
    ] as const) {
      buttons[index].click();
      f.detectChanges();
      expect(buttons[index].getAttribute('aria-pressed')).toBe('true');
      expect(f.nativeElement.querySelector('input[name="nq-saved"]')).toBeNull();
      tick(250);
      flushMicrotasks();
      f.detectChanges();
      expect(api.savedQueries.calls.mostRecent().args).toEqual([mode ? { mode } : {}]);
      expect(f.nativeElement.querySelector('tbody').textContent).toContain('Saved research plans');
    }
    expect(f.nativeElement.querySelector('tbody').textContent).toContain('nq-ux-not-published');
    expect(f.nativeElement.querySelector('tbody').textContent).toContain('nq-ux-not-recorded');
    f.destroy();
  }));

  it('keeps only the latest debounced search and cancels a pending search when closed', fakeAsync(() => {
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    flushMicrotasks();
    const c = f.componentInstance;
    c.search = 'old';
    c.filtersChanged();
    tick(100);
    c.search = '  latest  ';
    c.filtersChanged();
    tick(250);
    flushMicrotasks();
    expect(api.savedQueries).toHaveBeenCalledTimes(2);
    expect(api.savedQueries.calls.mostRecent().args).toEqual([{ q: 'latest' }]);
    c.search = 'never requested';
    c.filtersChanged();
    f.destroy();
    tick(250);
    flushMicrotasks();
    expect(api.savedQueries).toHaveBeenCalledTimes(2);
  }));

  it('preselects the current source on replacement and clears a source absent from the refreshed page', async () => {
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.componentRef.setInput('replacing', true);
    f.componentRef.setInput('selectedId', summary().id);
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    expect(f.nativeElement.querySelector('#nq-start-title').textContent).toContain('nq-ux-change-source');
    expect(f.nativeElement.querySelector('input[name="nq-start"]')).toBeNull();
    expect(f.componentInstance.selected).toEqual(summary());
    expect(f.nativeElement.querySelector('input[name="nq-saved"]').checked).toBeTrue();
    api.savedQueries.and.resolveTo({ grids: [], next: null });
    await f.componentInstance.load();
    f.detectChanges();
    expect(f.componentInstance.selected).toBeNull();
    expect(f.nativeElement.querySelector('footer .btn-primary').disabled).toBeTrue();
    f.destroy();
  });

  it('shows a recoverable preparation error without dropping the selected saved revision', async () => {
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    const c = f.componentInstance;
    const chosen = spyOn(c.chosen, 'emit');
    await c.continue();
    expect(api.fromSavedQuery).not.toHaveBeenCalled();
    c.selected = summary();
    api.fromSavedQuery.and.rejectWith({ status: 503 });
    await c.continue();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('nq-ux-prepare-error');
    expect(c.selected).toEqual(summary());
    expect(c.busy).toBeFalse();
    expect(chosen).not.toHaveBeenCalled();
    api.fromSavedQuery.and.resolveTo(prepared);
    await c.continue();
    expect(chosen).toHaveBeenCalledOnceWith({ summary: summary(), prepared });
    f.destroy();
  });

  it('ignores preparation that finishes after the chooser is destroyed', async () => {
    const pending = deferred<NamedQueryPromotionDraft>();
    api.fromSavedQuery.and.returnValue(pending.promise);
    const f = TestBed.createComponent(SavedQueryChooserComponent);
    f.detectChanges();
    await f.whenStable();
    f.componentInstance.selected = summary();
    const chosen = spyOn(f.componentInstance.chosen, 'emit');
    const preparing = f.componentInstance.continue();
    f.destroy();
    pending.resolve(prepared);
    await preparing;
    expect(chosen).not.toHaveBeenCalled();
    expect(f.componentInstance.busy).toBeFalse();
  });
});
