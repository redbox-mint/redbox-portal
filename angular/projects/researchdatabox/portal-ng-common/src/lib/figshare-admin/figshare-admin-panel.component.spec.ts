import { APP_BASE_HREF } from '@angular/common';
import { HTTP_INTERCEPTORS, HttpErrorResponse, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { ConfigService } from '@researchdatabox/portal-ng-common';
import { CsrfInterceptor } from '@researchdatabox/portal-ng-common';
import { getStubTranslationService } from '../helper.spec';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { UtilityService } from '@researchdatabox/portal-ng-common';
import {
  articleBinding,
  fileRepair,
  metadataSettlement,
  publicationReturn,
} from '../../../figshare-admin/src/figshare-admin-actions';
import { FigshareAdminApiService, figshareAdminError } from '../../../figshare-admin/src/figshare-admin-api.service';
import { FigshareAdminReviewComponent } from '../../../figshare-admin/src/figshare-admin-review.component';
import { FigshareAdminPanelComponent } from '../../../figshare-admin/src/figshare-admin-panel.component';
import { DraftReconciliation, FigshareInspection, FigsharePreview } from '@researchdatabox/portal-ng-common';

const portal = '/context/brand/portal';
const url = portal + '/api/figshare-admin/records/oid%231';
const instant = '2026-12-01T00:00:00.000Z';

function inspection(oid = 'oid#1'): FigshareInspection {
  return {
    snapshot: 'private-snapshot',
    summary: {
      oid,
      title: 'Saved record ' + oid,
      hasSyncRow: true,
      status: 'repair_required',
      articleId: null,
      ownerId: null,
      ownerIdRequiredForLink: false,
      publication: 'unknown',
      embargoed: null,
      accessible: null,
      observedAt: null,
      nextCheckAt: null,
      leaseActive: false,
      leaseUntil: null,
      sourceIntent: 'imported',
      sourceGeneration: 3,
      blockingReason: 'unresolved_create',
      nextAction: 'reconcile',
    },
    availableActions: ['inspect', 'reconcile', 'resume'],
    actionBlocks: {
      inspect: null,
      reconcile: null,
      resume: null,
      'confirm-publication-return': 'no_publication',
      'confirm-metadata-settlement': 'metadata_mismatch',
      link: 'unresolved_create',
      relink: 'unresolved_create',
      'bind-file': 'receipt_mismatch',
      'resume-upload': 'receipt_mismatch',
    },
    receipts: [],
    publish: null,
    pendingMetadata: false,
    metadata: null,
    history: { limit: 50, corrections: [], workerObservation: null },
  };
}

function translations() {
  return getStubTranslationService({
    'figshare-admin-review-missing': 'To preview, provide {{items}}.',
    'figshare-admin-review-input-article': 'a valid article ID',
    'figshare-admin-review-input-owner': 'a valid owner account ID',
    'figshare-admin-review-input-ack': 'the required confirmations',
    'figshare-admin-review-input-reason': 'a reason',
    'figshare-admin-review-revise-field': 'review-revise-field {{field}}',
    'figshare-admin-review-retry-field': 'review-retry-field {{field}}',
    'figshare-admin-review-change-field': 'review-change-field {{field}}',
    'figshare-admin-ack-uploaderStopped': 'Stopped uploader for {{fileId}} on {{articleId}}',
    'figshare-admin-ack-changeBinding': 'Replace {{articleId}} with {{proposedArticleId}}',
    'figshare-admin-warning-curation-relink': 'Still curating {{current}}, check {{next}}',
    'figshare-admin-warning-curation-link': 'Still curating the submission, check {{next}}',
    'figshare-admin-ack-providerConfirmed': 'Provider confirmed article {{articleId}}',
    'figshare-admin-ack-permanentReturn': 'Generation {{generation}} at {{submittedAt}}',
    'figshare-admin-retention': '{{count}} corrections, limit {{limit}}',
    'figshare-admin-ambiguous': '{{count}} candidates',
    'figshare-admin-error-correlation': 'Reference {{correlationId}}',
  });
}

describe('Figshare administration HTTP boundary', () => {
  let http: HttpTestingController;
  let config: ConfigService;
  let fixture: ComponentFixture<FigshareAdminPanelComponent>;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        ConfigService,
        { provide: HTTP_INTERCEPTORS, useClass: CsrfInterceptor, multi: true },
        { provide: APP_BASE_HREF, useValue: '/context' },
        { provide: UtilityService, useValue: { waitForDependencies: () => Promise.resolve() } },
        { provide: TranslationService, useValue: translations() },
      ],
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
  const trigger = '.card-body > button:is(.btn-primary, .btn-outline-secondary)';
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
    return post('previews', {
      action: 'resume',
      reason: 'Support 23',
      snapshot: 'private-snapshot',
      arguments: {},
      acknowledgements: {},
    });
  }

  function review(id = previewId, lifetime = 600000) {
    enter(' Support 23 ');
    const before = {
      status: 'repair_required',
      syncRequested: 4,
      pendingCreation: true,
      pendingPublication: false,
      pendingMetadata: false,
      fileReceipts: 2,
    };
    requestPreview().flush({
      data: {
        previewId: id,
        expiresAt: new Date(Date.now() + lifetime).toISOString(),
        action: 'resume',
        target: { oid: 'oid#1', title: 'Verified target', articleId: null },
        actor: 'Operator',
        before,
        after: { ...before, status: 'queued', syncRequested: 5 },
        checks: ['record_access', 'sync_policy', 'account_verified'],
        warnings: ['evidence_retained', 'repair_possible'],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      },
    });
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
    expect(content()).not.toContain('figshare-admin-review-pause');
    expect(document.getElementById(query(primary).getAttribute('aria-describedby')!)?.textContent).toContain(
      'To preview, provide a reason.'
    );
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
    for (const label of [
      'Verified target',
      'Operator',
      'Support 23',
      'figshare-admin-check-account_verified',
      'figshare-admin-warning-repair_possible',
      'figshare-admin-step-await_worker',
    ])
      expect(content()).toContain(label);
    expect(content()).not.toContain(previewId);
    expect(query('.rb-fs-diff tbody tr:nth-child(2)').textContent).toMatch(/4.*5/s);
    expect(query('.steps').children.length).toBe(2);
    expect(query('.steps li:last-child').getAttribute('aria-current')).toBe('step');
    expect(query('.rb-fs-diff').querySelectorAll('tbody tr').length).toBe(6);
    expect(query('.rb-fs-diff').querySelectorAll('td.changed:last-child .visually-hidden').length).toBe(2);
    expect(query('td.changed .visually-hidden').textContent).toContain('figshare-admin-review-changed');
    expect(query('td:first-of-type.changed, tr:nth-child(3) td.changed')).toBeNull();
    const rows = query('.rb-fs-diff').querySelectorAll('tbody tr');
    expect(Array.from(rows, row => row.classList.contains('unchanged'))).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
    expect(query('tr.unchanged .changed')).toBeNull();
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

  it('preserves table, row and header roles when the comparison stacks', fakeAsync(() => {
    open();
    review();
    const table = query('.rb-fs-diff[role=table]');
    expect(table.querySelectorAll('[role=row] [role=columnheader]').length).toBe(3);
    expect(table.querySelectorAll('[role=row] [role=rowheader]').length).toBe(6);
    expect(table.querySelectorAll('[role=row] [role=cell]').length).toBe(12);
    click(edit);
  }));

  for (const [accessible, key] of [
    [true, 'accessible'],
    [false, 'inaccessible'],
    [null, 'unknown'],
  ] as const) {
    it(
      'shows access as ' + key + ' with one status and one article in the panel summary',
      fakeAsync(() => {
        const data = publication();
        data.summary.accessible = accessible;
        click('button');
        http.expectOne(url).flush({ data });
        fixture.detectChanges();
        expect(content()).toMatch(new RegExp('figshare-admin-access\\s*figshare-admin-' + key));
        expect(content().match(/7722/g)?.length).toBe(1);
        expect(fixture.nativeElement.querySelectorAll('rb-figshare-admin-status-badge').length).toBe(1);
      })
    );
  }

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

  for (const [action, selector] of [
    ['hide', '.card-header button'],
    ['refresh', '.card-body button'],
    ['reconcile', 'button[aria-busy]'],
    ['back', '.card-header button'],
  ] as const) {
    it(
      'protects entered evidence on ' + action + ' and restores the originating control on Keep editing',
      fakeAsync(() => {
        const back = jasmine.createSpy('back');
        fixture.componentInstance.backToQueue.subscribe(back);
        if (action === 'back') fixture.componentRef.setInput('hostMode', 'dashboard');
        open();
        if (action === 'refresh' || action === 'back') review();
        else enter('Support 23');
        const origin = click(selector);
        expect(query('[role=alertdialog]')).toBeTruthy();
        expect(query('[role=alertdialog] .modal-body').textContent).toContain(
          action === 'back' ? 'figshare-admin-review-discard-dashboard' : 'figshare-admin-review-discard-description'
        );
        http.expectNone(url);
        http.expectNone(url + '/reconcile');
        expect(back).not.toHaveBeenCalled();
        click('[role=alertdialog] .btn-outline-secondary');
        tick();
        expect(document.activeElement).toBe(origin);
        if (action === 'refresh' || action === 'back') expect(query('.rb-fs-diff')).toBeTruthy();
        else expect(query('textarea').value).toBe('Support 23');
        click(selector);
        click('[role=alertdialog] .rb-admin-danger-confirm');
        tick();
        if (action === 'back') expect(back).toHaveBeenCalledTimes(1);
        else expect(query('.rb-fs-review')).toBeNull();
        if (action === 'hide') expect(origin.getAttribute('aria-expanded')).toBe('false');
        if (action === 'refresh') http.expectOne(url).flush({ data: inspection() });
        if (action === 'reconcile') http.expectOne(url + '/reconcile').flush({ data: { outcome: 'none' } });
        fixture.destroy();
      })
    );
  }

  it('allows a refresh without prompting on an untouched action', fakeAsync(() => {
    open();
    click('.card-body button');
    expect(query('[role=alertdialog]')).toBeNull();
    http.expectOne(url).flush({ data: inspection() });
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
    post('outcome', { previewId }).flush({
      data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true },
    });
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

  describe('managed file repair', () => {
    const receiptRef = 'r'.repeat(43);
    const fileId = '9007199254740991';
    const file = { name: 'measurements.csv', size: 2300123, fileId };
    const hidden = {
      key: 'private-receipt-key',
      md5: 'abc1'.repeat(8),
      path: '/private/file.csv',
      downloadUrl: 'https://provider.invalid/?signature=private',
    };
    const bind = '.rb-fs-item .btn-outline-secondary:first-child';
    const upload = '.rb-fs-item .btn-outline-secondary:nth-child(2)';
    const box = 'input[id^=uploaderStopped]';

    function files() {
      const data = inspection();
      Object.assign(data.summary, { articleId: '54', blockingReason: 'interrupted_upload', nextAction: 'bind-file' });
      data.availableActions = ['inspect', 'bind-file', 'resume-upload'];
      data.actionBlocks['bind-file'] = data.actionBlocks['resume-upload'] = null;
      data.receipts = [
        {
          ...file,
          ...hidden,
          receiptRef,
          resumeApproved: false,
          kind: 'hosted',
          state: 'uploading',
          availableActions: ['bind-file', 'resume-upload'],
          actionBlocks: { 'bind-file': null, 'resume-upload': null },
        },
      ];
      return data;
    }

    function inspectFiles(data = files()) {
      click('button');
      http.expectOne(url).flush({ data });
      fixture.detectChanges();
    }

    function expectPrivate() {
      for (const value of [receiptRef, ...Object.values(hidden)])
        expect(fixture.nativeElement.innerHTML).not.toContain(value);
    }

    function verified(resume: boolean): FigsharePreview {
      const before = {
        ...file,
        status: 'repair_required' as const,
        syncRequested: 2,
        state: 'uploading' as const,
        resumeApproved: false,
      };
      return {
        action: resume ? 'resume-upload' : 'bind-file',
        target: { articleId: '54', title: 'Saved record', oid: 'oid#1' },
        previewId,
        actor: 'Operator',
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        before,
        after: {
          ...before,
          status: 'queued',
          syncRequested: 3,
          state: resume ? 'uploading' : 'available',
          resumeApproved: resume,
        },
        checks: [
          'record_access',
          'sync_policy',
          'account_verified',
          'article_verified',
          'file_id_matched',
          'file_size_matched',
          'checksum_matched',
        ],
        warnings: resume ? ['uploader_stop_relies_on_confirmation', 'repair_possible'] : ['repair_possible'],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      };
    }

    function previewFile(resume: boolean) {
      click(primary);
      return post('previews', {
        action: resume ? 'resume-upload' : 'bind-file',
        reason: 'Support 23',
        snapshot: 'private-snapshot',
        arguments: { receiptRef, fileId },
        acknowledgements: resume ? { uploaderStopped: true } : {},
      });
    }

    function prepare(resume: boolean) {
      inspectFiles();
      click(resume ? upload : bind);
      enter('Support 23');
      if (resume) click(box);
      return previewFile(resume);
    }

    function applyFile(resume = true) {
      prepare(resume).flush({ data: verified(resume) });
      fixture.detectChanges();
      return apply();
    }

    for (const action of [bind, upload]) {
      it(
        'reopens Managed files and restores focus on Cancel for ' + (action === bind ? 'bind-file' : 'resume-upload'),
        fakeAsync(() => {
          inspectFiles();
          const button = click(action);
          const disclosure = button.closest('details')!;
          disclosure.open = false;
          click(cancel);
          expect(disclosure.open).toBeTrue();
          expect(document.activeElement).toBe(button);
        })
      );
    }

    it('returns focus to Refresh when the initiating file action disappears', fakeAsync(() => {
      inspectFiles();
      click(bind).remove();
      click(cancel);
      expect(document.activeElement).toBe(query('.card-body button'));
    }));

    it('returns focus to Refresh when the initiating action becomes disabled during review', fakeAsync(() => {
      inspectFiles();
      click(upload);
      fixture.componentRef.setInput('hasUnsavedChanges', true);
      fixture.detectChanges();
      click(cancel);
      expect(document.activeElement).toBe(query('.card-body button'));
    }));

    it('links disabled file and record actions to the dirty banner and preserves file context after edits clear', fakeAsync(() => {
      const data = files();
      data.availableActions.push('resume');
      fixture.componentRef.setInput('hasUnsavedChanges', true);
      inspectFiles(data);
      const warning = query('p[role=status].alert-warning');
      expect(warning.id).toBe('rb-fs-dirty-oid#1');
      const actions = [query(trigger), query(bind), query(upload)];
      const note = actions[0].nextElementSibling!;
      expect(note.textContent).toContain('figshare-admin-resume-file-note');
      expect(note.textContent).toContain('figshare-admin-repair-file-first');
      const descriptions = (button: HTMLButtonElement) =>
        button
          .getAttribute('aria-describedby')!
          .split(' ')
          .map(id => document.getElementById(id)?.textContent?.trim());
      for (const button of actions) {
        expect(button.disabled).toBeTrue();
        const context = button === actions[0] ? [note.textContent!.trim()] : [file.name, fileId];
        expect(descriptions(button)).toEqual([...context, 'figshare-admin-dirty']);
        button.click();
      }
      fixture.detectChanges();
      expect(query('.rb-fs-review')).toBeNull();
      expect(query('.card-body button').disabled).toBeFalse();
      fixture.componentRef.setInput('hasUnsavedChanges', false);
      fixture.detectChanges();
      expect(warning.isConnected).toBeFalse();
      expect(actions.every(button => !button.disabled)).toBeTrue();
      expect(descriptions(actions[0])).toEqual([note.textContent!.trim()]);
      for (const button of actions.slice(1)) expect(descriptions(button)).toEqual([file.name, fileId]);
    }));

    it('keeps the interrupted upload warning in Resume sync details and preview', fakeAsync(() => {
      const data = files();
      data.availableActions.push('resume');
      inspectFiles(data);
      click(trigger);
      const guidance = () => query('.rb-fs-review .rb-fs-impact').textContent;
      expect(guidance()).toContain('figshare-admin-review-resume-file');
      expect(guidance()).toContain('figshare-admin-review-file-choice');
      review();
      expect(query('.rb-fs-diff')).toBeTruthy();
      expect(guidance()).toContain('figshare-admin-review-resume-file');
      expect(guidance()).toContain('figshare-admin-review-file-choice');
    }));

    it('offers only each receipt’s listed actions and binds the selected file without exposing private evidence', fakeAsync(() => {
      const data = files();
      data.receipts.unshift({
        ...data.receipts[0],
        fileId: '91',
        receiptRef: 'q'.repeat(43),
        availableActions: ['resume-upload'],
      });
      inspectFiles(data);
      expect(query(bind).textContent).toContain('figshare-admin-action-resume-upload');
      const button = click('.rb-fs-item:nth-of-type(2) .btn-outline-secondary');
      expect(query('.rb-fs-review h3').textContent).toContain('figshare-admin-action-bind-file');
      expect(query('.rb-fs-review dl').textContent).toContain(fileId);
      expect(query('.rb-fs-review dl').textContent).toContain('2.3 MB (2,300,123 figshare-admin-bytes)');
      expect(query('.rb-fs-review input')).toBeNull();
      expectPrivate();
      click(cancel);
      expect(document.activeElement).toBe(button);
      click('.rb-fs-item:nth-of-type(2) .btn-outline-secondary');
      enter(' Support 23 ');
      previewFile(false).flush({ data: { ...verified(false), ...hidden } });
      fixture.detectChanges();
      const diff = query('.rb-fs-diff').textContent!;
      for (const value of [
        file.name,
        '2.3 MB (2,300,123 figshare-admin-bytes)',
        fileId,
        'figshare-admin-status-interrupted_upload',
        'figshare-admin-status-available',
        'figshare-admin-review-resumeApproved',
        'figshare-admin-no',
      ])
        expect(diff).toContain(value);
      for (const check of verified(false).checks) expect(content()).toContain('figshare-admin-check-' + check);
      expect(content()).not.toContain('uploader_stop_relies_on_confirmation');
      expectPrivate();
      apply().flush({ data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true } });
      flushMicrotasks();
      http.expectOne(url).flush({ data: inspection() });
      fixture.detectChanges();
      expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-bind-file');
    }));

    it('puts the actionable receipt before a healthy file and the secondary Resume sync control', fakeAsync(() => {
      const data = files();
      data.availableActions.push('resume');
      data.receipts.unshift({
        ...data.receipts[0],
        receiptRef: 's'.repeat(43),
        fileId: '81',
        name: 'healthy',
        state: 'available',
      });
      inspectFiles(data);
      const rows = fixture.nativeElement.querySelectorAll('.rb-fs-item') as NodeListOf<HTMLElement>;
      expect(rows[0].closest('details')?.open).toBeTrue();
      expect(rows[0].textContent).toContain(fileId);
      expect(rows[0].querySelector('.rb-admin-badge-warning')?.textContent).toContain(
        'figshare-admin-status-interrupted_upload'
      );
      expect(rows[0].querySelector('.fa-spin')).toBeNull();
      const buttons = rows[0].querySelectorAll('button');
      expect(buttons.length).toBe(2);
      expect(buttons[0].textContent).toContain('figshare-admin-action-bind-file');
      expect(buttons[1].textContent).toContain('figshare-admin-action-resume-upload');
      expect(rows[1].textContent).toContain('healthy');
      expect(rows[1].querySelector('button')).toBeNull();
      expect(rows[1].compareDocumentPosition(query(trigger)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(query(trigger).classList.contains('btn-outline-secondary')).toBeTrue();
      expect(content()).not.toContain('figshare-admin-block-interrupted-upload');
      expect(query(trigger).nextElementSibling?.textContent).toContain('figshare-admin-repair-file-first');
    }));

    for (const resume of [true, false]) {
      it(
        'labels the interrupted receipt during ' + (resume ? 'resume upload' : 'bind file'),
        fakeAsync(() => {
          inspectFiles();
          click(resume ? upload : bind);
          expect(query('.rb-fs-review dl').textContent).toContain('figshare-admin-status-interrupted_upload');
          expect(query('.rb-fs-review dl').textContent).not.toContain('figshare-admin-status-uploading');
        })
      );

      it(
        'explains inconclusive file evidence and shows the support reference for ' + (resume ? 'resume' : 'bind'),
        fakeAsync(() => {
          prepare(resume).flush(
            { errors: [{ code: 'evidence_unmet' }], meta: { correlationId: 'case-23' } },
            { status: 422, statusText: 'Unprocessable Entity' }
          );
          fixture.detectChanges();
          expect(query('[role=alert]').textContent).toContain('figshare-admin-error-file-evidence');
          expect(content()).toContain('case-23');
        })
      );
    }

    it('gives interrupted uploads a conditional choice and removes competing guidance during review and after success', fakeAsync(() => {
      const data = files();
      data.receipts[0].state = 'initialising';
      data.actionBlocks.relink = 'active_receipts_block_relink';
      inspectFiles(data);
      expect(query('.rb-fs-guidance').textContent).toContain('figshare-admin-upload-choice');
      expect(query('.rb-fs-item h3').textContent).toContain(file.name);
      expect(query('.rb-fs-item').querySelectorAll('.btn-outline-secondary').length).toBe(2);
      expect(query('.btn-primary, .btn-danger')).toBeNull();
      expect(content()).toContain('figshare-admin-action-relink');
      click(upload);
      expect(content()).not.toContain('figshare-admin-upload-choice');
      expect(content()).not.toContain('figshare-admin-action-relink');
      enter('Support 23');
      click(box);
      const preview = verified(true);
      preview.before.state = 'initialising';
      previewFile(true).flush({ data: preview });
      fixture.detectChanges();
      expect(content().match(/figshare-admin-next(?!-)/g)?.length).toBe(1);
      apply().flush({ data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true } });
      flushMicrotasks();
      http.expectOne(url).flush({ data });
      fixture.detectChanges();
      expect(query('.alert-success')).toBeTruthy();
      expect(content()).not.toContain('figshare-admin-action-relink');
    }));

    it('requires a fresh stopped-uploader confirmation for the exact file after Edit and shows approval separately from completion', fakeAsync(() => {
      inspectFiles();
      click(upload);
      enter('Support 23');
      expect(query('.form-check-label').textContent).toContain('Stopped uploader for ' + fileId + ' on 54');
      expect(query(box).matches(':checked')).toBeFalse();
      expect(query(primary).disabled).toBeTrue();
      click('.form-check-label');
      expect(query(primary).disabled).toBeFalse();
      previewFile(true).flush({ data: verified(true) });
      fixture.detectChanges();
      expect(content()).toContain('figshare-admin-warning-uploader_stop_relies_on_confirmation');
      expect(query('.rb-fs-diff').textContent).toContain('figshare-admin-yes');
      expect(query('.rb-fs-diff').textContent).not.toContain('figshare-admin-status-available');
      expectPrivate();
      click(edit);
      expect(query(box).matches(':checked')).toBeFalse();
      expect(query(primary).disabled).toBeTrue();
      expect(query('textarea').value).toBe('Support 23');
      click(box);
      fixture.componentRef.setInput('hasUnsavedChanges', true);
      fixture.detectChanges();
      expect(query(primary).disabled).toBeTrue();
    }));

    it('keeps the permissions prerequisite but recommends file repair when Resume sync is available', fakeAsync(() => {
      const data = files();
      data.summary.status = 'failed';
      data.history.workerObservation = {
        observedAt: instant,
        status: 'failed',
        waitingReason: null,
        errorCategory: 'permissions',
      };
      data.availableActions.push('resume');
      inspectFiles(data);
      const notice = query('.rb-fs-guidance').textContent;
      expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
      expect(notice).toContain('figshare-admin-guidance-permissions');
      expect(notice).toContain('figshare-admin-upload-choice');
      expect(notice).not.toContain('figshare-admin-guidance-resume');
    }));

    it('keeps a blocked upload expanded without recommending unavailable file actions', fakeAsync(() => {
      const data = files();
      data.summary.nextAction = 'inspect';
      data.availableActions = ['inspect', 'resume'];
      data.actionBlocks['bind-file'] = data.actionBlocks['resume-upload'] = 'file_identity_unknown';
      data.receipts[0] = {
        ...data.receipts[0],
        state: 'initialising',
        fileId: null,
        availableActions: [],
        actionBlocks: { 'bind-file': 'file_identity_unknown', 'resume-upload': 'file_identity_unknown' },
      };
      inspectFiles(data);
      const receipt = query('.rb-fs-item');
      expect(receipt.closest('details')?.open).toBeTrue();
      expect(receipt.textContent).toContain('figshare-admin-block-file-identity-unknown');
      expect(receipt.querySelector('button')).toBeNull();
      expect(content()).not.toContain('figshare-admin-upload-choice');
      click(trigger);
      expect(query('.rb-fs-review').textContent).toContain('figshare-admin-review-resume-file');
      expect(query('.rb-fs-review').textContent).not.toContain('figshare-admin-review-file-choice');
    }));

    it('explains missing identity, pending deletion and policy blocks even when another receipt is eligible', fakeAsync(() => {
      const data = files();
      for (const reason of [
        'file_identity_unknown',
        'pending_file_delete',
        'missing_sync_policy',
        'receipt_mismatch',
      ] as const) {
        data.receipts.push({
          ...data.receipts[0],
          name: null,
          receiptRef: reason.padEnd(43, 'r'),
          fileId: reason === 'file_identity_unknown' ? null : String(data.receipts.length),
          state: 'initialising',
          availableActions: [],
          actionBlocks: { 'bind-file': reason, 'resume-upload': reason },
        });
      }
      inspectFiles(data);
      expect(fixture.nativeElement.querySelectorAll('.rb-fs-item button').length).toBe(2);
      expect(query('.rb-fs-guidance').textContent).toContain('figshare-admin-upload-choice');
      for (const code of ['file-identity-unknown', 'pending-file-delete', 'missing-sync-policy', 'receipt-mismatch']) {
        expect(content()).toContain('figshare-admin-block-' + code);
      }
      expect(query('.rb-fs-item:nth-of-type(2) dd[id]').textContent).toContain('figshare-admin-file-id-unknown');
      expect(content()).not.toContain('null');
    }));

    it('withholds repairs for an invalid ID, unsupported receipt, lease or absent record permission', () => {
      const data = files();
      const receipt = data.receipts[0];
      for (const change of [
        { fileId: null },
        { fileId: '091' },
        { fileId: '9007199254740992' },
        { kind: 'link' },
        { state: 'deleting' },
        { state: 'removed' },
        { state: 'available' },
        { availableActions: [] },
      ] satisfies Partial<typeof receipt>[]) {
        expect(fileRepair(data, 'bind-file', { ...receipt, ...change }).hidden).toBeTrue();
      }
      data.summary.leaseActive = true;
      expect(fileRepair(data, 'resume-upload', receipt).hidden).toBeTrue();
      data.summary.leaseActive = false;
      data.availableActions = ['inspect'];
      expect(fileRepair(data, 'resume-upload', receipt).hidden).toBeTrue();
    });

    it('rejects a different file, article, work plan, missing checks or missing warning before Apply', () => {
      const data = files();
      const details = fileRepair(data, 'resume-upload', data.receipts[0]);
      const preview = verified(true);
      const args = { fileId, receiptRef };
      expect(details.validate(preview, args)).toBeTrue();
      expect(details.validate(preview, { ...args, receiptRef: 'q'.repeat(43) })).toBeFalse();
      for (const mismatch of [
        { target: { ...preview.target, articleId: '55' } },
        { before: { ...preview.before, fileId: '92' } },
        { before: { ...preview.before, state: 'initialising' as const } },
        { after: { ...preview.after, size: 4 } },
        { after: { ...preview.after, name: hidden.path } },
        { after: { ...preview.after, resumeApproved: false } },
        { after: { ...preview.after, syncRequested: 4 } },
        { checks: preview.checks.slice(0, -1) },
        { warnings: ['repair_possible'] },
        { work: { kind: 'none' as const, increment: 0 as const } },
      ])
        expect(details.validate({ ...preview, ...mismatch }, args)).toBeFalse();
    });

    for (const [code, key] of Object.entries({
      file_completed: 'file-completed',
      file_not_completed: 'file-not-completed',
      file_descriptor_mismatch: 'file-mismatch',
      file_id_mismatch: 'file-id-mismatch',
      receipt_mismatch: 'receipt-mismatch',
      file_identity_unknown: 'file-identity-unknown',
      pending_file_delete: 'pending-file-delete',
      missing_sync_policy: 'missing-sync-policy',
    })) {
      it(
        'explains a refused file preview without exposing provider details for ' + code,
        fakeAsync(() => {
          prepare(code !== 'file_not_completed').flush(
            { errors: [{ code, title: hidden.downloadUrl }], meta: { correlationId: 'case-23' } },
            { status: 422, statusText: 'Unprocessable Entity' }
          );
          fixture.detectChanges();
          expect(query('[role=alert]').textContent).toContain('figshare-admin-block-' + key);
          expect(document.activeElement).toBe(query('[role=alert]'));
          expectPrivate();
          http.expectNone(url + '/apply');
        })
      );
    }

    it('rebinds the same file to its fresh receipt reference and drops the draft on file drift', fakeAsync(() => {
      applyFile().flush({ data: { state: 'rejected', code: 'provider_unavailable' } });
      fixture.detectChanges();
      click('.card-body button');
      const data = files();
      data.snapshot = 'new-snapshot';
      data.receipts[0].receiptRef = 'n'.repeat(43);
      http.expectOne(url).flush({ data });
      fixture.detectChanges();
      expect(query(box).matches(':checked')).toBeFalse();
      click(box);
      click(primary);
      post('previews', {
        action: 'resume-upload',
        snapshot: data.snapshot,
        reason: 'Support 23',
        arguments: { receiptRef: data.receipts[0].receiptRef, fileId },
        acknowledgements: { uploaderStopped: true },
      }).flush({ data: verified(true) });
      fixture.detectChanges();
      apply().flush({ data: { state: 'rejected', code: 'provider_unavailable' } });
      fixture.detectChanges();
      click('.card-body button');
      const changed = files();
      changed.receipts[0].fileId = '42';
      http.expectOne(url).flush({ data: changed });
      fixture.detectChanges();
      expect(query('textarea')).toBeNull();
      expect(content()).toContain('review-target-changed');
    }));

    it('waits for an approved upload after Apply and on reopen, until repair is required again', fakeAsync(() => {
      applyFile().flush({ data: { state: 'applied', effect: 'sync_queued', correctionRef, refresh: true } });
      flushMicrotasks();
      const data = files();
      data.summary.status = 'queued';
      data.receipts[0].resumeApproved = true;
      data.actionBlocks.relink = 'active_receipts_block_relink';
      const wait = () => {
        http.expectOne(url).flush({ data });
        fixture.detectChanges();
        expect(query('.card-body > .rb-fs-guidance.alert-info').textContent).toContain('figshare-admin-upload-queued');
        expect(query('.rb-fs-guidance .fa-hourglass-half')).toBeTruthy();
        expect(content().match(/figshare-admin-upload-queued/g)?.length).toBe(1);
        expect(content()).not.toContain('figshare-admin-block-active-receipts-block-relink');
        expect(content()).not.toContain('figshare-admin-upload-choice');
        expect(query(bind)).toBeNull();
        expect(query(upload)).toBeNull();
      };
      wait();
      expect(query('.alert-success h3')).toBeTruthy();
      click('.card-header button');
      click('.card-header button');
      wait();
      expect(query('.alert-success')).toBeNull();
      click('.card-body button');
      const repair = files();
      repair.receipts[0].resumeApproved = true;
      repair.actionBlocks.relink = 'active_receipts_block_relink';
      http.expectOne(url).flush({ data: repair });
      fixture.detectChanges();
      expect(content()).not.toContain('figshare-admin-upload-queued');
      expect(query('.rb-fs-unavailable').textContent).toContain('figshare-admin-not-available');
      expect(query('.rb-fs-unavailable li').textContent).toMatch(/action-relink.*block-active-receipts-block-relink/s);
      expect(content()).toContain('figshare-admin-upload-choice');
      expect(query(bind)).toBeTruthy();
      expect(query(upload)).toBeTruthy();
    }));

    it('keeps genuine choices for a second receipt while the first is queued', fakeAsync(() => {
      const data = files();
      data.summary.status = 'queued';
      data.receipts.unshift({ ...data.receipts[0], resumeApproved: true, fileId: '91', receiptRef: 'q'.repeat(43) });
      inspectFiles(data);
      const rows = fixture.nativeElement.querySelectorAll('.rb-fs-item');
      expect(rows[0].textContent).toContain('upload-queued');
      expect(rows[0].querySelector('.fa-spin')).toBeTruthy();
      expect(rows[1].textContent).toContain('figshare-admin-status-interrupted_upload');
      expect(rows[0].querySelector('button')).toBeNull();
      expect(rows[1].textContent).toContain('upload-choice');
      expect(rows[1].querySelectorAll('button').length).toBe(2);
    }));

    it('retains inspection and reason when Apply refuses a pending deletion over HTTP 422', fakeAsync(() => {
      applyFile(false).flush(
        { errors: [{ code: 'pending_file_delete', title: hidden.path }], meta: { correlationId: 'case-23' } },
        { status: 422, statusText: 'Unprocessable Entity' }
      );
      flushMicrotasks();
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('figshare-admin-block-pending-file-delete');
      expect(content()).toContain('Reference case-23');
      expect(query('textarea').value).toBe('Support 23');
      expect(query('.rb-fs-diff')).toBeNull();
      expectPrivate();
      http.expectNone(url + '/outcome');
      http.expectNone(url + '/apply');
    }));

    it('checks a lost Apply by Outcome and reports a completed upload without replay', fakeAsync(() => {
      applyFile().error(new ProgressEvent('error'));
      flushMicrotasks();
      post('outcome', { previewId }).flush({ data: { state: 'rejected', code: 'file_completed' } });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('figshare-admin-block-file-completed');
      expect(content()).not.toContain('figshare-admin-review-revise');
      expect(query('.rb-fs-guidance')).toBeNull();
      expect(query(box).matches(':checked')).toBeFalse();
      expect(query(primary).disabled).toBeTrue();
      http.expectNone(url + '/apply');
    }));

    it('recovers a queued resume by Outcome after the receipt has disappeared from inspection', fakeAsync(() => {
      const write = applyFile();
      changeRecord('other');
      expect(write.cancelled).toBeTrue();
      changeRecord('oid#1');
      http.expectOne(portal + '/user/info').flush({ user: { username: 'Operator' } });
      fixture.detectChanges();
      flushMicrotasks();
      post('outcome', { previewId }).flush({
        data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true },
      });
      flushMicrotasks();
      http.expectOne(url).flush({ data: inspection() });
      fixture.detectChanges();
      expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-resume-upload');
      expect(query('details:last-child[open]')).toBeTruthy();
      http.expectNone(url + '/apply');
    }));
  });

  describe('article binding', () => {
    const change = '.card-body > button.btn-danger';
    const article = 'input[id^=rb-fs-articleId]';
    const owner = 'input[id^=rb-fs-ownerId]';
    const box = 'input[id^=changeBinding]';
    const danger = '.actions .btn-danger';
    const argumentsForChange = { articleId: '55', ownerId: '202' };

    function binding(action: 'link' | 'relink', required = true) {
      const data = inspection();
      Object.assign(data.summary, { blockingReason: null, nextAction: action, ownerIdRequiredForLink: required });
      if (action === 'relink')
        Object.assign(data.summary, { articleId: '51', ownerId: '101', publication: 'private', embargoed: false });
      data.actionBlocks[action] = null;
      data.availableActions = ['inspect', action];
      return data;
    }

    function inspectBinding(data: FigshareInspection) {
      click('button');
      http.expectOne(url).flush({ data });
      fixture.detectChanges();
    }

    function fill(selector: string, value: string) {
      const field = query(selector);
      field.value = value;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      return field;
    }

    function proposeChange(data = binding('relink')) {
      inspectBinding(data);
      click(change);
      fill(article, '55');
      fill(owner, '202');
      click(box);
      enter('Support 23');
    }

    function previewChange() {
      click(primary);
      return post('previews', {
        action: 'relink',
        snapshot: 'private-snapshot',
        reason: 'Support 23',
        arguments: argumentsForChange,
        acknowledgements: { changeBinding: true },
      });
    }

    function verified(action: 'link' | 'relink', increment: 0 | 1): FigsharePreview {
      const { articleId, ownerId, publication, embargoed, status } = binding(action).summary;
      return {
        action,
        previewId,
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        actor: 'Operator',
        target: { articleId, oid: 'oid#1', title: 'Saved record' },
        before: { articleId, ownerId, publication, embargoed, status, observeRequested: 3, syncRequested: 4 },
        after: {
          ...argumentsForChange,
          publication: 'published',
          embargoed: true,
          status: 'synced',
          observeRequested: 3 + increment,
          syncRequested: 4,
        },
        checks: ['record_access', 'account_verified', 'target_verified', 'binding_exclusive'],
        warnings: action === 'link' ? ['binding_observation_only'] : ['binding_replaced', 'binding_observation_only'],
        work: { kind: 'observe', increment },
        nextStep: 'await_worker',
      };
    }

    it('validates canonical IDs as strings with separate article and account limits and trims only on blur', fakeAsync(() => {
      inspectBinding(binding('link'));
      click(trigger);
      enter('Support 23');
      expect(query(box)).toBeNull();
      expect(query('.binding [role=alert]')).toBeNull();
      expect(content()).toContain('figshare-admin-binding-help-ownerId');
      expect(content()).not.toContain('figshare-admin-review-pause');
      for (const key of [article, owner]) {
        expect(query(key).getAttribute('inputmode')).toBe('numeric');
        expect(query(key).getAttribute('type')).toBe('text');
        expect(query(key).getAttribute('autocomplete')).toBe('off');
        fill(key, '1');
      }
      for (const key of [article, owner]) {
        for (const invalid of ['', '0', '055', '+55', '-1', '5.1', '5e2', '1 2', '５', '1'.repeat(21)]) {
          expect(fill(key, invalid).getAttribute('aria-invalid')).toBe('true');
          expect(query(primary).disabled).toBeTrue();
        }
        expect(fill(key, ' 55 ').getAttribute('aria-invalid')).toBe('true');
        query(key).dispatchEvent(new Event('blur'));
        fixture.detectChanges();
        expect(query(key).value).toBe('55');
        expect(query(primary).disabled).toBeFalse();
      }
      fill(article, '9007199254740992');
      expect(content()).toContain('figshare-admin-binding-invalid-article');
      expect(query(primary).disabled).toBeTrue();
      fill(article, '9007199254740991');
      fill(owner, '9'.repeat(20));
      click(primary);
      post('previews', {
        action: 'link',
        snapshot: 'private-snapshot',
        reason: 'Support 23',
        arguments: { articleId: '9007199254740991', ownerId: '9'.repeat(20) },
        acknowledgements: {},
      }).flush({ errors: [{ code: 'owner_mismatch' }] }, { status: 422, statusText: 'Refused' });
    }));

    it('omits an unnecessary owner, shows verified ownership and uses primary Apply for observation only', fakeAsync(() => {
      inspectBinding(binding('link', false));
      click(trigger);
      expect(query(owner)).toBeNull();
      expect(query(box)).toBeNull();
      expect(content()).toContain('figshare-admin-binding-owner-check');
      expect(query('[id^=rb-fs-missing]').textContent?.trim()).toBe(
        'To preview, provide a valid article ID and a reason.'
      );
      fill(article, '55');
      enter('Support 23');
      click(primary);
      post('previews', {
        action: 'link',
        snapshot: 'private-snapshot',
        reason: 'Support 23',
        arguments: { articleId: '55' },
        acknowledgements: {},
      }).flush({ data: verified('link', 1) });
      fixture.detectChanges();
      expect(query('.rb-fs-diff').textContent).toMatch(
        /articleId.*none.*55.*ownerId.*none.*202.*embargoed.*unknown.*yes.*observeRequested.*3.*4/s
      );
      expect(query('.rb-fs-diff').textContent).toContain('figshare-admin-review-worker-check');
      expect(query('.rb-fs-diff').textContent).not.toContain('figshare-admin-status-synced');
      expect(content()).toContain('figshare-admin-binding-observe');
      expect(content()).toContain('figshare-admin-warning-binding_observation_only');
      expect(query(danger)).toBeNull();
      apply().flush({ data: { state: 'applied', effect: 'article_bound', correctionRef, refresh: true } });
      flushMicrotasks();
      http.expectOne(url).flush({ data: binding('relink') });
      fixture.detectChanges();
      expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-link');
    }));

    for (const action of ['link', 'relink'] as const) {
      it(
        'explains continued curation beside the ' + action + ' preview warnings',
        fakeAsync(() => {
          const data = binding(action);
          Object.assign(data.summary, {
            status: 'waiting',
            blockingReason: 'curation',
            publication: 'pending',
            nextAction: 'inspect',
          });
          data.history.workerObservation = {
            status: 'waiting',
            waitingReason: 'curation',
            observedAt: instant,
            errorCategory: null,
          };
          inspectBinding(data);
          expect(query('.rb-fs-guidance').textContent).toContain('figshare-admin-block-curation-article');
          click(action === 'relink' ? '.card-body > button.btn-outline-danger' : trigger);
          fill(article, '55');
          fill(owner, '202');
          if (action === 'relink') click(box);
          enter('Support 23');
          click(primary);
          const preview = verified(action, 1);
          Object.assign(preview.before, { status: 'waiting', publication: 'pending' });
          post('previews', {
            action,
            snapshot: 'private-snapshot',
            reason: 'Support 23',
            arguments: argumentsForChange,
            acknowledgements: action === 'relink' ? { changeBinding: true } : {},
          }).flush({ data: preview });
          fixture.detectChanges();
          const warning = query('.rb-fs-review .alert-warning').textContent;
          expect(warning).toContain('figshare-admin-warning-binding_observation_only');
          expect(warning).toContain(
            action === 'relink' ? 'Still curating 51, check 55' : 'Still curating the submission, check 55'
          );
        })
      );
    }

    it('marks Synced as changed to a worker check even when both raw relink statuses are synced', fakeAsync(() => {
      const data = binding('relink');
      data.summary.status = 'synced';
      proposeChange(data);
      const preview = verified('relink', 0);
      preview.before.status = 'synced';
      previewChange().flush({ data: preview });
      fixture.detectChanges();
      const status = Array.from(query('.rb-fs-diff').querySelectorAll<HTMLTableRowElement>('tbody tr')).find(row =>
        row.querySelector('th')?.textContent?.includes('figshare-admin-review-status')
      )!;
      expect(status.classList.contains('unchanged')).toBeFalse();
      expect(status.querySelector('td')?.textContent).toContain('figshare-admin-status-synced');
      expect(status.querySelector('td.changed')?.textContent).toContain('figshare-admin-review-worker-check');
      expect(status.querySelector('td.changed .visually-hidden')?.textContent).toContain(
        'figshare-admin-review-changed'
      );
    }));

    it('compares owners, rejects the same article and requires fresh acknowledgement after changes or Edit', fakeAsync(() => {
      inspectBinding(binding('relink'));
      click(change);
      expect(document.getElementById(query(box).getAttribute('aria-describedby')!)?.textContent).toContain(
        'figshare-admin-binding-enable'
      );
      expect(document.getElementById(query(primary).getAttribute('aria-describedby')!)?.textContent).toContain(
        'To preview, provide a valid article ID, a valid owner account ID, the required confirmations, and a reason.'
      );
      expect(query('.rb-fs-review').querySelectorAll('.alert-warning').length).toBe(1);
      expect(query('.rb-fs-review .rb-fs-impact + .alert-warning').textContent).toContain(
        'figshare-admin-review-pause'
      );
      expect(query('.binding.compare').textContent).toMatch(/binding-current.*51.*101.*binding-proposed/s);
      const checked = () => (fixture.nativeElement.querySelector(box) as HTMLInputElement).checked;
      enter('Support 23');
      fill(article, '51');
      fill(owner, '202');
      expect(content()).toContain('figshare-admin-error-same-article');
      expect(query(article).classList.contains('is-invalid')).toBeTrue();
      expect(query('.binding .invalid-feedback[role=alert] .fa-exclamation-triangle')).toBeTruthy();
      expect(content()).not.toContain('figshare-admin-binding-help-articleId');
      expect(query(box).disabled).toBeTrue();
      fill(article, '55');
      expect(content()).toContain('Replace 51 with 55');
      for (const key of [article, owner]) {
        expect(checked()).toBeFalse();
        expect(query(primary).disabled).toBeTrue();
        click(box);
        expect(query(primary).disabled).toBeFalse();
        const old = query(key).value;
        fill(key, '33');
        expect(checked()).toBeFalse();
        fill(key, old);
      }
      click(box);
      previewChange().flush({ data: verified('relink', 0) });
      fixture.detectChanges();
      expect(query('.rb-fs-diff').textContent).toMatch(
        /51.*55.*101.*202.*publication-private.*publication-published.*embargoed.*no.*yes.*status-repair_required.*review-worker-check.*observeRequested.*3.*3/s
      );
      expect(content()).toContain('figshare-admin-binding-already-queued');
      expect(content()).toContain('figshare-admin-warning-binding_replaced');
      expect(content()).not.toContain('Still curating');
      expect(query(danger)).toBeTruthy();
      click(edit);
      expect(checked()).toBeFalse();
      expect(query(primary).disabled).toBeTrue();
      expect(query(owner).value).toBe('202');
      expect(query(article).value).toBe('55');
    }));

    it('recovers lost relink Apply once and refreshes the new binding and history', fakeAsync(() => {
      proposeChange();
      previewChange().flush({ data: verified('relink', 1) });
      fixture.detectChanges();
      click(danger);
      post('apply', { previewId }).error(new ProgressEvent('error'));
      flushMicrotasks();
      post('outcome', { previewId }).flush({
        data: { state: 'applied', effect: 'article_bound', correctionRef, refresh: true },
      });
      flushMicrotasks();
      const updated = binding('relink');
      Object.assign(updated.summary, argumentsForChange);
      updated.history.corrections.push({
        action: 'relink',
        actor: 'Operator',
        at: instant,
        reason: 'Support 23',
        result: 'article_bound',
        legacy: false,
        correctionRef,
      });
      http.expectOne(url).flush({ data: updated });
      fixture.detectChanges();
      expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-relink');
      expect(query('details:last-child[open]').textContent).toContain('Support 23');
      expect(content()).toContain('202');
      http.expectNone(url + '/apply');
    }));

    it('rejects changed articles, owner drift, incomplete checks, missing warnings and unexpected work', () => {
      const details = articleBinding(binding('relink'), 'relink');
      const preview = verified('relink', 1);
      const { before, after } = preview;
      for (const mismatch of [
        { before: { ...before, articleId: '90' } },
        { before: { ...before, ownerId: '202' } },
        { after: { ...after, articleId: '90' } },
        { after: { ...after, ownerId: '101' } },
        { after: { ...after, syncRequested: 5 } },
        { after: { ...after, observeRequested: 3 } },
        { after: { ...after, embargoed: null } },
        { checks: ['record_access'] },
        { warnings: ['binding_replaced'] },
        { work: { kind: 'sync' as const, increment: 1 as const } },
      ])
        expect(details.validate({ ...preview, ...mismatch }, argumentsForChange)).toBeFalse();
    });

    function expectBindingAlert(key: string) {
      fixture.detectChanges();
      const alert = query('[role=alert]');
      expect(document.activeElement).toBe(alert);
      expect(alert.textContent).toContain('figshare-admin-' + key);
      expect(content()).not.toContain('private record');
    }

    for (const [status, code, key] of [
      [422, 'duplicate_binding', 'block-duplicate-binding'],
      [422, 'owner_mismatch', 'error-owner-account'],
      [422, 'owner_id_required', 'block-owner-required'],
      [422, 'same_article', 'error-same-article'],
      [422, 'unresolved_create', 'block-unresolved-create'],
      [422, 'uncertain_publication', 'block-uncertain-publication'],
      [422, 'pending_metadata', 'block-pending-metadata'],
      [422, 'active_receipts_block_relink', 'block-active-receipts-block-relink'],
      [422, 'account_mismatch', 'block-account-mismatch'],
      [422, 'evidence_unmet', 'binding-repair'],
      [422, 'article_inaccessible', 'binding-inaccessible'],
      [503, 'service_unavailable', 'binding-unavailable'],
    ] as const) {
      it(
        'explains a binding preview refusal without revealing other records for ' + code,
        fakeAsync(() => {
          proposeChange();
          previewChange().flush({ errors: [{ code, title: 'private record' }] }, { status, statusText: 'Refused' });
          expectBindingAlert(key);
          http.expectNone(url + '/apply');
        })
      );
    }

    it('maps fallback binding codes outside the controller refusal contract', () => {
      for (const [code, key] of [
        ['author_user_id', 'error-owner-account'],
        ['uncertain_legacy_create', 'block-uncertain-legacy-create'],
        ['invalid_article_id', 'binding-repair'],
      ])
        expect(figshareAdminError(null, code, 'relink').key).toBe('figshare-admin-' + key);
    });

    function applyChange() {
      proposeChange();
      previewChange().flush({ data: verified('relink', 1) });
      fixture.detectChanges();
      click(danger);
      return post('apply', { previewId });
    }

    function expectRejectedChange(key: string) {
      flushMicrotasks();
      expectBindingAlert(key);
      expect(content()).toContain('Saved record');
      expect(query('details:last-child')).toBeTruthy();
      expect(query(article).value).toBe('55');
      expect(query(owner).value).toBe('202');
      expect(query('textarea').value).toBe('Support 23');
      expect(query(box).matches(':checked')).toBeFalse();
      expect(query(danger)).toBeNull();
      expect(query('[role=alert] strong').textContent).toContain('figshare-admin-review-refused');
      expect(query('[role=alert]').textContent).toMatch(new RegExp('review-refused.*' + key + '.*review-revise', 's'));
      expect(query('[role=alert]').nextElementSibling).toBe(query('.card-body button'));
      expect(fixture.nativeElement.querySelectorAll('.fa-refresh').length).toBe(1);
      http.expectNone(url + '/apply');
      http.expectNone(url + '/outcome');
    }

    it('associates a refused owner check and re-previews the edited draft only against the refreshed snapshot', fakeAsync(() => {
      applyChange().flush({ errors: [{ code: 'owner_mismatch' }] }, { status: 422, statusText: 'Refused' });
      expectRejectedChange('error-owner-account');
      expect(query(owner).getAttribute('aria-invalid')).toBe('true');
      const help = document.getElementById(query(owner).getAttribute('aria-describedby')!)!;
      expect(help.textContent).toContain('figshare-admin-error-owner-account');
      expect(help.textContent).not.toContain('figshare-admin-binding-help-ownerId');
      expect(help.querySelector('.invalid-feedback .fa-exclamation-triangle')).toBeTruthy();
      expect(query(owner).classList.contains('is-invalid')).toBeTrue();
      expect(query('[role=alert]').textContent).toContain('review-revise-field figshare-admin-argument-ownerId');
      expect(fixture.nativeElement.querySelectorAll('[role=alert]').length).toBe(1);
      fill(owner, '303');
      expect(query(owner).getAttribute('aria-invalid')).toBe('false');
      expect(query(owner).classList.contains('is-invalid')).toBeFalse();
      expect(help.textContent).toContain('figshare-admin-binding-help-ownerId');
      expect(query(box).disabled).toBeTrue();
      click(primary);
      http.expectNone(url + '/previews');
      click('.card-body button');
      http.expectOne(url).error(new ProgressEvent('error'));
      fixture.detectChanges();
      expect(query(primary).disabled).toBeTrue();
      expect(query('[role=alert]').textContent).toContain('error-owner-account');
      click('.card-body button');
      const snapshot = 'after-lease';
      http.expectOne(url).flush({ data: { ...binding('relink'), snapshot } });
      fixture.detectChanges();
      expect(query('textarea').value).toBe('Support 23');
      expect(query(owner).value).toBe('303');
      expect(query(box).matches(':checked')).toBeFalse();
      expect(query(primary).disabled).toBeTrue();
      click(box);
      click(primary);
      const retry = post('previews', {
        action: 'relink',
        snapshot,
        reason: 'Support 23',
        arguments: { articleId: '55', ownerId: '303' },
        acknowledgements: { changeBinding: true },
      });
      const preview = verified('relink', 1);
      preview.after.ownerId = '303';
      preview.previewId = 'x'.repeat(43);
      retry.flush({ data: preview });
      fixture.detectChanges();
      expect(query('[role=alert]')).toBeNull();
      expect(query('.rb-fs-diff').textContent).toContain('303');
      expect(query(danger)).toBeTruthy();
      click(edit);
    }));

    it('clears a server refusal on a fresh inspection and accepts the same owner for rechecking', fakeAsync(() => {
      applyChange().flush({ errors: [{ code: 'owner_mismatch' }] }, { status: 422, statusText: 'Refused' });
      expectRejectedChange('error-owner-account');
      click('.card-body button');
      http.expectOne(url).error(new ProgressEvent('error'));
      fixture.detectChanges();
      expect(query(owner).getAttribute('aria-invalid')).toBe('true');
      click('.card-body button');
      http.expectOne(url).flush({ data: { ...binding('relink'), snapshot: 'fresh' } });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('review-retry-field figshare-admin-argument-ownerId');
      expect(query(owner).value).toBe('202');
      expect(query(owner).getAttribute('aria-invalid')).toBe('false');
      expect(query('.binding .invalid-feedback')).toBeNull();
      expect(query(box).disabled).toBeFalse();
      expect(query(box).matches(':checked')).toBeFalse();
      click(box);
      click(primary);
      post('previews', {
        action: 'relink',
        snapshot: 'fresh',
        reason: 'Support 23',
        arguments: argumentsForChange,
        acknowledgements: { changeBinding: true },
      }).flush({ data: verified('relink', 1) });
      fixture.detectChanges();
      expect(query('.rb-fs-diff')).toBeTruthy();
      click(edit);
    }));

    it('clears an article refusal on retyping the same value, but not on blur alone', fakeAsync(() => {
      proposeChange();
      previewChange().flush({ errors: [{ code: 'duplicate_binding' }] }, { status: 422, statusText: 'Refused' });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('review-change-field figshare-admin-argument-articleId');
      query(article).dispatchEvent(new Event('blur'));
      fixture.detectChanges();
      expect(query(article).getAttribute('aria-invalid')).toBe('true');
      fill(article, '55');
      expect(query(article).getAttribute('aria-invalid')).toBe('false');
      expect(query('[role=alert]')).toBeNull();
      expect(query('.binding .invalid-feedback')).toBeNull();
      expect(query(box).matches(':checked')).toBeFalse();
      click(box);
      expect(query(primary).disabled).toBeFalse();
    }));

    it('requires a fresh selection when inspection returns a different bound article', fakeAsync(() => {
      applyChange().flush({ errors: [{ code: 'duplicate_binding' }] }, { status: 422, statusText: 'Refused' });
      fixture.detectChanges();
      expect(query(article).getAttribute('aria-invalid')).toBe('true');
      expect(query('[role=alert]').textContent).toContain('review-revise-field figshare-admin-argument-articleId');
      click('.card-body button');
      const data = binding('relink');
      data.summary.articleId = '66';
      http.expectOne(url).flush({ data });
      fixture.detectChanges();
      expect(query('[role=alert]').textContent).toContain('review-target-changed');
      expect(query('textarea')).toBeNull();
      click(change);
      expect(query('textarea').value).toBe('');
      expect(query(article).value).toBe('');
    }));

    it('shows a duplicate binding refused by Apply over HTTP 422 without an outcome lookup', fakeAsync(() => {
      applyChange().flush(
        { errors: [{ code: 'duplicate_binding', title: 'private record' }], meta: { correlationId: 'case-23' } },
        { status: 422, statusText: 'Unprocessable Entity' }
      );
      expectRejectedChange('block-duplicate-binding');
      expect(query('[role=alert]').textContent).toContain('Reference case-23');
    }));

    it('checks the same preview after a lost Apply and shows the rejected owner check without replay', fakeAsync(() => {
      applyChange().error(new ProgressEvent('error'));
      flushMicrotasks();
      post('outcome', { previewId }).flush({ data: { state: 'rejected', code: 'owner_mismatch' } });
      expectRejectedChange('error-owner-account');
    }));

    it('checks the outcome of an ambiguous HTTP 503 Apply before reporting a rejected binding', fakeAsync(() => {
      applyChange().flush(
        { errors: [{ code: 'service_unavailable', title: 'private record' }] },
        { status: 503, statusText: 'Service Unavailable' }
      );
      flushMicrotasks();
      post('outcome', { previewId }).flush({ data: { state: 'rejected', code: 'service_unavailable' } });
      expectRejectedChange('binding-unavailable');
    }));

    it('withholds a damaged historical binding and explains the repair even if the action is listed', fakeAsync(() => {
      const data = binding('link');
      data.summary.blockingReason = data.actionBlocks.link = 'evidence_unmet';
      inspectBinding(data);
      expect(content()).toContain('figshare-admin-binding-repair');
      expect(query(trigger)).toBeNull();
    }));
  });

  const settlementAction = 'confirm-metadata-settlement';
  const settlementButton = '.card-body > button.btn-danger';
  const workerBox = 'input[id^=workerStopped]';
  const providerBox = 'input[id^=providerConfirmed]';
  const settle = '.actions .btn-danger';

  function interruptedUpdate() {
    const data = inspection();
    Object.assign(data.summary, {
      articleId: '7722',
      blockingReason: 'pending_metadata',
      nextAction: settlementAction,
    });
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
      action: settlementAction,
      actor: 'Operator',
      target: data.summary,
      previewId,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      checks: ['record_access', 'sync_policy', 'account_verified', 'metadata_matched'],
      warnings: ['settlement_relies_on_confirmation', 'repair_possible'],
      before: { status: data.summary.status, syncRequested: 4, metadata: data.metadata },
      after: { status: 'queued', syncRequested: 5, metadata: null },
      work: { kind: 'sync', increment: 1 },
      nextStep: 'await_worker',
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
    return post('previews', {
      action: settlementAction,
      reason: 'Support 23',
      snapshot: 'private-snapshot',
      arguments: {},
      acknowledgements: { workerStopped: true, providerConfirmed: true },
    });
  }

  it('keeps transport advice and prioritises pending metadata over an available Resume sync', fakeAsync(() => {
    const data = interruptedUpdate();
    data.summary.status = 'failed';
    data.history.workerObservation = {
      observedAt: instant,
      status: 'failed',
      waitingReason: null,
      errorCategory: 'transport',
    };
    inspectUpdate(data);
    const notice = query('.rb-fs-guidance').textContent;
    expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
    expect(notice).toContain('figshare-admin-guidance-http');
    expect(notice).toContain('figshare-admin-action-confirm-metadata-settlement');
    expect(notice).not.toContain('figshare-admin-guidance-resume');
  }));

  it('separates settlement from Resume and requires both fresh confirmations and a provider reference', fakeAsync(() => {
    inspectUpdate();
    expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
    expect(query(trigger).matches('.btn-outline-secondary')).toBeTrue();
    expect(query(settlementButton).textContent).toContain('figshare-admin-action-confirm-metadata-settlement');
    const facts = query('details[open] .rb-fs-facts');
    expect(content().match(/7722/g)?.length).toBe(1);
    expect(facts.textContent).toMatch(/metadata-started.*generation.*2.*lease-inactive/s);
    const time = facts.querySelector('time')!;
    expect(time.dateTime).toBe(instant);
    expect(time.textContent).toMatch(/\d\d:\d\d \S+/);
    click(trigger);
    expect(query(acknowledgement)).toBeNull();
    expect(content()).toContain('figshare-admin-impact-resume');
    click(cancel);
    click(settlementButton);
    expect(query('.rb-fs-review .rb-fs-facts').textContent).toMatch(
      /7722.*metadata-started.*generation.*2.*lease-inactive/s
    );
    expect(query('.rb-fs-review .rb-fs-impact').textContent).toContain('impact-confirm-metadata-settlement');
    expect(query('.rb-fs-review').textContent).toMatch(
      /review-pause.*ack-workerStopped.*Provider confirmed article 7722/s
    );
    expect(query('.form-label').textContent).toContain('figshare-admin-settlement-reference');
    expect(content()).toContain('figshare-admin-review-privacy');
    const boxes = () =>
      Array.from(
        fixture.nativeElement.querySelectorAll(acknowledgement) as NodeListOf<HTMLInputElement>,
        input => input.checked
      );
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
    expect(
      Array.from(query('.rb-fs-review').querySelectorAll('dt'), term => term.textContent?.trim()).filter(
        term => term === 'figshare-admin-article'
      ).length
    ).toBe(1);
    expect(query('.rb-fs-diff').textContent).toMatch(
      /pendingMetadata.*review-active.*review-cleared.*syncRequested.*4.*5/s
    );
    for (const key of [
      'check-metadata_matched',
      'warning-settlement_relies_on_confirmation',
      'review-work-comparison',
      'step-await_worker',
    ])
      expect(content()).toContain('figshare-admin-' + key);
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
    post('outcome', { previewId }).flush({
      data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true },
    });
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
    Object.assign(data.summary, {
      leaseActive: true,
      leaseUntil: instant,
      blockingReason: 'lease_active',
      nextAction: 'inspect',
    });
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
      { target: { ...target, articleId: '88' } },
      { after: { ...after, metadata: before.metadata } },
      { after: { ...after, syncRequested: 6 } },
      { work: { kind: 'none', increment: 0 } },
    ] as const)
      expect(details.validate({ ...preview, ...change })).toBeFalse();
  });

  for (const [status, code, key] of [
    [409, 'lease_active', 'block-lease-active'],
    [409, 'stale_snapshot', 'error-stale'],
    [422, 'metadata_mismatch', 'block-metadata-mismatch'],
    [422, 'pending_metadata', 'block-pending-metadata'],
    [422, 'missing_sync_policy', 'block-missing-sync-policy'],
    [422, 'account_mismatch', 'block-account-mismatch'],
    [422, 'owner_mismatch', 'block-owner-mismatch'],
    [422, 'evidence_unmet', 'error-evidence-unmet'],
    [429, 'rate_limited', 'error-rate-limited'],
    [503, 'configuration_unavailable', 'block-config-unavailable'],
    [503, 'provider_unavailable', 'error-provider-unavailable'],
  ] as const) {
    it(
      'explains a settlement refusal at preview and outcome for ' + code,
      fakeAsync(() => {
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
        expect(!!query(trigger)).toBe(status !== 409);
        if (status !== 409) expect(query(trigger).hidden).toBeTrue();
        expect(query(settle)).toBeNull();
      })
    );
  }

  const returnButton = '.card-body > button.btn-danger';
  const confirmReturn = '.actions .btn-danger';
  const acknowledgement = '.rb-fs-review input[type=checkbox]';
  const returnAction = 'confirm-publication-return';

  function publication(rejected = false) {
    const data = inspection();
    Object.assign(data.summary, {
      articleId: '7722',
      blockingReason: 'uncertain_publication',
      nextAction: returnAction,
    });
    data.publish = {
      generation: 19,
      submittedAt: instant,
      previousVersion: 3,
      observedVersion: null,
      outcome: rejected ? 'rejected' : 'uncertain',
      confirmationRequired: !rejected,
    };
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.actionBlocks[returnAction] = null;
    data.availableActions = ['inspect', 'resume', returnAction];
    return data;
  }

  for (const [outcome, state, label] of [
    ['rejected', 'pending', 'rejected'],
    ['submitted', 'pending', 'pending'],
    ['rejected', 'private', 'private'],
  ] as const) {
    it(
      'labels a ' + state + ' publication with a ' + outcome + ' outcome in the summary',
      fakeAsync(() => {
        const data = publication(outcome === 'rejected');
        data.summary.status = 'waiting';
        data.summary.publication = state;
        data.publish!.outcome = outcome;
        if (outcome === 'submitted') data.summary.blockingReason = 'curation';
        click('button');
        http.expectOne(url).flush({ data });
        fixture.detectChanges();
        expect(query('.card-body > .rb-fs-facts').textContent).toContain('figshare-admin-publication-' + label);
      })
    );
  }

  it('keeps the Waiting badge without a decision cue for an uncertain publication', fakeAsync(() => {
    const data = publication();
    data.summary.status = 'waiting';
    data.summary.publication = 'pending';
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query('.card-header').textContent).toContain('figshare-admin-status-waiting');
    expect(query('.card-header').textContent).not.toContain('figshare-admin-decision-needed');
  }));

  for (const waitingReason of ['curation', 'publication_confirmation', 'review'] as const) {
    it(
      'distinguishes a retained rejection from a current ' + waitingReason + ' wait',
      fakeAsync(() => {
        const data = publication(true);
        data.summary.status = 'waiting';
        data.summary.publication = 'pending';
        data.history.workerObservation = { status: 'waiting', waitingReason, observedAt: instant, errorCategory: null };
        click('button');
        http.expectOne(url).flush({ data });
        fixture.detectChanges();

        const curating = waitingReason === 'curation';
        expect(query('.card-header rb-figshare-admin-status-badge').textContent).toContain(
          'figshare-admin-status-waiting'
        );
        expect(query('.card-header').textContent.includes('figshare-admin-decision-needed')).toBe(!curating);
        expect(query('.card-body > .rb-fs-facts').textContent).toContain(
          curating ? 'figshare-admin-publication-pending' : 'figshare-admin-publication-rejected'
        );
        expect(query('.rb-fs-guidance').textContent).toContain(
          curating ? 'figshare-admin-block-curation-article' : 'figshare-admin-block-rejected'
        );
        expect(!!query(returnButton)).toBe(!curating);
        expect(query('details .rb-fs-facts').textContent).toContain('figshare-admin-publish-rejected');
      })
    );
  }

  it('keeps the curator warning and waits after Resume and on reopen until publication needs repair again', fakeAsync(() => {
    const data = publication();
    data.summary.nextAction = 'resume';
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query(trigger).classList.contains('btn-primary')).toBeTrue();
    click(trigger);
    enter('Support 23');
    const before = {
      status: 'repair_required',
      syncRequested: 3,
      pendingCreation: false,
      pendingPublication: true,
      pendingMetadata: false,
      fileReceipts: 0,
    };
    requestPreview().flush({
      data: {
        previewId,
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        action: 'resume',
        target: data.summary,
        actor: 'Operator',
        before,
        after: { ...before, status: 'queued', syncRequested: 4 },
        checks: ['record_access'],
        warnings: ['evidence_retained'],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      },
    });
    fixture.detectChanges();
    apply().flush({ data: { state: 'applied', effect: 'sync_queued', correctionRef, refresh: true } });
    flushMicrotasks();
    const wait = () => {
      http.expectOne(url).flush({ data: { ...data, summary: { ...data.summary, status: 'queued' } } });
      fixture.detectChanges();
      const guidance = query('.rb-fs-guidance.alert-warning');
      expect(guidance.textContent).toContain('figshare-admin-condition-uncertain_publication');
      expect(guidance.textContent).toContain('figshare-admin-block-publication-queued');
      expect(guidance.textContent).toContain('figshare-admin-upload-queued');
      expect(guidance.textContent).not.toContain('figshare-admin-block-uncertain-publication');
      expect(guidance.textContent).not.toContain('figshare-admin-next');
      expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
      expect(query(trigger).disabled).toBeFalse();
      expect(query(trigger).classList.contains('btn-outline-secondary')).toBeTrue();
      expect(query('.card-body > .btn-primary, .card-body > .btn-danger')).toBeNull();
    };
    wait();
    expect(query('.alert-success h3')).toBeTruthy();
    click('.card-header button');
    click('.card-header button');
    wait();
    expect(query('.alert-success')).toBeNull();
    click('.card-body button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query('.rb-fs-guidance').textContent).toContain('figshare-admin-block-uncertain-publication');
    expect(query('.rb-fs-guidance').textContent).toContain('figshare-admin-next');
    expect(content()).not.toContain('figshare-admin-upload-queued');
    expect(query(trigger).classList.contains('btn-primary')).toBeTrue();
  }));

  it('keeps the return suggestion for a rejected publication even if sync is queued', fakeAsync(() => {
    const data = publication(true);
    data.summary.status = 'queued';
    click('button');
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query(returnButton)).toBeTruthy();
    expect(query('.rb-fs-guidance').textContent).toContain('figshare-admin-block-rejected-queued');
    expect(content()).not.toContain('figshare-admin-upload-queued');
  }));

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
      action: returnAction,
      actor: 'Operator',
      target: data.summary,
      previewId,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      checks: ['record_access', 'account_verified', 'article_verified', 'no_newer_version', 'curation_unlocked'],
      warnings: data.publish?.confirmationRequired ? ['return_relies_on_confirmation'] : [],
      before: { ...state, publish: data.publish },
      after: { ...state, publish: null },
      work: { kind: 'none', increment: 0 },
      nextStep: 'resume_separately',
    };
  }

  function previewReturn(rejected = false) {
    click(primary);
    return post('previews', {
      action: returnAction,
      reason: 'Support 23',
      snapshot: 'private-snapshot',
      arguments: {},
      acknowledgements: rejected ? {} : { permanentReturn: true },
    });
  }

  it('identifies the exact request and requires a fresh permanent return acknowledgement after editing', fakeAsync(() => {
    startReturn();
    const facts = query('.rb-fs-review .rb-fs-facts');
    expect(facts.textContent).toMatch(/7722.*19.*previous.*3.*none-observed.*publish-uncertain/s);
    const time = facts.querySelector('time')!;
    expect(time.dateTime).toBe(instant);
    expect(time.textContent).toMatch(/\d\d:\d\d \S+/);
    expect(query('.form-check-label').textContent).toContain('Generation 19 at ' + time.textContent);
    expect(query('.rb-fs-review .rb-fs-impact').textContent).toContain('impact-confirm-publication-return');
    expect(query('.form-label').textContent).toContain('figshare-admin-return-reference');
    const box = () => fixture.nativeElement.querySelector(acknowledgement) as HTMLInputElement;
    expect(box().checked).toBeFalse();
    enter(' Support 23 ');
    expect(query(primary).disabled).toBeTrue();
    click(acknowledgement);
    expect(query(primary).disabled).toBeFalse();
    previewReturn().flush({ data: returnPreview() });
    fixture.detectChanges();
    expect(query('.rb-fs-review').textContent?.match(/7722/g)?.length).toBe(1);
    expect(query('.rb-fs-diff').textContent).toMatch(/pendingPublication.*19.*publish-uncertain.*review-cleared/s);
    for (const key of [
      'check-curation_unlocked',
      'check-no_newer_version',
      'warning-return_relies_on_confirmation',
      'review-work-none',
      'step-resume_separately',
    ])
      expect(content()).toContain('figshare-admin-' + key);
    expect(query(confirmReturn)).toBeTruthy();
    expect(query(primary)).toBeNull();
    click(edit);
    expect(box().checked).toBeFalse();
    expect(query(primary).disabled).toBeTrue();
  }));

  for (const scenario of ['after Resume', 'with a ready save', 'after rejection', 'queued during refresh']) {
    it(
      'keeps existing work distinct from a new sync on curator return ' + scenario,
      fakeAsync(() => {
        const rejected = scenario === 'after rejection';
        const ready = scenario === 'with a ready save';
        const queued = scenario !== 'queued during refresh';
        const data = publication(rejected);
        if (queued) data.summary.status = 'queued';
        if (!rejected) data.summary.nextAction = 'resume';
        data.summary.sourceIntent = ready ? 'queued' : 'imported';
        data.summary.sourceGeneration = ready ? 20 : 19;
        click('button');
        http.expectOne(url).flush({ data });
        fixture.detectChanges();
        click(rejected ? returnButton : '.card-body > .btn-outline-danger');
        if (queued)
          expect(query('.rb-fs-review').textContent).toContain(
            rejected ? 'figshare-admin-impact-rejected-queued' : 'figshare-admin-impact-return-queued'
          );
        enter('Support 23');
        if (!rejected) click(acknowledgement);
        previewReturn(rejected).flush({ data: returnPreview(data) });
        fixture.detectChanges();
        expect(content().includes('figshare-admin-warning-return_relies_on_confirmation')).toBe(!rejected);
        expect(content().includes('figshare-admin-return-queued')).toBe(queued);
        expect(content().includes('figshare-admin-step-resume_separately')).toBe(!queued);
        expect(content()).toContain('figshare-admin-review-work-none');
        click(confirmReturn);
        post('apply', { previewId }).flush({
          data: { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true },
        });
        flushMicrotasks();
        fixture.detectChanges();
        expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-confirm-publication-return');
        expect(content()).not.toContain('figshare-admin-outcome-confirm-publication-return-next');
        expect(content()).not.toContain('figshare-admin-return-queued');
        http
          .expectOne(url)
          .flush({
            data: {
              ...data,
              publish: null,
              availableActions: ['inspect', 'resume', 'relink'],
              actionBlocks: { ...data.actionBlocks, relink: null, [returnAction]: 'no_publication' },
              summary: {
                ...data.summary,
                status: 'queued',
                blockingReason: ready ? 'source_pending' : null,
                nextAction: 'inspect',
              },
            },
          });
        fixture.detectChanges();
        expect(query('.alert-success').textContent).toContain('figshare-admin-return-queued');
        expect(content()).not.toContain('figshare-admin-outcome-confirm-publication-return-next');
        expect(content()).not.toContain('figshare-admin-action-resume');
        expect(content().includes('figshare-admin-block-source-pending')).toBe(ready);
        expect(query('.alert-success button').classList.contains('mt-2')).toBeTrue();
        click('.alert-success button');
        expect(query('.alert-success')).toBeNull();
        expect(content()).not.toContain('figshare-admin-action-resume');
      })
    );
  }

  it('waits for a fresh inspection permitting Resume after an unqueued curator return', fakeAsync(() => {
    startReturn();
    enter('Support 23');
    click(acknowledgement);
    previewReturn().flush({ data: returnPreview() });
    fixture.detectChanges();
    expect(content()).toContain('figshare-admin-step-resume_separately');
    click(confirmReturn);
    post('apply', { previewId }).flush({
      data: { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true },
    });
    flushMicrotasks();
    const data = inspection();
    Object.assign(data.summary, { articleId: '7722', blockingReason: 'missing_sync_policy', nextAction: 'inspect' });
    data.actionBlocks.resume = 'missing_sync_policy';
    data.availableActions = ['inspect'];
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query('.alert-success').textContent).toContain(correctionRef);
    expect(content()).not.toContain('figshare-admin-outcome-confirm-publication-return-next');
    expect(query(trigger)).toBeNull();
    click('.card-body button');
    data.actionBlocks.resume = null;
    data.availableActions.push('resume');
    data.summary.blockingReason = 'repair_required';
    http.expectOne(url).flush({ data });
    fixture.detectChanges();
    expect(query('.alert-success').textContent).toContain('figshare-admin-outcome-confirm-publication-return-next');
    expect(query(trigger).textContent).toContain('figshare-admin-action-resume');
  }));

  it('waives only the acknowledgement for a recorded rejection and offers Resume separately after refresh', fakeAsync(() => {
    const data = publication(true);
    startReturn(data);
    expect(query(acknowledgement)).toBeNull();
    expect(query('.rb-fs-review .rb-fs-impact').textContent).toContain('impact-rejected');
    expect(query(primary).disabled).toBeTrue();
    enter('Support 23');
    previewReturn(true).flush({ data: returnPreview(data) });
    fixture.detectChanges();
    expect(content()).not.toContain('return_relies_on_confirmation');
    expect(content()).toContain('figshare-admin-step-resume_separately');
    click(confirmReturn);
    post('apply', { previewId }).flush({
      data: { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true },
    });
    flushMicrotasks();
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-confirm-publication-return');
    expect(query('.alert-success').textContent).toContain('figshare-admin-outcome-confirm-publication-return-next');
    expect(content()).not.toContain('figshare-admin-return-queued');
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
    post('outcome', { previewId }).flush({
      data: { state: 'applied', correctionRef, effect: 'publication_cleared', refresh: true },
    });
    flushMicrotasks();
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('.alert-success h3').textContent).toContain('figshare-admin-outcome-confirm-publication-return');
    expect(query(trigger).disabled).toBeFalse();
  }));

  for (const [code, key] of Object.entries({
    curation_locked: 'block-curation',
    return_unconfirmed: 'error-return-unconfirmed',
    newer_version_visible: 'error-newer-version-visible',
    article_mismatch: 'error-article-mismatch',
    no_publication: 'block-no-publication',
    evidence_unmet: 'error-return-evidence',
    article_inaccessible: 'error-return-inaccessible',
    account_mismatch: 'block-account-mismatch',
    owner_mismatch: 'block-owner-mismatch',
  })) {
    it(
      'explains a publication refusal at preview and after Apply for ' + code,
      fakeAsync(() => {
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
        expect(query(trigger).hidden).toBeTrue();
        expect(query(confirmReturn)).toBeNull();
        if (code === 'newer_version_visible') {
          expect(content()).not.toContain('figshare-admin-review-revise');
          expect(query('.rb-fs-guidance')).toBeNull();
          expect(query(primary).disabled).toBeTrue();
        }
      })
    );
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
      { target: { ...preview.target, articleId: '55' } },
      { after: { ...preview.after, syncRequested: 3 } },
      { work: { kind: 'sync', increment: 1 } },
    ])
      expect(details.validate({ ...preview, ...changed } as FigsharePreview)).toBeFalse();
  }));

  it('accepts a non-queueing correction through its own definition and rejects a mismatched effect', fakeAsync(() => {
    const api = TestBed.inject(FigshareAdminApiService);
    const details = publicationReturn(publication());
    const draft = {
      arguments: {},
      acknowledgements: { permanentReturn: true as const },
      snapshot: 'private-snapshot',
      reason: 'Support 23',
    };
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
    post('outcome', { previewId }).flush({
      data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true },
    });
    flushMicrotasks();
    fixture.detectChanges();
    expect(document.activeElement).toBe(query('.alert-success h3'));
    const updated = inspection();
    updated.summary.status = 'queued';
    updated.history.corrections.push({
      action: 'resume',
      result: 'sync_queued',
      reason: 'Support 23',
      correctionRef,
      actor: 'Operator',
      at: instant,
      legacy: false,
    });
    http.expectOne(url).flush({ data: updated });
    fixture.detectChanges();
    expect(query('.alert-success[role=status]').textContent).toContain('figshare-admin-outcome-resume');
    expect(query('.alert-success').textContent).toContain(correctionRef);
    expect(query('details:last-child[open]').textContent).toContain('Support 23');
    expect(content()).not.toContain('figshare-admin-publication-published');
    expect(query('.rb-fs-review')).toBeNull();
    http.expectNone(url + '/apply');
  }));

  it('only permits outcome lookups after a timeout and pending outcome', fakeAsync(() => {
    open();
    review();
    const write = apply();
    tick(60001);
    expect(write.cancelled).toBeTrue();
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

  it('keeps the draft after rate limiting and clears the refusal on a fresh preview', fakeAsync(() => {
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
    expect(query('textarea').value).toContain('Support 23');
    expect(query(trigger).hidden).toBeTrue();
    expect(query(primary).disabled).toBeTrue();
    click('.card-body button');
    http.expectOne(url).flush({ data: inspection() });
    fixture.detectChanges();
    expect(query('textarea').value).toContain('Support 23');
    review();
    expect(query('[role=alert]')).toBeNull();
    click(edit);
  }));

  for (const [status, code] of [
    [200, 'unresolved Apply'],
    [401, 'unauthenticated'],
    [403, 'forbidden_role'],
    [403, 'csrf_invalid'],
    [404, 'record_not_found'],
    [503, 'service_unavailable'],
    [0, 'network failure'],
  ] as const) {
    it(
      'keeps the original reference after ' + code + ' and checks it on refresh without resubmitting',
      fakeAsync(() => {
        open();
        review();
        if (status === 200) {
          apply().flush({ data: { state: 'unresolved' } });
        } else {
          apply().error(new ProgressEvent('error'));
          flushMicrotasks();
          const lookup = post('outcome', { previewId });
          if (status === 0) lookup.error(new ProgressEvent('error'));
          else
            lookup.flush(
              { errors: [{ code }], meta: { correlationId: 'lookup-ref' } },
              { status, statusText: 'Failed' }
            );
        }
        fixture.detectChanges();
        expect(document.activeElement).toBe(query('[role=alert]'));
        expect(query('[role=alert]').textContent).toContain('figshare-admin-review-unresolved');
        expect(query('[role=alert] strong').textContent).toContain('figshare-admin-review-unresolved');
        expect(query('[role=alert]').textContent).toMatch(/review-unresolved.*review-recovery/s);
        expect(query('[role=alert]').nextElementSibling).toBe(query('.card-body button'));
        expect(content()).not.toContain('figshare-admin-review-refused');
        expect(content()).not.toContain('figshare-admin-apply-forbidden');
        expect(content()).not.toContain('figshare-admin-review-refresh');
        expect(content()).not.toContain('figshare-admin-error-csrf');
        expect(content()).not.toContain('lookup-ref');
        expect(content().includes(previewId)).toBe(status === 200);
        expect(query('a.rb-fs-login')).toBeNull();
        expect(query('.card-body button').textContent).toContain('figshare-admin-action-refresh');
        expect(query(trigger)).toBeNull();
        expect(query('.rb-fs-review')).toBeNull();

        if (status === 401) {
          click('.card-body button');
          http.expectOne(url).flush({ errors: [{ code }] }, { status, statusText: 'Expired' });
          fixture.detectChanges();
          expect(query('[role=alert]').textContent).toContain('figshare-admin-review-unresolved');
          expect(query('a.rb-fs-login')).toBeNull();
        }
        click('.card-body button');
        http.expectOne(url).flush({ data: inspection() });
        flushMicrotasks();
        http.expectOne(portal + '/user/info').flush({ user: { username: 'Operator' } });
        fixture.detectChanges();
        flushMicrotasks();
        fixture.detectChanges();
        expect(query(trigger).disabled).toBeTrue();
        post('outcome', { previewId }).flush({
          data: { state: 'applied', correctionRef, effect: 'sync_queued', refresh: true },
        });
        flushMicrotasks();
        http.expectOne(url).flush({ data: inspection() });
        fixture.detectChanges();
        expect(query('.alert-success').textContent).toContain(correctionRef);
        expect(query(trigger).disabled).toBeFalse();
        http.expectNone(url + '/apply');
      })
    );
  }

  for (const [status, code, key] of [
    [401, 'unauthenticated', 'error-session-expired'],
    [403, 'csrf_invalid', 'error-csrf'],
    [403, 'forbidden_role', 'apply-forbidden'],
    [404, 'record_not_found', 'error-not-found'],
    [409, 'stale_snapshot', 'error-stale'],
    [409, 'lease_active', 'block-lease-active'],
    [409, 'preview_expired', 'error-preview-expired'],
    [422, 'missing_sync_policy', 'block-missing-sync-policy'],
    [422, 'account_mismatch', 'block-account-mismatch'],
  ] as const) {
    it(
      'discards reviewed intent after ' + code + ' and focuses the safe reason',
      fakeAsync(() => {
        open();
        review();
        apply().flush({ errors: [{ code }] }, { status, statusText: 'Refused' });
        fixture.detectChanges();
        expect(document.activeElement).toBe(query('[role=alert]'));
        expect(content()).toContain('figshare-admin-' + key);
        expect(query('[role=alert] strong').textContent).toContain('figshare-admin-review-refused');
        expect(content().includes('Saved record')).toBe(status === 422);
        if (status === 422) expect(query('textarea').value).toContain('Support 23');
        else expect(query(trigger)).toBeNull();
        if (status === 401) expect(query('a').getAttribute('href')).toBe(portal + '/record/edit/oid%231');
        click('.card-body button');
        http.expectOne(url).flush({ data: inspection() });
        fixture.detectChanges();
        if (status === 422) {
          expect(query('textarea').value).toContain('Support 23');
          expect(query(primary).disabled).toBeFalse();
        } else expect(query(trigger)).toBeTruthy();
      })
    );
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
    click('[role=alertdialog] .rb-admin-danger-confirm');
    tick();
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
    click('.alert-success button');
    expect(query('.alert-success')).toBeNull();
    expect(query('[role=alert]').textContent).toContain('figshare-admin-error-unavailable');
    expect(query(trigger)).toBeNull();
    http.expectNone(url + '/outcome');
  }));

  for (const result of [{ state: 'expired' }, { state: 'rejected', code: 'stale_snapshot' }]) {
    it(
      'discards a lost review on ' + result.state + ' outcome without replaying',
      fakeAsync(() => {
        open();
        review();
        apply().flush('Unreadable reply');
        flushMicrotasks();
        post('outcome', { previewId }).flush({ data: result });
        fixture.detectChanges();
        expect(query('[role=alert]').textContent).toContain(
          result.state === 'expired' ? 'figshare-admin-error-preview-expired' : 'figshare-admin-error-stale'
        );
        expect(query('.rb-fs-review')).toBeNull();
        expect(!!query(trigger)).toBe(result.state === 'expired');
        http.expectNone(url + '/apply');
      })
    );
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
    Object.assign(data.summary, {
      title: 'ReDBox draft secret',
      hasSyncRow: false,
      status: 'no_row',
      blockingReason: 'no_row',
      nextAction: 'link',
    });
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
    expect(query('.rb-fs-facts > div:nth-child(2) code')).toBeNull();
    const summary = query('details summary');
    expect(getComputedStyle(summary).display).toBe('list-item');
    expect(getComputedStyle(summary).listStyleType).toBe('disclosure-open');
    summary.click();
    expect(getComputedStyle(summary).listStyleType).toBe('disclosure-closed');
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
    expect(query('.card-body > .btn-primary').textContent).toContain('figshare-admin-action-resume');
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
    const data = inspection();
    data.summary.articleId = '51';
    data.summary.ownerId = '101';
    const preview = jasmine.createSpy('preview').and.returnValue(
      of({
        previewId: 'synthetic',
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        target: inspection().summary,
        actor: 'Reviewer',
        before: {},
        after: {},
        checks: [],
        warnings: [],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      })
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: FigshareAdminApiService, useValue: { preview } },
        { provide: TranslationService, useValue: translations() },
      ],
    });
    const fixture = TestBed.createComponent(FigshareAdminReviewComponent);
    fixture.componentRef.setInput('inspection', data);
    fixture.componentRef.setInput('dirty', false);
    fixture.componentRef.setInput('portal', portal);
    fixture.componentRef.setInput('details', articleBinding(data, 'relink'));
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
    expect(preview).toHaveBeenCalledOnceWith('oid#1', jasmine.objectContaining({ action: 'relink' }), {
      snapshot: 'private-snapshot',
      reason: 'Support 23',
      arguments: { articleId: '123' },
      acknowledgements: { changeBinding: true },
    });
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
      portalContext$: new BehaviorSubject(portal),
    });
    data = inspection();
    draft = new Subject();
    api.inspect.and.returnValue(of(data));
    api.reconcile.and.returnValue(draft);
    TestBed.configureTestingModule({
      providers: [
        { provide: FigshareAdminApiService, useValue: api },
        { provide: TranslationService, useValue: translations() },
      ],
    });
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
      limit: 50,
      corrections: [
        {
          at: instant,
          actor: 'Operator',
          action: 'resume',
          reason: 'Resolved incident',
          legacy: false,
          correctionRef: 'C1',
          result: 'sync_queued',
        },
        { at: null, actor: null, action: null, reason: null, legacy: true, correctionRef: null, result: 'recorded' },
      ],
      workerObservation: {
        observedAt: instant,
        status: 'waiting',
        waitingReason: 'uploads',
        errorCategory: 'transport',
      },
    };
    data.receipts = [
      {
        name: 'data.csv',
        kind: 'hosted',
        size: 2300000,
        fileId: '111',
        receiptRef: 'private-ref',
        resumeApproved: false,
        state: 'deleting',
        availableActions: [],
        actionBlocks: { 'bind-file': 'pending_file_delete', 'resume-upload': 'pending_file_delete' },
      },
    ];
    click();
    const details = root.querySelectorAll('details');
    expect(details[1].open).toBeTrue();
    expect(details[1].textContent).toContain('data.csv');
    expect(details[1].textContent).toContain('2.3 MB');
    expect(details[1].textContent).toContain('figshare-admin-block-pending-file-delete');
    expect(root.innerHTML).not.toContain('private-ref');
    const history = details[2];
    expect(history.open).toBeTrue();
    expect(history.querySelectorAll('h3').length).toBe(2);
    expect(Array.from(history.querySelectorAll('dt, dd'), item => item.textContent?.trim())).toEqual([
      'figshare-admin-reference',
      'C1',
      'figshare-admin-reason',
      'Resolved incident',
    ]);
    for (const value of [
      '2 corrections, limit 50',
      'Operator',
      'Resolved incident',
      'figshare-admin-legacy',
      'figshare-admin-category-transport',
      'figshare-admin-block-uploads',
    ])
      expect(history.textContent).toContain(value);
    expect(root.querySelector('time')!.dateTime).not.toBe(instant);
    expect(root.querySelector('dl time')!.getAttribute('datetime')).toBe(instant);
    expect(root.querySelector('dl time')!.textContent).toMatch(/\d\d:\d\d \S+/);
  });

  for (const category of ['permissions', 'http', 'transport', 'configuration_or_operation', 'repair', null] as const) {
    it('explains the worker failure and opens history for ' + category, () => {
      Object.assign(data.summary, { status: 'failed', blockingReason: 'failed', nextAction: 'resume' });
      data.history.workerObservation = {
        observedAt: instant,
        status: 'failed',
        waitingReason: null,
        errorCategory: category,
      };
      click();
      const notice = root.querySelector('.rb-fs-guidance')!.textContent;
      if (category) expect(notice).toContain('figshare-admin-category-' + category);
      expect(notice).toContain(
        'figshare-admin-guidance-' + (category === 'transport' ? 'http' : (category ?? 'unknown'))
      );
      expect(notice?.includes('figshare-admin-guidance-resume')).toBe(
        category === 'permissions' || category === 'http' || category === 'transport'
      );
      expect(root.querySelector('details:last-child')?.hasAttribute('open')).toBeTrue();
    });
  }

  it('leads with confirmed duplicate advice and keeps the technical verification block out of the notes', () => {
    Object.assign(data.summary, { articleId: '53', blockingReason: 'duplicate_binding', nextAction: 'inspect' });
    data.availableActions = ['inspect'];
    data.actionBlocks.reconcile =
      data.actionBlocks.resume =
      data.actionBlocks.link =
      data.actionBlocks.relink =
        'evidence_unmet';
    click();
    expect(root.querySelector('.rb-fs-guidance')?.textContent).toMatch(
      /condition-duplicate_binding.*block-duplicate-binding/s
    );
    expect(root.textContent).not.toContain('figshare-admin-binding-repair');
    expect(root.querySelector('.rb-fs-unavailable')).toBeNull();
  });

  for (const scenario of ['partially below the viewport', 'already visible', 'focus moved away']) {
    it('reveals a reconciliation result only when needed: ' + scenario, () => {
      click();
      const button = root.querySelector<HTMLButtonElement>('button[aria-busy]')!;
      const region = root.querySelector<HTMLElement>('button[aria-busy] + [role=status][aria-live=polite]')!;
      const top = scenario === 'already visible' ? 0 : window.innerHeight - 5;
      spyOn(region, 'getBoundingClientRect').and.returnValue(new DOMRect(0, top, 100, 80));
      const scroll = spyOn(region, 'scrollIntoView');
      button.focus();
      click('button[aria-busy]');
      const focus =
        scenario === 'focus moved away' ? root.querySelector<HTMLButtonElement>('.card-header button')! : button;
      if (focus !== button) focus.focus();
      draft.next({ outcome: 'none' });
      expect(scroll).not.toHaveBeenCalled();
      fixture.detectChanges();
      expect(region.textContent).toContain('figshare-admin-no-match');
      expect(document.activeElement).toBe(focus);
      if (scenario === 'partially below the viewport') {
        expect(scroll).toHaveBeenCalledOnceWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      } else {
        expect(scroll).not.toHaveBeenCalled();
      }
    });
  }

  it('asks the operator to wait after reconciliation when resume is blocked', () => {
    data.actionBlocks.resume = 'missing_sync_policy';
    click();
    expect(root.textContent).not.toContain('figshare-admin-reconcile-first');
    click('button[aria-busy]');
    draft.next({ outcome: 'none' });
    fixture.detectChanges();
    expect(root.textContent).toContain('figshare-admin-reconcile-wait');
  });

  it('keeps read-only checks available while dirty and reports zero and ambiguous matches', () => {
    fixture.componentRef.setInput('hasUnsavedChanges', true);
    click();
    expect(root.textContent).toContain('figshare-admin-dirty');
    expect(root.textContent).toContain('figshare-admin-reconcile-first');
    click('.btn-primary');
    draft.next({ outcome: 'none' });
    fixture.detectChanges();
    expect(root.textContent).toContain('figshare-admin-no-match');
    expect(root.textContent).toContain('figshare-admin-reconcile-recheck');
    expect(root.querySelector('.btn-primary, .btn-danger')).toBeNull();
    click('button[aria-busy]');
    draft.next({ outcome: 'ambiguous', count: 3 });
    fixture.detectChanges();
    expect(root.querySelector('.btn-primary, .btn-danger')).toBeNull();
    expect(root.textContent).toContain('3 candidates');
    expect(root.textContent).toContain('figshare-admin-reconcile-recheck');
    expect(root.textContent).not.toContain('figshare-admin-no-match');
    expect(root.querySelector('form, input, textarea, select')).toBeNull();
    expect(Array.from(root.querySelectorAll('button')).every(button => button.type === 'button')).toBeTrue();
  });

  it('distinguishes pending work from the worker lease and never offers a blocked operation', () => {
    Object.assign(data.summary, {
      leaseActive: true,
      leaseUntil: instant,
      blockingReason: 'lease_active',
      nextAction: 'inspect',
      sourceIntent: 'queued',
    });
    click();
    expect(root.textContent).toContain('figshare-admin-block-lease-active');
    expect(root.textContent).toContain('figshare-admin-source-queued');
    expect(root.querySelector('.btn-primary')).toBeNull();
  });

  it('shows the generation and recorded rejection without treating the publication as ambiguous', () => {
    Object.assign(data.summary, {
      articleId: '77',
      blockingReason: 'uncertain_publication',
      nextAction: 'confirm-publication-return',
    });
    data.actionBlocks.reconcile = 'no_unresolved_create';
    data.publish = {
      submittedAt: instant,
      generation: 12,
      previousVersion: 3,
      observedVersion: null,
      outcome: 'rejected',
      confirmationRequired: false,
    };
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

  it('focuses a failed inspection and puts its single Retry button next', () => {
    const read = new Subject<FigshareInspection>();
    api.inspect.and.returnValue(read);
    root.querySelector('button')!.focus();
    click();
    read.error(new HttpErrorResponse({ status: 503 }));
    fixture.detectChanges();
    const alert = root.querySelector('[role=alert]')!;
    expect(document.activeElement).toBe(alert);
    expect(alert.nextElementSibling?.textContent).toContain('figshare-admin-retry');
    expect(root.querySelectorAll('.card-body button').length).toBe(1);
  });

  it('uses an outline for a non-suggested danger action and hides its competing suggestion during review', () => {
    Object.assign(data.summary, { articleId: '42', blockingReason: 'uncertain_publication', nextAction: 'resume' });
    data.publish = {
      generation: 1,
      submittedAt: instant,
      previousVersion: 0,
      observedVersion: null,
      outcome: 'uncertain',
      confirmationRequired: true,
    };
    data.availableActions = ['inspect', 'resume', 'confirm-publication-return'];
    data.actionBlocks['confirm-publication-return'] = null;
    click();
    expect(root.querySelector('.btn-primary')?.textContent).toContain('action-resume');
    expect(root.querySelector('.btn-outline-danger')?.textContent).toContain('action-confirm-publication-return');
    expect(root.querySelector('.rb-fs-guidance')?.textContent).toContain('figshare-admin-next');
    click('.btn-outline-danger');
    expect(root.querySelector('.rb-fs-guidance')?.textContent).not.toContain('figshare-admin-next');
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
    [503, 'provider_unavailable', 'error-provider-unavailable'],
    [422, 'owner_mismatch', 'block-owner-mismatch'],
    [409, 'stale_snapshot', 'error-stale'],
    [403, 'forbidden_role', 'error-forbidden'],
  ] as const) {
    it('maps ' + code + ' without provider details and invalidates lost access or stale evidence', () => {
      click();
      click('.btn-primary');
      draft.error(
        new HttpErrorResponse({
          status,
          error: {
            errors: [{ code, title: 'private details' }],
            meta: { correlationId: 'ref-123' },
          },
        })
      );
      fixture.detectChanges();
      const alert = root.querySelector('[role=alert]')!;
      expect(alert.textContent).toContain('figshare-admin-' + key);
      expect(alert.textContent).toContain('ref-123');
      expect(root.textContent).not.toContain('private details');
      expect(root.textContent!.includes('Saved record')).toBe(![403, 409].includes(status));
    });
  }
});
