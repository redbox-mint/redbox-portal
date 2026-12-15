import { APP_BASE_HREF } from '@angular/common';
import { HTTP_INTERCEPTORS, HttpErrorResponse, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { ConfigService } from '../config.service';
import { CsrfInterceptor } from '../csrf.interceptor';
import { getStubTranslationService } from '../helper.spec';
import { TranslationService } from '../translation.service';
import { UtilityService } from '../utility.service';
import { metadataSettlement, publicationReturn, resume } from './figshare-admin-actions';
import { FigshareAdminApiService } from './figshare-admin-api.service';
import { FigshareAdminReviewComponent } from './figshare-admin-review.component';
import { FigshareAdminPanelComponent } from './figshare-admin-panel.component';
import { DraftReconciliation, FigshareInspection, FigsharePreview } from './figshare-admin.models';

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
    receipts: [], publish: null, pendingMetadata: false, metadata: null,
    history: { limit: 50, corrections: [], workerObservation: null }
  };
}

function translations() {
  return getStubTranslationService({
    'figshare-admin-ack-providerConfirmed': 'Provider confirmed article {{articleId}}',
    'figshare-admin-ack-permanentReturn': 'Generation {{generation}} at {{submittedAt}}',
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

  const previewId = 'p'.repeat(43);
  const correctionRef = 'c'.repeat(43);
  const trigger = '.card-body > button.btn-primary';
  const primary = '.actions .btn-primary';
  const cancel = '.actions button:first-child';
  const edit = '.actions button:nth-child(2)';
  const query = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLButtonElement;
  const content = () => fixture.nativeElement.textContent as string;

  function open() {
    click('button');
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    return click(trigger);
  }

  function enter(value: string) {
    const note = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    note.value = value;
    note.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    return note;
  }

  function post(suffix: string, body: object, csrf = 'synthetic') {
    const request = http.expectOne(url + '/' + suffix);
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('X-CSRF-Token')).toBe(csrf);
    expect(request.request.body).toEqual(body);
    return request;
  }

  function requestPreview() {
    click(primary);
    return post('previews', { action: 'resume', reason: 'Support 23', snapshot: 'private-snapshot',
      arguments: {}, acknowledgements: {} });
  }

  function review(id = previewId, lifetime = 600000) {
    enter(' Support 23 ');
    const before = { status: 'repair_required', syncRequested: 4, pendingCreation: true, pendingPublication: false,
      pendingMetadata: false, fileReceipts: 2 };
    requestPreview().flush({ data: {
      previewId: id, expiresAt: new Date(Date.now() + lifetime).toISOString(), action: 'resume',
      target: { oid: 'oid#1', title: 'Verified target', articleId: null }, actor: 'Operator',
      before, after: { ...before, status: 'queued', syncRequested: 5 },
      checks: ['record_access', 'sync_policy', 'account_verified'], warnings: ['evidence_retained', 'repair_possible'],
      work: { kind: 'sync', increment: 1 }, nextStep: 'await_worker'
    } });
    fixture.detectChanges();
  }

  function apply(id = previewId) {
    const button = query(primary);
    button.click();
    button.click();
    flushMicrotasks();
    fixture.detectChanges();
    expect(query(primary)).toBeNull();
    expect(query('.card-header button').disabled).toBeTrue();
    return post('apply', { previewId: id });
  }

  it('requires a trimmed reason, rejects C0/C1 controls and restores focus when cancelling an untouched draft', fakeAsync(() => {
    const button = open();
    expect(document.activeElement).toBe(query('.rb-fs-review h3'));
    expect(query(primary).disabled).toBeTrue();
    expect(content()).toContain('figshare-admin-review-pause');
    expect(query('input[type=checkbox]')).toBeNull();
    for (const reason of ['  ', '\tdecision', 'two\nlines', 'text\x7f', 'text\x85', 'a'.repeat(401)]) {
      expect(enter(reason).getAttribute('aria-invalid')).toBe('true');
      expect(query(primary).disabled).toBeTrue();
    }
    enter('x'.repeat(400));
    expect(query(primary).disabled).toBeFalse();
    enter('');
    click(cancel);
    expect(document.activeElement).toBe(button);
    expect(query('textarea')).toBeNull();
  }));

  it('edits require another preview, with verified differences, actor, checks and reason shown before apply', fakeAsync(() => {
    open();
    review();
    for (const label of ['Verified target', 'Operator', 'Support 23', 'figshare-admin-check-account_verified',
      'figshare-admin-warning-repair_possible', 'figshare-admin-step-await_worker']) expect(content()).toContain(label);
    expect(content()).not.toContain(previewId);
    expect(query('.rb-fs-diff tbody tr:nth-child(2)').textContent).toMatch(/4.*5/s);
    expect(document.activeElement).toBe(query('.rb-fs-review h3'));
    click(edit);
    expect(document.activeElement).toBe(query('.rb-fs-review h3'));
    expect(query('textarea').value).toBe(' Support 23 ');
    expect(content()).not.toContain('figshare-admin-review-apply-btn');
    const newId = 'n'.repeat(43);
    review(newId);
    apply(newId).flush({ data: { state: 'pending' } });
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-review-pending');
  }));

  it('confirms discard of a preview, keeps the record intact and returns focus to Resume', fakeAsync(() => {
    const button = open();
    review();
    click(cancel);
    click('[role=alertdialog] .btn-outline-secondary');
    tick();
    expect(query('.rb-fs-diff')).toBeTruthy();
    click(cancel);
    click('[role=alertdialog] .rb-admin-danger-confirm');
    tick();
    expect(document.activeElement).toBe(button);
    expect(content()).not.toContain('Support 23');
    expect(content()).toContain('Saved record');
    http.expectNone(url + '/apply');
  }));

  it('cancels in-flight preview on Cancel and clears drafts on a brand or OID change', fakeAsync(() => {
    open();
    enter('Support 23');
    const request = requestPreview();
    click(cancel);
    expect(request.cancelled).toBeTrue();
    click('[role=alertdialog] .btn-outline-secondary');
    tick();
    review();
    fixture.componentRef.setInput('oid', 'other');
    fixture.detectChanges();
    expect(query('.rb-fs-review')).toBeNull();
    fixture.componentRef.setInput('oid', 'oid#1');
    fixture.detectChanges();
    open();
    review();
    const applying = apply();
    void config.refreshConfig();
    expect(applying.cancelled).toBeTrue();
    fixture.detectChanges();
    expect(content()).not.toContain('Support 23');
    expect(query('.rb-fs-review')).toBeNull();
    http.expectOne(config.csrfTokenUrl).flush({ _csrf: 'rotated' });
    http.expectOne(config.configUrl).flush({ baseUrl: '', branding: 'new', portal: 'portal' });
  }));

  function changeRecord(oid: string) {
    fixture.componentRef.setInput('oid', oid);
    fixture.detectChanges();
    click('.card-header button');
    http.expectOne(portal + '/api/figshare-admin/records/' + encodeURIComponent(oid)).flush({ data: inspection(oid) });
    flushMicrotasks();
    fixture.detectChanges();
  }

  it('checks an interrupted Apply on return to the same OID before offering another correction', fakeAsync(() => {
    open();
    review();
    const write = apply();
    changeRecord('other');
    expect(write.cancelled).toBeTrue();
    expect(query(trigger).disabled).toBeFalse();
    expect(content()).not.toContain('Support 23');
    http.expectNone(portal + '/user/info');
    changeRecord('oid#1');
    expect(query(trigger)).toBeNull();
    http.expectOne(portal + '/user/info').flush({ user: { username: 'Operator' } });
    fixture.detectChanges();
    flushMicrotasks();
    fixture.detectChanges();
    expect(query(trigger).disabled).toBeTrue();
    expect(query('textarea')).toBeNull();
    expect(content()).not.toContain('Support 23');
    post('outcome', { previewId }).flush({ data: { state: 'pending' } });
    fixture.detectChanges();
    expect(query(trigger).disabled).toBeTrue();
    click('.rb-fs-review button');
    post('outcome', { previewId }).flush({ data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true } });
    flushMicrotasks();
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.alert-success').textContent).toContain(correctionRef);
    expect(query('details:last-child[open]')).toBeTruthy();
    expect(query(trigger).disabled).toBeFalse();
    http.expectNone(url + '/apply');
    http.expectNone(portal + '/user/info');
  }));

  it('scopes pending references to the server actor and portal across panel destruction and brand changes', fakeAsync(() => {
    open();
    review();
    const write = apply();
    fixture.destroy();
    expect(write.cancelled).toBeTrue();
    fixture = TestBed.createComponent(FigshareAdminPanelComponent);
    fixture.componentRef.setInput('oid', 'oid#1');
    fixture.detectChanges();
    const brand = (branding: string) => {
      void config.refreshConfig();
      http.expectOne(config.csrfTokenUrl).flush({ _csrf: 'rotated' });
      http.expectOne(config.configUrl).flush({ baseUrl: '', branding, portal: 'portal' });
      fixture.detectChanges();
      click('.card-header button');
      http.expectOne(url.replace('/brand/', '/' + branding + '/')).flush({ data: inspection() });
      flushMicrotasks();
      fixture.detectChanges();
    };
    brand('other');
    expect(query(trigger).disabled).toBeFalse();
    http.expectNone(req => req.url.endsWith('/outcome') || req.url.endsWith('/user/info'));
    brand('brand');
    http.expectOne(portal + '/user/info').flush({ user: { username: 'Different' } });
    fixture.detectChanges();
    expect(query(trigger).disabled).toBeFalse();
    http.expectNone(url + '/outcome');
    click('.card-body button');
    http.expectOne(url).flush({ data: inspection() });
    flushMicrotasks();
    http.expectOne(portal + '/user/info').flush({ user: { username: 'Operator' } });
    fixture.detectChanges();
    flushMicrotasks();
    post('outcome', { previewId }, 'rotated').flush({ data: { state: 'expired' } });
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-error-preview-expired');
    expect(content()).not.toContain('Support 23');
    http.expectNone(url + '/apply');
  }));

  it('uses a protected same-portal record path to sign in with only an encoded OID', fakeAsync(() => {
    const oid = 'record?redirUrl=elsewhere&action=resume#fragment';
    fixture.componentRef.setInput('oid', oid);
    fixture.detectChanges();
    click('.card-header button');
    const path = portal + '/api/figshare-admin/records/' + encodeURIComponent(oid);
    http.expectOne(path).flush({}, { status: 401, statusText: 'Expired' });
    fixture.detectChanges();
    const href = new URL(query('a').getAttribute('href')!, location.origin);
    expect(href.origin).toBe(location.origin);
    expect(href.pathname).toBe(portal + '/record/edit/' + encodeURIComponent(oid));
    expect(href.search).toBe('');
    expect(href.hash).toBe('');
  }));

  it('never makes a sign-in return link for an off-origin portal', fakeAsync(() => {
    void config.refreshConfig();
    http.expectOne(config.csrfTokenUrl).flush({ _csrf: 'rotated' });
    http.expectOne(config.configUrl).flush({ baseUrl: 'https://other.invalid', branding: 'brand', portal: 'portal' });
    fixture.detectChanges();
    click('.card-header button');
    http.expectOne('https://other.invalid' + url).flush({}, { status: 401, statusText: 'Expired' });
    fixture.detectChanges();
    expect(query('a')).toBeNull();
  }));

  const settlementAction = 'confirm-metadata-settlement';
  const settlementButton = '.card-body > button.btn-outline-danger';
  const workerBox = 'input[id^=workerStopped]';
  const providerBox = 'input[id^=providerConfirmed]';
  const settle = '.actions .btn-danger';

  function interruptedUpdate() {
    const data = inspection();
    Object.assign(data.summary, { articleId: '7722', blockingReason: 'pending_metadata', nextAction: settlementAction });
    data.pendingMetadata = true;
    data.metadata = { articleId: '7722', startedAt: instant, generation: 2 };
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.actionBlocks[settlementAction] = null;
    data.availableActions = ['inspect', 'resume', settlementAction];
    return data;
  }

  function inspectUpdate(data = interruptedUpdate()) {
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
  }

  function settlementPreview(data = interruptedUpdate()): FigsharePreview {
    return {
      action: settlementAction, actor: 'Operator', target: data.summary, previewId,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      checks: ['record_access', 'sync_policy', 'account_verified', 'metadata_matched'],
      warnings: ['settlement_relies_on_confirmation', 'repair_possible'],
      before: { status: data.summary.status, syncRequested: 4, metadata: data.metadata },
      after: { status: 'queued', syncRequested: 5, metadata: null },
      work: { kind: 'sync', increment: 1 }, nextStep: 'await_worker'
    };
  }

  function confirmSettlement() {
    click(settlementButton);
    enter(' Support 23 ');
    click(workerBox);
    click(providerBox);
  }

  function previewSettlement() {
    click(primary);
    return post('previews', { action: settlementAction, reason: 'Support 23', snapshot: 'private-snapshot',
      arguments: {}, acknowledgements: { workerStopped: true, providerConfirmed: true } });
  }

  it('separates settlement from Resume and requires both fresh confirmations and a provider reference', fakeAsync(() => {
    inspectUpdate();
    expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
    expect(query(settlementButton).textContent).toContain('figshare-admin-action-confirm-metadata-settlement');
    const facts = query('details[open] .rb-fs-facts');
    expect(facts.textContent).toMatch(/7722.*metadata-started.*generation.*2.*lease-inactive/s);
    const time = facts.querySelector('time')!;
    expect(time.dateTime).toBe(instant);
    expect(time.textContent).toMatch(/\d\d:\d\d \S+/);
    click(trigger);
    expect(query(acknowledgement)).toBeNull();
    expect(content()).toContain('figshare-admin-impact-resume');
    click(cancel);
    click(settlementButton);
    expect(query('.rb-fs-review .rb-fs-facts').textContent).toEqual(facts.textContent);
    expect(query('.rb-fs-review .alert-warning').textContent).toContain('impact-confirm-metadata-settlement');
    expect(query('.rb-fs-review').textContent).toMatch(/review-pause.*ack-workerStopped.*Provider confirmed article 7722/s);
    expect(query('.form-label').textContent).toContain('figshare-admin-settlement-reference');
    expect(content()).toContain('figshare-admin-review-privacy');
    const boxes = () => Array.from(fixture.nativeElement.querySelectorAll(acknowledgement) as NodeListOf<HTMLInputElement>,
      input => input.checked);
    expect(boxes()).toEqual([false, false]);
    enter(' Support 23 ');
    click(workerBox);
    expect(query(primary).disabled).toBeTrue();
    click(workerBox);
    click(providerBox);
    expect(query(primary).disabled).toBeTrue();
    click(workerBox);
    enter('  ');
    expect(query(primary).disabled).toBeTrue();
    enter(' Support 23 ');
    expect(query(primary).disabled).toBeFalse();
    previewSettlement().flush({ data: settlementPreview() });
    fixture.detectChanges();
    expect(query('.rb-fs-diff').textContent).toMatch(/pendingMetadata.*review-active.*review-cleared.*syncRequested.*4.*5/s);
    for (const key of ['check-metadata_matched', 'warning-settlement_relies_on_confirmation',
      'review-work-comparison', 'step-await_worker']) expect(content()).toContain('figshare-admin-' + key);
    expect(query(settle)).toBeTruthy();
    expect(query(primary)).toBeNull();
    click(edit);
    expect(boxes()).toEqual([false, false]);
    expect(query(primary).disabled).toBeTrue();
    expect(query('textarea').value).toBe(' Support 23 ');
  }));

  it('shows Unknown for legacy attempt timing and generation and recovers a lost settlement without replay', fakeAsync(() => {
    const data = interruptedUpdate();
    data.metadata = { articleId: '7722', startedAt: null, generation: null };
    inspectUpdate(data);
    confirmSettlement();
    const facts = query('.rb-fs-review .rb-fs-facts');
    expect(facts.textContent).toMatch(/7722.*metadata-started.*unknown.*generation.*unknown/s);
    expect(facts.querySelector('time')).toBeNull();
    previewSettlement().flush({ data: settlementPreview(data) });
    fixture.detectChanges();
    click(settle);
    post('apply', { previewId }).error(new ProgressEvent('error'));
    flushMicrotasks();
    post('outcome', { previewId }).flush({ data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true } });
    flushMicrotasks();
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-confirm-metadata-settlement');
    expect(content()).not.toContain('figshare-admin-outcome-resume');
    expect(query(settlementButton)).toBeNull();
    expect(query(trigger).disabled).toBeFalse();
    http.expectNone(url + '/apply');
  }));

  it('withholds settlement during a worker lease and shows when the lease expires', fakeAsync(() => {
    const data = interruptedUpdate();
    Object.assign(data.summary, { leaseActive: true, leaseUntil: instant, blockingReason: 'lease_active', nextAction: 'inspect' });
    data.actionBlocks[settlementAction] = data.actionBlocks.resume = 'lease_active';
    data.availableActions = ['inspect'];
    inspectUpdate(data);
    expect(content()).toContain('figshare-admin-block-lease-active');
    expect(content()).toMatch(/figshare-admin-lease-active.*\d\d:\d\d \S+/s);
    expect(query(settlementButton)).toBeNull();
    expect(query(trigger)).toBeNull();
    http.expectNone(url + '/previews');
  }));

  it('explains a mismatched marker without offering settlement or substituting the bound article', fakeAsync(() => {
    const data = interruptedUpdate();
    data.metadata = null;
    data.actionBlocks[settlementAction] = 'metadata_mismatch';
    data.availableActions = ['inspect', 'resume'];
    data.summary.nextAction = 'inspect';
    inspectUpdate(data);
    expect(query(settlementButton)).toBeNull();
    expect(query('details[open]').textContent).toContain('figshare-admin-block-metadata-mismatch');
    expect(query('details[open]').textContent).not.toContain('7722');
  }));

  it('rejects settlement previews for changed evidence, retained metadata or anything except one fresh comparison', () => {
    const details = metadataSettlement(interruptedUpdate());
    const preview = settlementPreview();
    const { before, after, target } = preview;
    for (const change of [
      { before: { ...before, metadata: { ...before.metadata!, startedAt: null } } },
      { before: { ...before, metadata: { ...before.metadata!, generation: 3 } } },
      { before: { ...before, metadata: { ...before.metadata!, articleId: '88' } } },
      { target: { ...target, articleId: '88' } }, { after: { ...after, metadata: before.metadata } },
      { after: { ...after, syncRequested: 6 } }, { work: { kind: 'none', increment: 0 } }
    ] as const) expect(details.validate({ ...preview, ...change })).toBeFalse();
  });

  for (const [status, code, key] of [
    [409, 'lease_active', 'block-lease-active'], [409, 'stale_snapshot', 'error-stale'],
    [422, 'metadata_mismatch', 'block-metadata-mismatch'], [422, 'pending_metadata', 'block-pending-metadata'],
    [422, 'missing_sync_policy', 'block-missing-sync-policy'], [422, 'account_mismatch', 'block-account-mismatch'],
    [422, 'owner_mismatch', 'block-owner-mismatch'], [422, 'evidence_unmet', 'error-evidence-unmet'],
    [429, 'rate_limited', 'error-rate-limited'], [503, 'configuration_unavailable', 'block-config-unavailable'],
    [503, 'provider_unavailable', 'error-provider-unavailable']
  ] as const) {
    it('explains a settlement refusal at preview and outcome for ' + code, fakeAsync(() => {
      inspectUpdate();
      confirmSettlement();
      previewSettlement().flush({ errors: [{ code, title: 'private content' }] }, { status, statusText: 'Refused' });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('figshare-admin-' + key);
      expect(content()).not.toContain('private content');
      if (status === 409) {
        expect(query('.rb-fs-review')).toBeNull();
        click('.card-body button');
        http.expectOne(url).flush({ data: interruptedUpdate() });
        fixture.detectChanges();
        confirmSettlement();
      }
      previewSettlement().flush({ data: settlementPreview() });
      fixture.detectChanges();
      click(settle);
      post('apply', { previewId }).error(new ProgressEvent('error'));
      flushMicrotasks();
      post('outcome', { previewId }).flush({ data: { state: 'rejected', code } });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('figshare-admin-' + key);
      expect(query(trigger)).toBeNull();
      expect(query(settlementButton)).toBeNull();
    }));
  }

  const returnButton = '.card-body > button.btn-outline-danger';
  const confirmReturn = '.actions .btn-danger';
  const acknowledgement = '.rb-fs-review input[type=checkbox]';
  const returnAction = 'confirm-publication-return';

  function publication(rejected = false) {
    const data = inspection();
    Object.assign(data.summary, { articleId: '7722', blockingReason: 'uncertain_publication', nextAction: returnAction });
    data.publish = { generation: 19, submittedAt: instant, previousVersion: 3, observedVersion: null,
      outcome: rejected ? 'rejected' : 'uncertain', confirmationRequired: !rejected };
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.actionBlocks[returnAction] = null;
    data.availableActions = ['inspect', 'resume', returnAction];
    return data;
  }

  function startReturn(data = publication()) {
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
    click(returnButton);
  }

  function returnPreview(data = publication()) {
    const state = { status: data.summary.status, syncRequested: 2 };
    return {
      action: returnAction, actor: 'Operator', target: data.summary, previewId,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      checks: ['record_access', 'account_verified', 'article_verified', 'no_newer_version', 'curation_unlocked'],
      warnings: data.publish?.confirmationRequired ? ['return_relies_on_confirmation'] : [],
      before: { ...state, publish: data.publish }, after: { ...state, publish: null },
      work: { kind: 'none', increment: 0 }, nextStep: 'resume_separately'
    };
  }

  function previewReturn(rejected = false) {
    click(primary);
    return post('previews', { action: returnAction, reason: 'Support 23', snapshot: 'private-snapshot',
      arguments: {}, acknowledgements: rejected ? {} : { permanentReturn: true } });
  }

  it('identifies the exact request and requires a fresh permanent return acknowledgement after editing', fakeAsync(() => {
    startReturn();
    const facts = query('.rb-fs-review .rb-fs-facts');
    expect(facts.textContent).toMatch(/7722.*19.*previous.*3.*none-observed.*publish-uncertain/s);
    const time = facts.querySelector('time')!;
    expect(time.dateTime).toBe(instant);
    expect(time.textContent).toMatch(/\d\d:\d\d \S+/);
    expect(query('.form-check-label').textContent).toContain('Generation 19 at ' + time.textContent);
    expect(query('.rb-fs-review .alert-warning').textContent).toContain('impact-confirm-publication-return');
    expect(query('.form-label').textContent).toContain('figshare-admin-return-reference');
    const box = () => fixture.nativeElement.querySelector(acknowledgement) as HTMLInputElement;
    expect(box().checked).toBeFalse();
    enter(' Support 23 ');
    expect(query(primary).disabled).toBeTrue();
    click(acknowledgement);
    expect(query(primary).disabled).toBeFalse();
    previewReturn().flush({ data: returnPreview() });
    fixture.detectChanges();
    expect(query('.rb-fs-diff').textContent).toMatch(/pendingPublication.*19.*publish-uncertain.*review-cleared/s);
    for (const key of ['check-curation_unlocked', 'check-no_newer_version', 'warning-return_relies_on_confirmation',
      'review-work-none', 'step-resume_separately']) expect(content()).toContain('figshare-admin-' + key);
    expect(query(confirmReturn)).toBeTruthy();
    expect(query(primary)).toBeNull();
    click(edit);
    expect(box().checked).toBeFalse();
    expect(query(primary).disabled).toBeTrue();
  }));

  it('waives only the acknowledgement for a recorded rejection and offers Resume separately after refresh', fakeAsync(() => {
    const data = publication(true);
    startReturn(data);
    expect(query(acknowledgement)).toBeNull();
    expect(query('.rb-fs-review .alert-info').textContent).toContain('impact-rejected');
    expect(query(primary).disabled).toBeTrue();
    enter('Support 23');
    previewReturn(true).flush({ data: returnPreview(data) });
    fixture.detectChanges();
    expect(content()).not.toContain('return_relies_on_confirmation');
    click(confirmReturn);
    post('apply', { previewId }).flush({ data: { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true } });
    flushMicrotasks();
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-confirm-publication-return');
    expect(query(returnButton)).toBeNull();
    expect(query(trigger).disabled).toBeFalse();
    click(trigger);
    expect(query('.rb-fs-review h3').textContent).toContain('figshare-admin-action-resume');
    expect(query('textarea').value).toBe('');
    expect(query(primary).disabled).toBeTrue();
  }));

  it('recovers a curator return after Apply cleared the submission while the panel was closed', fakeAsync(() => {
    startReturn();
    enter('Support 23');
    click(acknowledgement);
    previewReturn().flush({ data: returnPreview() });
    fixture.detectChanges();
    click(confirmReturn);
    const write = post('apply', { previewId });
    changeRecord('other');
    expect(write.cancelled).toBeTrue();
    changeRecord('oid#1');
    http.expectOne(portal + '/user/info').flush({ user: { username: 'Operator' } });
    fixture.detectChanges();
    flushMicrotasks();
    expect(query(trigger).disabled).toBeTrue();
    post('outcome', { previewId }).flush({ data: { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true } });
    flushMicrotasks();
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-confirm-publication-return');
    expect(query(trigger).disabled).toBeFalse();
  }));

  for (const [code, key] of Object.entries({
    curation_locked: 'block-curation', return_unconfirmed: 'error-return-unconfirmed',
    newer_version_visible: 'error-newer-version-visible', article_mismatch: 'error-article-mismatch',
    no_publication: 'block-no-publication', evidence_unmet: 'error-return-evidence',
    article_inaccessible: 'error-return-inaccessible', account_mismatch: 'block-account-mismatch',
    owner_mismatch: 'block-owner-mismatch'
  })) {
    it('explains a publication refusal at preview and after Apply for ' + code, fakeAsync(() => {
      startReturn();
      enter('Support 23');
      click(acknowledgement);
      previewReturn().flush({ errors: [{ code, title: 'private content' }] }, { status: 422, statusText: 'Refused' });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('figshare-admin-' + key);
      expect(content()).not.toContain('private content');
      previewReturn().flush({ data: returnPreview() });
      fixture.detectChanges();
      click(confirmReturn);
      post('apply', { previewId }).error(new ProgressEvent('error'));
      flushMicrotasks();
      post('outcome', { previewId }).flush({ data: { state: 'rejected', code } });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('figshare-admin-' + key);
      expect(query(trigger)).toBeNull();
    }));
  }

  it('withholds a blocked return and refuses a preview for a replaced submission, different article or queued sync', fakeAsync(() => {
    const data = publication();
    data.actionBlocks[returnAction] = 'no_publication';
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query(returnButton)).toBeNull();
    expect(content()).toContain('figshare-admin-block-no-publication');
    const details = publicationReturn(publication());
    const preview = returnPreview();
    const request = preview.before.publish!;
    for (const changed of [
      { before: { ...preview.before, publish: { ...request, submittedAt: '2026-12-02T00:00:00.000Z' } } },
      { before: { ...preview.before, publish: { ...request, confirmationRequired: false } } },
      { target: { ...preview.target, articleId: '55' } }, { after: { ...preview.after, syncRequested: 3 } },
      { work: { kind: 'sync', increment: 1 } }
    ]) expect(details.validate({ ...preview, ...changed } as FigsharePreview)).toBeFalse();
  }));

  it('accepts a non-queueing correction through its own definition and rejects a mismatched effect', fakeAsync(() => {
    const api = TestBed.inject(FigshareAdminApiService);
    const details = publicationReturn(publication());
    const draft = { arguments: {}, acknowledgements: { permanentReturn: true as const },
      snapshot: 'private-snapshot', reason: 'Support 23' };
    const data = returnPreview();
    const result = jasmine.createSpy('result');
    api.preview('oid#1', details, draft).subscribe(value => {
      result([details.comparison[0].value(value.before), details.comparison[0].value(value.after)]);
    });
    flushMicrotasks();
    post('previews', { ...draft, action: details.action }).flush({ data });
    expect(result).toHaveBeenCalledOnceWith([19, null]);
    const applied = { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true };
    api.apply('oid#1', previewId, details).subscribe(result);
    flushMicrotasks();
    post('apply', { previewId }).flush({ data: applied });
    expect(result).toHaveBeenCalledWith(applied);
    const invalid = jasmine.createSpy('invalid');
    api.outcome('oid#1', previewId, details).subscribe({ error: invalid });
    flushMicrotasks();
    post('outcome', { previewId }).flush({ data: { ...applied, effect: 'sync_queued' } });
    expect(invalid).toHaveBeenCalledTimes(1);
  }));

  it('recovers a dropped response by the same ID and refreshes history after one apply despite a double click', fakeAsync(() => {
    open();
    review();
    apply().error(new ProgressEvent('error'));
    flushMicrotasks();
    post('outcome', { previewId }).flush({ data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true } });
    flushMicrotasks();
    fixture.detectChanges();
    expect(document.activeElement).toBe(query('.alert-success h3'));
    const updated = inspection();
    updated.summary.status = 'queued';
    updated.history.corrections.push({ action: 'resume', result: 'sync_queued', reason: 'Support 23',
      correctionRef, actor: 'Operator', at: instant, legacy: false });
    http.expectOne(url).flush({ data: updated });
    fixture.detectChanges();
    expect(query('.alert-success[role=status]').textContent).toContain('figshare-admin-outcome-resume');
    expect(query('.alert-success').textContent).toContain(correctionRef);
    expect(query('details:last-child[open]').textContent).toContain('Support 23');
    expect(content()).not.toContain('figshare-admin-publication-published');
    expect(query('.rb-fs-review')).toBeNull();
    http.expectNone(url + '/apply');
  }));

  it('only permits outcome lookups after a timeout, failed lookup and pending outcome', fakeAsync(() => {
    open();
    review();
    const write = apply();
    tick(60001);
    expect(write.cancelled).toBeTrue();
    post('outcome', { previewId }).error(new ProgressEvent('error'));
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-review-lost');
    click('.rb-fs-review button');
    post('outcome', { previewId }).flush({ data: { state: 'pending' } });
    fixture.detectChanges();
    click('.rb-fs-review button');
    post('outcome', { previewId }).flush({ data: { state: 'unresolved' } });
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-review-unresolved');
    expect(content()).toContain(previewId);
    expect(query(trigger)).toBeNull();
    http.expectNone(url + '/apply');
  }));

  it('keeps the draft after a rate-limited preview and requires a fresh inspection after a rate-limited apply', fakeAsync(() => {
    open();
    enter('Support 23');
    const error = { errors: [{ code: 'rate_limited', title: 'private' }], meta: { correlationId: 'ref-23' } };
    requestPreview().flush(error, { status: 429, statusText: 'Limited' });
    fixture.detectChanges();
    expect(document.activeElement).toBe(query('[role=alert]'));
    expect(content()).toContain('figshare-admin-error-rate-limited');
    expect(query('textarea').value).toContain('Support 23');
    review();
    apply().flush(error, { status: 429, statusText: 'Limited' });
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-error-rate-limited');
    expect(content()).toContain('ref-23');
    expect(content()).not.toContain('private');
    expect(query('.rb-fs-review')).toBeNull();
    expect(query(trigger)).toBeNull();
  }));

  for (const [status, code, key] of [
    [401, 'unauthenticated', 'error-session-expired'], [403, 'csrf_invalid', 'error-csrf'],
    [404, 'record_not_found', 'error-not-found'], [409, 'stale_snapshot', 'error-stale'],
    [409, 'lease_active', 'block-lease-active'], [409, 'preview_expired', 'error-preview-expired'],
    [422, 'missing_sync_policy', 'block-missing-sync-policy'], [422, 'account_mismatch', 'block-account-mismatch']
  ] as const) {
    it('discards reviewed intent after ' + code + ' and focuses the safe reason', fakeAsync(() => {
      open();
      review();
      apply().flush({ errors: [{ code }] }, { status, statusText: 'Refused' });
      fixture.detectChanges();
      expect(document.activeElement).toBe(query('[role=alert]'));
      expect(content()).toContain('figshare-admin-' + key);
      expect(content()).not.toContain('Support 23');
      expect(query(trigger)).toBeNull();
      if (status === 401) expect(query('a').getAttribute('href')).toBe(portal + '/record/edit/oid%231');
      click('.card-body button');
      http.expectOne(url).flush({ data: inspection() });
      fixture.detectChanges();
      expect(query(trigger)).toBeTruthy();
    }));
  }

  it('refuses a preview for another record, then clears a stale review on a new inspection', fakeAsync(() => {
    open();
    enter('Support 23');
    requestPreview().flush({ data: { action: 'resume', target: { oid: 'other', title: 'Wrong record' } } });
    fixture.detectChanges();
    expect(content()).not.toContain('Wrong record');
    expect(query('.rb-fs-diff')).toBeNull();
    review();
    fixture.componentRef.setInput('hasUnsavedChanges', true);
    fixture.detectChanges();
    click('.card-body button');
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.rb-fs-review')).toBeNull();
    expect(content()).toContain('figshare-admin-dirty');
    expect(content()).not.toContain('Support 23');
  }));

  it('shows a temporary resume block and never offers an action solely because a block is absent', fakeAsync(() => {
    const data = inspection();
    data.availableActions = ['inspect', 'link'];
    data.actionBlocks.resume = 'missing_sync_policy';
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-block-missing-sync-policy');
    expect(query(trigger)).toBeNull();
    data.actionBlocks.resume = null;
    click('.card-body button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query(trigger)).toBeNull();
  }));

  it('announces a direct queued result even if the following read fails', fakeAsync(() => {
    open();
    review();
    apply().flush({ data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true } });
    flushMicrotasks();
    http.expectOne(url).error(new ProgressEvent('error'));
    fixture.detectChanges();
    expect(query('.alert-success').textContent).toContain(correctionRef);
    expect(query('[role=alert]').textContent).toContain('figshare-admin-error-unavailable');
    expect(query(trigger)).toBeNull();
    http.expectNone(url + '/outcome');
  }));

  for (const result of [{ state: 'expired' }, { state: 'rejected', code: 'stale_snapshot' }]) {
    it('discards a lost review on ' + result.state + ' outcome without replaying', fakeAsync(() => {
      open();
      review();
      apply().flush('Unreadable reply');
      flushMicrotasks();
      post('outcome', { previewId }).flush({ data: result });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain(result.state === 'expired'
        ? 'figshare-admin-error-preview-expired' : 'figshare-admin-error-stale');
      expect(query('.rb-fs-review')).toBeNull();
      expect(query(trigger)).toBeNull();
      http.expectNone(url + '/apply');
    }));
  }

  it('warns before expiry and refuses apply even if the tab was suspended', fakeAsync(() => {
    open();
    review(previewId, 90000);
    expect(content()).toContain('figshare-admin-review-soon');
    const later = Date.now() + 100000;
    spyOn(Date, 'now').and.returnValue(later);
    click(primary);
    expect(content()).toContain('figshare-admin-error-preview-expired');
    expect(query('.rb-fs-review')).toBeNull();
    http.expectNone(url + '/apply');
  }));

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

