import { signal } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { RecordService, TranslationService, type RecordPdfStatus } from '@researchdatabox/portal-ng-common';
import { NEVER, Subject, of, throwError } from 'rxjs';
import type { FormComponent } from '../form.component';
import { createFormSaveSuccessEvent, FormComponentEventBus, FormStateFacade } from '../form-state';
import { SaveButtonComponent } from './save-button.component';
import { VersionedPdfDownloadComponent } from './versioned-pdf-download.component';

describe('Versioned PDF download', () => {
  const file = { fileId: 'version.pdf', generatedAt: '2026-12-05T00:00:00Z' };
  const previous = { ...file, fileId: 'previous.pdf' };

  function setup() {
    const read = jasmine.createSpy('getVersionedPdfStatus');
    const oid = signal('');
    const dirty = signal(false);
    const baseline = signal<{ oid: string; revision: number } | null>(null);
    const createRevision = signal<number | undefined>(undefined);
    const saved = signal<ReturnType<typeof createFormSaveSuccessEvent> | null>(null);
    const scope = 'fixture-form';
    const originalSave = jasmine.createSpy('save');
    const saveDisabled = signal(false);
    const saveAction = Object.assign(Object.create(SaveButtonComponent.prototype), {
      save: originalSave,
      disabled: saveDisabled,
    });
    TestBed.configureTestingModule({
      imports: [VersionedPdfDownloadComponent],
      providers: [
        { provide: RecordService, useValue: { getVersionedPdfStatus: read, brandingAndPortalUrl: '/default/rdmp' } },
        { provide: FormComponentEventBus, useValue: { selectSignal: () => saved } },
        { provide: FormStateFacade, useValue: { isSaving: signal(false) } },
        {
          provide: TranslationService,
          useValue: {
            isInitializing: () => false,
            t: (key: string) => key,
            getCurrentLanguage: () => 'en-AU',
            translationChanges$: NEVER,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(VersionedPdfDownloadComponent);
    fixture.componentRef.setInput('form', {
      trimmedParams: { oid },
      recordBaseline: baseline,
      reopenedCreateRevision: createRevision,
      eventScopeId: scope,
      formGroupStatus: () => ({ dirty: dirty() }),
      componentsLoaded: signal(true),
      getComponentDefByName: (name: string) => (name === 'save-action' ? { component: saveAction } : undefined),
    } as unknown as FormComponent);
    fixture.componentRef.setInput('config', {
      prefix: 'rdmp-pdf',
      downloadLabel: 'Download RDMP',
      saveButton: 'save-action',
    });
    const save = (savedRevision: number, projectedRevision = savedRevision) => {
      oid.set('plan');
      baseline.set({ oid: 'plan', revision: projectedRevision });
      saved.set(
        createFormSaveSuccessEvent({
          oid: 'plan',
          formScopeId: scope,
          response: { concurrency: { revision: projectedRevision, savedRevision } },
        })
      );
      fixture.detectChanges();
    };
    const contents = () => fixture.nativeElement.textContent as string;
    return { fixture, read, oid, dirty, baseline, createRevision, save, contents, originalSave, saveDisabled };
  }

  it('follows the revision committed on save from queued to ready and labels earlier files', fakeAsync(() => {
    const { fixture, read, save, dirty, contents } = setup();
    read.and.returnValues(of({ status: 'queued', previous }), of({ status: 'ready', file, previous }));
    fixture.detectChanges();
    expect(contents()).toContain('@record-pdf-save');
    save(0);
    expect(read).toHaveBeenCalledWith('plan', 0, 'rdmp-pdf');
    expect(contents()).toContain('@record-pdf-state-preparing');
    expect(fixture.nativeElement.querySelector('a').href).toContain('datastreamId=previous.pdf');
    tick(2000);
    fixture.detectChanges();
    expect(contents()).toContain('Download RDMP');
    expect(fixture.nativeElement.querySelector('a')).toBeNull();
    dirty.set(true);
    fixture.detectChanges();
    expect(contents()).toContain('@record-pdf-state-dirty');
    expect(contents()).not.toContain('Download RDMP');
    expect(fixture.nativeElement.querySelector('a').href).toContain('datastreamId=version.pdf');
    fixture.destroy();
  }));

  it('shows a dated previous PDF for a pristine legacy plan without presenting a disabled save action', fakeAsync(() => {
    const { fixture, read, oid, baseline, contents } = setup();
    read.and.returnValue(of({ status: 'untracked', previous }));
    oid.set('plan');
    baseline.set({ oid: 'plan', revision: 0 });
    fixture.detectChanges();
    expect(contents()).toContain('@record-pdf-state-legacy');
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a');
    expect(link.href).toContain('datastreamId=previous.pdf');
    expect(link.href).toMatch(/fileName=record-2026-12-0[45]-[0-9]{6}\.pdf$/);
    fixture.destroy();
  }));

  it('uses the configured footer Save action and its disabled state', () => {
    const { fixture, originalSave, saveDisabled } = setup();
    fixture.detectChanges();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    expect(button.textContent).toContain('@record-pdf-save-plan');
    button.click();
    expect(originalSave).toHaveBeenCalledTimes(1);
    saveDisabled.set(true);
    fixture.detectChanges();
    button.click();
    expect(originalSave).toHaveBeenCalledTimes(1);
  });

  it('ignores a previous request and does not offer a concurrently saved revision', fakeAsync(() => {
    const { fixture, read, save, contents } = setup();
    const prior = new Subject<RecordPdfStatus>();
    read.and.returnValues(prior, of({ status: 'superseded', previous }));
    save(0);
    save(1, 2);
    prior.next({ status: 'ready', file });
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith('plan', 1, 'rdmp-pdf');
    expect(contents()).toContain('@record-pdf-state-superseded');
    expect(contents()).not.toContain('Download RDMP');
    expect(prior.observed).toBeFalse();
    fixture.destroy();
  }));

  it('prefers a second save to the first save revision restored on create', fakeAsync(() => {
    const { fixture, read, oid, baseline, createRevision, save, contents } = setup();
    const first = new Subject<RecordPdfStatus>();
    read.and.returnValues(first, of({ status: 'ready', file }));
    oid.set('plan');
    baseline.set({ oid: 'plan', revision: 0 });
    createRevision.set(0);
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith('plan', 0, 'rdmp-pdf');

    save(1);
    first.next({ status: 'failed' });
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith('plan', 1, 'rdmp-pdf');
    expect(contents()).toContain('Download RDMP');
    expect(first.observed).toBeFalse();
    fixture.destroy();
  }));

  it('ignores an older poll failure after a newer download check completes', fakeAsync(() => {
    const { fixture, read, save, contents } = setup();
    const poll = new Subject<RecordPdfStatus>();
    const verification = new Subject<RecordPdfStatus>();
    read.and.returnValues(of({ status: 'ready', file }), poll, verification);
    save(1);
    tick(10000);
    fixture.nativeElement.querySelector('button').click();
    verification.next({ status: 'failed', previous });
    poll.error(new Error('old poll failure'));
    fixture.detectChanges();
    expect(contents()).toContain('@record-pdf-state-failed');
    expect(contents()).not.toContain('@record-pdf-state-unavailable');
    fixture.destroy();
  }));

  it('stops retrying status checks at the polling deadline', fakeAsync(() => {
    const { fixture, read, save, contents } = setup();
    read.and.returnValue(of({ status: 'retrying', previous }));
    save(0);
    expect(contents()).toContain('@record-pdf-state-preparing');
    tick(120000);
    fixture.detectChanges();
    const completedRequests = read.calls.count();
    expect(contents()).toContain('@record-pdf-state-unavailable');
    expect(contents()).toContain('@record-pdf-check-again');
    expect(fixture.nativeElement.querySelector('a').href).toContain('datastreamId=previous.pdf');
    tick(15000);
    expect(read.calls.count()).toBe(completedRequests);
    fixture.destroy();
  }));

  it('rechecks status without saving and cancels polling on destruction', fakeAsync(() => {
    const { fixture, read, oid, baseline, createRevision, contents } = setup();
    read.and.returnValues(
      throwError(() => new Error('offline')),
      of({ status: 'ready', file })
    );
    oid.set('plan');
    baseline.set({ oid: 'plan', revision: 2 });
    createRevision.set(1);
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith('plan', 1, 'rdmp-pdf');
    expect(contents()).toContain('@record-pdf-state-unavailable');
    fixture.nativeElement.querySelector('button').click();
    fixture.detectChanges();
    expect(contents()).toContain('Download RDMP');
    fixture.destroy();
    tick(120000);
    expect(read).toHaveBeenCalledTimes(2);
  }));
});
