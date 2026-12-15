import { APP_BASE_HREF } from '@angular/common';
import { HTTP_INTERCEPTORS, HttpErrorResponse, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { ConfigService } from '../config.service';
import { CsrfInterceptor } from '../csrf.interceptor';
import { getStubTranslationService } from '../helper.spec';
import { TranslationService } from '../translation.service';
import { UtilityService } from '../utility.service';
import { FigshareAdminApiService } from './figshare-admin-api.service';
import { FigshareAdminPanelComponent } from './figshare-admin-panel.component';
import { DraftReconciliation, FigshareInspection } from './figshare-admin.models';

const portal = '/context/brand/portal';
const url = portal + '/api/figshare-admin/records/oid%231';
const instant = '2026-12-01T00:00:00.000Z';

function inspection(oid = 'oid#1'): FigshareInspection {
  return {
    snapshot: 'private-snapshot',
    summary: {
      oid, title: 'Saved record ' + oid, hasSyncRow: true, status: 'repair_required', articleId: null,
      ownerId: null, publication: 'unknown', embargoed: null, accessible: null, observedAt: null,
      nextCheckAt: null, leaseActive: false, leaseUntil: null, sourceIntent: 'imported', sourceGeneration: 3,
      blockingReason: 'unresolved_create', nextAction: 'reconcile'
    },
    availableActions: ['inspect', 'reconcile', 'resume'],
    actionBlocks: {
      inspect: null, reconcile: null, resume: null, 'confirm-publication-return': 'no_publication',
      'confirm-metadata-settlement': 'metadata_mismatch', link: 'unresolved_create', relink: 'unresolved_create',
      'bind-file': 'receipt_mismatch', 'resume-upload': 'receipt_mismatch', migrate: 'migration_disabled'
    },
    receipts: [], publish: null, pendingMetadata: false,
    history: { limit: 50, corrections: [], workerObservation: null }
  };
}

function translations() {
  return getStubTranslationService({
    'figshare-admin-retention': '{{count}} corrections, limit {{limit}}',
    'figshare-admin-ambiguous': '{{count}} candidates',
    'figshare-admin-error-correlation': 'Reference {{correlationId}}'
  });
}

describe('Figshare administration HTTP boundary', () => {
  let http: HttpTestingController;
  let config: ConfigService;
  let fixture: ComponentFixture<FigshareAdminPanelComponent>;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting(), ConfigService,
        { provide: HTTP_INTERCEPTORS, useClass: CsrfInterceptor, multi: true },
        { provide: APP_BASE_HREF, useValue: '/context' },
        { provide: UtilityService, useValue: { waitForDependencies: () => Promise.resolve() } },
        { provide: TranslationService, useValue: translations() }
      ]
    });
    http = TestBed.inject(HttpTestingController);
    config = TestBed.inject(ConfigService);
    http.expectOne(config.csrfTokenUrl).flush({ _csrf: 'synthetic' });
    http.expectOne(config.configUrl).flush({ baseUrl: '', branding: 'brand', portal: 'portal' });
    fixture = TestBed.createComponent(FigshareAdminPanelComponent);
    fixture.componentRef.setInput('oid', 'oid#1');
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  function click(selector: string) {
    const button = fixture.nativeElement.querySelector(selector) as HTMLButtonElement;
    button.focus();
    button.click();
    flushMicrotasks();
    fixture.detectChanges();
    return button;
  }

  it('requests scoped queue pages, omits absent parameters and hides provisional titles', fakeAsync(() => {
    const api = TestBed.inject(FigshareAdminApiService);
    const records = portal + '/api/figshare-admin/records';
    api.queue({}, 25).subscribe(page => {
      expect(page.rows[0].title).toBeNull();
      expect(page.total).toBeUndefined();
    });
    flushMicrotasks();
    const first = http.expectOne(records + '?limit=25');
    expect(first.request.method).toBe('GET');
    first.flush({ data: { rows: [{ oid: 'one', title: 'ReDBox draft secret' }], nextCursor: 'next', partial: true } });
    const read = api.queue({ query: 'A & B', status: 'needs_repair' }, 50, 'next').subscribe();
    flushMicrotasks();
    const second = http.expectOne(req => req.url === records);
    expect(second.request.params.get('query')).toBe('A & B');
    expect(second.request.params.get('status')).toBe('needs_repair');
    expect(second.request.params.get('cursor')).toBe('next');
    expect(second.request.params.get('limit')).toBe('50');
    read.unsubscribe();
    expect(second.cancelled).toBeTrue();
  }));

  it('defers reads, inspects a legacy record and keeps refresh local under the portal base path', fakeAsync(() => {
    http.expectNone(url);
    const data = inspection();
    Object.assign(data.summary, { title: 'ReDBox draft secret', hasSyncRow: false, status: 'no_row', blockingReason: 'no_row', nextAction: 'link' });
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.availableActions = ['inspect', 'link'];
    const disclosure = click('button');
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    const req = http.expectOne(url);
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('X-CSRF-Token')).toBe('synthetic');
    req.flush({ data });
    fixture.detectChanges();
    expect(document.activeElement).toBe(disclosure);
    expect(fixture.nativeElement.textContent).toContain('figshare-admin-status-no_row');
    expect(fixture.nativeElement.textContent).not.toContain('secret');
    expect(fixture.nativeElement.textContent).toContain('figshare-admin-never-observed');
    expect(fixture.nativeElement.querySelector('.btn-primary')).toBeNull();
    const refresh = click('.card-body button');
    const read = http.expectOne(url);
    expect(read.request.method).toBe('GET');
    read.flush({ data });
    fixture.detectChanges();
    expect(document.activeElement).toBe(refresh);
    expect(fixture.nativeElement.textContent).not.toContain(data.snapshot);
  }));

  it('sends only the snapshot on explicit reconciliation, ignores provider titles and clears evidence on refresh', fakeAsync(() => {
    click('button');
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    const trigger = click('.btn-primary');
    click('.btn-primary');
    const post = http.expectOne(url + '/reconcile');
    expect(post.request.method).toBe('POST');
    expect(post.request.headers.get('X-CSRF-Token')).toBe('synthetic');
    expect(post.request.body).toEqual({ snapshot: 'private-snapshot' });
    post.flush({ data: { outcome: 'unique', articleId: '12345', title: 'ReDBox draft secret' } });
    fixture.detectChanges();
    expect(document.activeElement).toBe(trigger);
    expect(fixture.nativeElement.textContent).toContain('12345');
    expect(fixture.nativeElement.textContent).not.toContain('secret');
    click('.card-body button');
    expect(fixture.nativeElement.textContent).not.toContain('12345');
    http.expectOne(url).flush({ data: inspection('wrong-record') });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('wrong-record');
    expect(fixture.nativeElement.querySelector('[role=alert]')).toBeTruthy();
  }));

  it('aborts real HTTP reads on collapse, OID change, brand reload and destroy', fakeAsync(() => {
    click('button');
    const collapsed = http.expectOne(url);
    click('button');
    expect(collapsed.cancelled).toBeTrue();
    click('button');
    const old = http.expectOne(url);
    fixture.componentRef.setInput('oid', 'second');
    fixture.detectChanges();
    expect(old.cancelled).toBeTrue();
    click('button');
    http.expectOne(url.replace('oid%231', 'second')).flush({ data: inspection('second') });
    fixture.detectChanges();
    click('.btn-primary');
    const draft = http.expectOne(url.replace('oid%231', 'second') + '/reconcile');
    void config.refreshConfig();
    fixture.detectChanges();
    expect(draft.cancelled).toBeTrue();
    expect(fixture.nativeElement.textContent).not.toContain('Saved record');
    http.expectOne(config.csrfTokenUrl).flush({ _csrf: 'new-token' });
    http.expectOne(config.configUrl).flush({ baseUrl: '', branding: 'other', portal: 'portal' });
    click('button');
    const current = http.expectOne('/context/other/portal/api/figshare-admin/records/second');
    expect(current.request.headers.get('X-CSRF-Token')).toBe('new-token');
    fixture.destroy();
    expect(current.cancelled).toBeTrue();
  }));
});