describe('Figshare correction details', () => {
  it('starts acknowledgements unchecked, requires them and resets them on Edit while keeping the arguments', () => {
    // Exercise the reusable fields without registering relink on the panel.
    const preview = jasmine.createSpy('preview').and.returnValue(of({
      previewId: 'synthetic', expiresAt: new Date(Date.now() + 600000).toISOString(),
      target: inspection().summary, actor: 'Reviewer', before: {}, after: {}, checks: [], warnings: [],
      work: { kind: 'sync', increment: 1 }, nextStep: 'await_worker'
    }));
    TestBed.configureTestingModule({ providers: [
      { provide: FigshareAdminApiService, useValue: { preview } },
      { provide: TranslationService, useValue: translations() }
    ] });
    const fixture = TestBed.createComponent(FigshareAdminReviewComponent);
    fixture.componentRef.setInput('inspection', inspection());
    fixture.componentRef.setInput('dirty', false);
    fixture.componentRef.setInput('portal', portal);
    fixture.componentRef.setInput('details', { ...resume, action: 'relink', danger: true, fields: ['articleId'], acknowledgements: ['changeBinding'] });
    fixture.detectChanges();
    const find = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLInputElement;
    const enter = (selector: string, value: string) => {
      find(selector).value = value;
      find(selector).dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    enter('input[type=text]', '123');
    enter('textarea', 'Support 23');
    expect(find('input[type=checkbox]').checked).toBeFalse();
    expect(find('.btn-primary').disabled).toBeTrue();
    find('input[type=checkbox]').click();
    fixture.detectChanges();
    find('.btn-primary').click();
    fixture.detectChanges();
    expect(preview).toHaveBeenCalledOnceWith('oid#1', jasmine.objectContaining({ action: 'relink' }), { snapshot: 'private-snapshot',
      reason: 'Support 23', arguments: { articleId: '123' }, acknowledgements: { changeBinding: true } });
    expect(find('.btn-danger')).toBeTruthy();
    find('.actions button:nth-child(2)').click();
    fixture.detectChanges();
    expect(find('input[type=text]').value).toBe('123');
    expect(find('textarea').value).toBe('Support 23');
    expect(find('input[type=checkbox]').checked).toBeFalse();
    expect(find('.btn-primary').disabled).toBeTrue();
  });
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
    data.publish = { submittedAt: instant, generation: 12, previousVersion: 3, observedVersion: null, outcome: 'rejected', confirmationRequired: false };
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