describe('Figshare administration record panel', () => {
  let api: jasmine.SpyObj<FigshareAdminApiService>;
  let fixture: ComponentFixture<FigshareAdminPanelComponent>;
  let root: HTMLElement;
  let data: FigshareInspection;
  let draft: Subject<DraftReconciliation>;

  beforeEach(() => {
    api = jasmine.createSpyObj('FigshareAdminApiService', ['inspect', 'reconcile'], {
      portalContext$: new BehaviorSubject(portal)
    });
    data = inspection();
    draft = new Subject();
    api.inspect.and.returnValue(of(data));
    api.reconcile.and.returnValue(draft);
    TestBed.configureTestingModule({ providers: [
      { provide: FigshareAdminApiService, useValue: api },
      { provide: TranslationService, useValue: translations() }
    ] });
    fixture = TestBed.createComponent(FigshareAdminPanelComponent);
    root = fixture.nativeElement;
    fixture.componentRef.setInput('oid', 'oid#1');
    fixture.detectChanges();
  });

  function click(selector = 'button') {
    root.querySelector<HTMLButtonElement>(selector)!.click();
    fixture.detectChanges();
  }

  it('separates corrections, legacy reasons and worker state, with safe files and observation time', () => {
    Object.assign(data.summary, { articleId: '77', observedAt: instant, blockingReason: 'pending_file_delete' });
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.history = {
      limit: 50, corrections: [
        { at: instant, actor: 'Operator', action: 'resume', reason: 'Resolved incident', legacy: false,
          correctionRef: 'C1', result: 'sync_queued' },
        { at: null, actor: null, action: null, reason: null, legacy: true, correctionRef: null, result: 'recorded' }
      ],
      workerObservation: { observedAt: instant, status: 'waiting', waitingReason: 'uploads', errorCategory: 'transport' }
    };
    data.receipts = [{ name: 'data.csv', kind: 'hosted', size: 2300000, fileId: '111', receiptRef: 'private-ref',
      state: 'deleting', actionBlocks: { 'bind-file': 'pending_file_delete', 'resume-upload': 'pending_file_delete' } }];
    click();
    const details = root.querySelectorAll('details');
    expect(details[1].open).toBeTrue();
    expect(details[1].textContent).toContain('data.csv');
    expect(details[1].textContent).toContain('2.3 MB');
    expect(details[1].textContent).toContain('figshare-admin-block-pending-file-delete');
    expect(root.innerHTML).not.toContain('private-ref');
    const history = details[2];
    expect(history.open).toBeFalse();
    expect(history.querySelectorAll('h3').length).toBe(2);
    for (const value of ['2 corrections, limit 50', 'Operator', 'Resolved incident', 'figshare-admin-legacy',
      'figshare-admin-category-transport', 'figshare-admin-block-uploads']) expect(history.textContent).toContain(value);
    expect(root.querySelector('time')!.dateTime).not.toBe(instant);
    expect(root.querySelector('dl time')!.getAttribute('datetime')).toBe(instant);
    expect(root.querySelector('dl time')!.textContent).toMatch(/\d\d:\d\d \S+/);
  });

  it('keeps read-only checks available while dirty and reports zero and ambiguous matches', () => {
    fixture.componentRef.setInput('hasUnsavedChanges', true);
    click();
    expect(root.textContent).toContain('figshare-admin-dirty');
    click('.btn-primary');
    draft.next({ outcome: 'none' });
    fixture.detectChanges();
    expect(root.textContent).toContain('figshare-admin-no-match');
    click('.btn-primary');
    draft.next({ outcome: 'ambiguous', count: 3 });
    fixture.detectChanges();
    expect(root.textContent).toContain('3 candidates');
    expect(root.textContent).not.toContain('figshare-admin-no-match');
    expect(root.querySelector('form, input, textarea, select')).toBeNull();
    expect(Array.from(root.querySelectorAll('button')).every(button => button.type === 'button')).toBeTrue();
  });

  it('distinguishes pending work from the worker lease and never offers a blocked operation', () => {
    Object.assign(data.summary, { leaseActive: true, leaseUntil: instant, blockingReason: 'lease_active',
      nextAction: 'inspect', sourceIntent: 'queued' });
    click();
    expect(root.textContent).toContain('figshare-admin-block-lease-active');
    expect(root.textContent).toContain('figshare-admin-source-queued');
    expect(root.querySelector('.btn-primary')).toBeNull();
  });

  it('shows the generation and recorded rejection without treating the publication as ambiguous', () => {
    Object.assign(data.summary, { articleId: '77', blockingReason: 'uncertain_publication',
      nextAction: 'confirm-publication-return' });
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.publish = { submittedAt: instant, generation: 12, previousVersion: 3, observedVersion: null, outcome: 'rejected' };
    click();
    expect(root.textContent).toContain('figshare-admin-condition-rejected');
    expect(root.textContent).not.toContain('figshare-admin-block-uncertain-publication');
    expect(root.textContent).toContain('figshare-admin-action-confirm-publication-return');
    const details = root.querySelector('details')!;
    expect(details.open).toBeTrue();
    expect(details.textContent).toContain('12');
    expect(details.textContent).toContain('figshare-admin-none-observed');
    expect(details.querySelector('time')!.dateTime).toBe(instant);
  });

  it('moves focus to the access error when the focused reconciliation button disappears', () => {
    click();
    const button = root.querySelector<HTMLButtonElement>('.btn-primary')!;
    button.focus();
    click('.btn-primary');
    draft.error(new HttpErrorResponse({ status: 403 }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(root.querySelector('[role=alert]'));
    expect(root.querySelector('.card-body button')).toBeNull();
  });

  it('does not disclose a late inspection or reconciliation after an OID switch', () => {
    const late = new Subject<FigshareInspection>();
    api.inspect.and.returnValues(late, of(inspection('second')), of(inspection('third')));
    click();
    fixture.componentRef.setInput('oid', 'second');
    fixture.detectChanges();
    click();
    late.next(data);
    fixture.detectChanges();
    expect(root.textContent).toContain('Saved record second');
    expect(root.textContent).not.toContain('oid#1');
    click('.btn-primary');
    fixture.componentRef.setInput('oid', 'third');
    fixture.detectChanges();
    click();
    draft.next({ outcome: 'unique', articleId: '777' });
    fixture.detectChanges();
    expect(root.textContent).not.toContain('777');
    expect(root.textContent).not.toContain('second');
    expect(root.textContent).toContain('Saved record third');
  });

  for (const [status, code, key] of [
    [503, 'provider_unavailable', 'error-provider-unavailable'], [422, 'owner_mismatch', 'block-owner-mismatch'],
    [409, 'stale_snapshot', 'error-stale'], [403, 'forbidden_role', 'error-forbidden']
  ] as const) {
    it('maps ' + code + ' without provider details and invalidates lost access or stale evidence', () => {
      click();
      click('.btn-primary');
      draft.error(new HttpErrorResponse({ status, error: {
        errors: [{ code, title: 'private details' }], meta: { correlationId: 'ref-123' }
      } }));
      fixture.detectChanges();
      const alert = root.querySelector('[role=alert]')!;
      expect(alert.textContent).toContain('figshare-admin-' + key);
      expect(alert.textContent).toContain('ref-123');
      expect(root.textContent).not.toContain('private details');
      expect(root.textContent!.includes('Saved record')).toBe(![403, 409].includes(status));
    });
  }
});
