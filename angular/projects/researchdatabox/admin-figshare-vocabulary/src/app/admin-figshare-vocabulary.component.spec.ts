import {
  AdminDateService,
  formatAdminDate,
  LoggerService,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import { ApplicationRef, ChangeDetectorRef, Injector, NgZone, runInInjectionContext } from '@angular/core';
import { AdminFigshareVocabularyComponent } from './admin-figshare-vocabulary.component';
import {
  FigshareApplyResult,
  FigshareCrosswalkSummary,
  FigsharePagedPreview,
  FigshareSourceSummary,
  FigshareVocabularyApiService,
} from './services/figshare-vocabulary-api.service';

describe('AdminFigshareVocabularyComponent', () => {
  let component: AdminFigshareVocabularyComponent;
  let api: jasmine.SpyObj<FigshareVocabularyApiService>;

  beforeEach(() => {
    const injector = Injector.create({
      providers: [
        { provide: AdminDateService, useValue: { format: formatAdminDate } },
        {
          provide: ChangeDetectorRef,
          useValue: jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['detectChanges']),
        },
        { provide: NgZone, useValue: jasmine.createSpyObj<NgZone>('NgZone', ['run']) },
        { provide: ApplicationRef, useValue: jasmine.createSpyObj<ApplicationRef>('ApplicationRef', ['tick']) },
      ],
    });
    const logger = jasmine.createSpyObj<LoggerService>('LoggerService', ['error']);
    const translations = jasmine.createSpyObj<TranslationService>('TranslationService', ['waitForInit', 't']);
    translations.t.and.callFake(
      (
        key: string | string[],
        defaultValueOrOptions?: string | Parameters<TranslationService['t']>[2],
        _options?: Parameters<TranslationService['t']>[2]
      ) => (typeof defaultValueOrOptions === 'string' ? defaultValueOrOptions : key)
    );
    api = jasmine.createSpyObj<FigshareVocabularyApiService>('FigshareVocabularyApiService', [
      'waitForInit',
      'listSources',
      'listCrosswalks',
      'listSyncRuns',
      'listLocalVocabularies',
      'discoverTaxonomies',
      'updateSource',
      'createPreview',
      'createSourcePreview',
      'getPreview',
      'applyPreview',
      'getCrosswalkUsage',
      'approveCrosswalk',
      'deleteCrosswalk',
      'listMappings',
      'saveMappings',
    ]);
    component = runInInjectionContext(injector, () => new AdminFigshareVocabularyComponent(logger, translations, api));
  });

  it('focuses the subview heading when Angular creates it and tolerates its removal', () => {
    const heading = document.createElement('h2');
    heading.tabIndex = -1;
    document.body.append(heading);
    component.subviewHeading = { nativeElement: heading };
    expect(document.activeElement).toBe(heading);
    component.subviewHeading = undefined;
    heading.remove();
  });

  it('edits a detached draft and submits revision-checked metadata and schedule', async () => {
    const source: any = {
      id: 's1',
      displayName: 'Old',
      scope: 'public',
      archived: false,
      settingsRevision: 3,
      syncSchedule: 'manual',
    };
    component.editSource(source);
    component.sourceDraft.displayName = 'New';
    component.sourceDraft.syncSchedule = 'weekly';
    expect(source.displayName).toBe('Old');
    api.updateSource.and.resolveTo({ ...source, displayName: 'New', settingsRevision: 4, syncSchedule: 'weekly' });
    api.listSources.and.resolveTo({ records: [], total: 0 });
    await component.saveSource();
    expect(api.updateSource).toHaveBeenCalledWith('s1', {
      expectedRevision: 3,
      displayName: 'New',
      scope: 'public',
      archived: false,
      syncSchedule: 'weekly',
    });
    expect(component.editingSource).toBeNull();
    expect(component.sourceSaving).toBeFalse();
  });

  it('protects source edits on replacement, Cancel, tabs and links, and allows explicit discard', async () => {
    const first = { id: 's1', displayName: 'First', scope: 'public', archived: false } as any;
    const second = { ...first, id: 's2', displayName: 'Second' };
    component.editSource(first);
    expect(component.sourceDirty).toBeFalse();
    component.sourceDraft.displayName = 'Draft';
    component.editSource(second);
    expect(component.editingSource).toBe(first);
    expect(component.pendingSourceAction).toBeDefined();
    component.pendingSourceAction = undefined; // Keep editing.
    component.cancelSource();
    expect(component.sourceDraft.displayName).toBe('Draft');
    component.discardSourceChanges();
    expect(component.editingSource).toBeNull();
    expect(component.sourceDirty).toBeFalse();
    component.editSource(first);
    component.sourceDraft.syncSchedule = 'weekly';
    await component.startImport();
    expect(component.view).toBe('sources');
    expect(api.listLocalVocabularies).not.toHaveBeenCalled();
    component.pendingSourceAction = undefined;
    api.listSyncRuns.and.resolveTo({ records: [], total: 0 });
    await component.showTab('history');
    expect(component.view).toBe('sources');
    component.discardSourceChanges();
    expect(component.view).toBe('history');
    expect(component.sourceDirty).toBeFalse();
    component.editSource(first);
    component.sourceDraft.archived = true;
    const event = new Event('beforeunload', { cancelable: true });
    component.beforeUnload(event as BeforeUnloadEvent);
    expect(event.defaultPrevented).toBeTrue();
    const anchor = document.createElement('a');
    anchor.href = '/admin';
    const click = { target: anchor, button: 0, preventDefault: jasmine.createSpy() } as any;
    component.confirmNavigation(click);
    expect(click.preventDefault).toHaveBeenCalled();
    expect(component.pendingSourceAction).toBeDefined();
    component.pendingSourceAction = undefined;
    component.editSource(second);
    component.discardSourceChanges();
    expect(component.editingSource).toBe(second);
    expect(component.sourceDirty).toBeFalse();
    component.sourceDraft.displayName = 'Changed';
    component.sourceDraft.displayName = 'Second';
    expect(component.sourceDirty).toBeFalse();
  });

  it('keeps a failed source save dirty and prevents replacing a draft during save', async () => {
    const source = { id: 's1', displayName: 'First', scope: 'public', archived: false } as any;
    component.editSource(source);
    component.sourceDraft.displayName = 'Draft';
    api.updateSource.and.rejectWith({ status: 409 });
    await component.saveSource();
    expect(component.sourceDirty).toBeTrue();
    expect(component.sourceEditError).not.toBe('');
    component.sourceSaving = true;
    component.editSource({ ...source, id: 's2' });
    component.cancelSource();
    expect(component.editingSource).toBe(source);
    expect(component.pendingSourceAction).toBeUndefined();
  });

  it('summarises sources, approved crosswalks, and historical warnings', () => {
    component.sourceTotal = 3;
    component.sources = [
      {
        id: 'source-1',
        displayName: 'Taxonomy',
        scope: 'public',
        taxonomyId: '1',
        vocabularyId: 'vocabulary-1',
        vocabularyName: 'Taxonomy',
        lastSyncedAt: null,
        archived: false,
        mirroredCount: 10,
        historicalCount: 2,
        crosswalkCount: 1,
      },
    ];
    component.crosswalks = [
      {
        id: 'crosswalk-1',
        name: 'Approved',
        status: 'approved',
        workingRevision: 1,
        approvedRevision: 1,
        localVocabularyId: 'local-1',
        localVocabularyName: 'Local',
        figshareSourceId: 'source-1',
        figshareSourceName: 'Taxonomy',
        scope: 'public',
        taxonomyId: '1',
        approvedMappingCount: 5,
        workingMappingCount: 5,
        historicalTargetCount: 0,
      },
      {
        id: 'crosswalk-2',
        name: 'Draft',
        status: 'draft',
        workingRevision: 1,
        approvedRevision: null,
        localVocabularyId: 'local-1',
        localVocabularyName: 'Local',
        figshareSourceId: 'source-1',
        figshareSourceName: 'Taxonomy',
        scope: 'public',
        taxonomyId: '1',
        approvedMappingCount: 0,
        workingMappingCount: 2,
        historicalTargetCount: 0,
      },
    ];

    expect(component.totalSources).toBe(3);
    expect(component.approvedCrosswalkCount).toBe(1);
    expect(component.syncWarningCount).toBe(2);
  });

  it('reads every source page so filtering does not change catalogue statistics', async () => {
    const first = { id: 's1', scope: 'public', historicalCount: 2 } as any;
    const second = { id: 's2', scope: 'account', historicalCount: 1 } as any;
    api.listSources.and.returnValues(
      Promise.resolve({ records: [first], total: 2 }),
      Promise.resolve({ records: [second], total: 2 })
    );
    await component.showTab('sources');
    expect(api.listSources).toHaveBeenCalledWith(undefined, { limit: 100, offset: 1 });
    expect(component.sources).toEqual([first, second]);
    await component.onScopeFilterChanged('public');
    expect(component.totalSources).toBe(2);
    expect(component.syncWarningCount).toBe(3);
  });

  it('starts an import after loading editable local vocabularies', async () => {
    api.listLocalVocabularies.and.resolveTo([
      { id: 'local-1', name: 'Local taxonomy', slug: 'local-taxonomy', source: 'local' },
    ]);

    await component.startImport();

    expect(component.view).toBe('import');
    expect(component.localVocabularies).toHaveSize(1);
    expect(component.wizardError).toBe('');
  });

  it('returns to sources and clears wizard errors when import is cancelled', () => {
    component.view = 'import';
    component.wizardError = 'Unable to discover taxonomies';

    component.cancelImport();

    expect(component.view).toBe('sources');
    expect(component.wizardError).toBe('');
  });

  it('explains when ReDBox cannot be reached without exposing transport details', async () => {
    api.listLocalVocabularies.and.rejectWith({
      status: 0,
      message: 'Http failure response for http://internal-host/api/vocabulary: 0 Unknown Error',
    });

    await component.startImport();

    expect(component.wizardError).toBe(
      'ReDBox could not be reached. Check your connection, refresh the page, and try again.'
    );
    expect(component.wizardError).not.toContain('internal-host');
    expect(component.wizardError).not.toContain('Http failure response');
  });

  it('directs administrators to Figshare settings when catalogue access is unavailable', async () => {
    api.discoverTaxonomies.and.rejectWith({
      status: 502,
      error: { errors: [{ title: 'Figshare unavailable', detail: 'Figshare is not configured for this brand' }] },
    });

    await component.discoverTaxonomies('public');

    expect(component.wizardError).toBe(
      'ReDBox could not connect to Figshare. Go to Admin → Navigation → Figshare publishing configuration, check the settings for this brand, then try again.'
    );
    expect(component.wizardError).not.toContain('502');
  });

  describe('preview review', () => {
    const input = { scope: 'public' as const, taxonomyId: 't1', createLocalClone: false, localVocabularyId: 'v1' };
    const preview = {
      runId: 'run1',
      remoteHash: 'reviewed-version',
      page: {
        records: [
          { proposalId: 'exact', preselected: true },
          { proposalId: 'suggestion', preselected: false },
        ],
      },
    } as FigsharePagedPreview;

    it('keeps reviewer choices when filtering and applies them to the reviewed version', async () => {
      api.createPreview.and.resolveTo(preview);
      api.getPreview.and.resolveTo(preview);
      api.applyPreview.and.resolveTo({
        categories: { created: 2, updated: 1, historical: 0 },
        mappings: { created: 1 },
      } as FigshareApplyResult);
      api.listSources.and.resolveTo({ records: [], total: 0 });
      api.listCrosswalks.and.resolveTo({ records: [], total: 0 });

      await component.generatePreview(input);
      expect(api.createPreview).toHaveBeenCalledWith(input);
      expect(component.view).toBe('preview');
      expect(component.approvedProposalIds).toEqual(['exact']);
      component.onProposalToggled({ proposalId: 'exact', approved: false });
      component.onProposalToggled({ proposalId: 'suggestion', approved: true });
      await component.onPreviewFiltersChanged({ ...component.previewFilters, q: 'Law', offset: 50 });
      expect(api.getPreview).toHaveBeenCalledWith(
        'run1',
        jasmine.objectContaining({ q: 'Law', offset: 50, limit: 50 })
      );
      expect(component.approvedProposalIds).toEqual(['suggestion']);

      await component.applyPreview();
      expect(api.applyPreview).toHaveBeenCalledOnceWith('run1', {
        remoteHash: 'reviewed-version',
        approvedProposalIds: ['suggestion'],
      });
      expect(component.preview).toBeNull();
      expect(component.view).toBe('sources');
      expect(api.listSources).toHaveBeenCalled();
      expect(api.listCrosswalks).toHaveBeenCalled();
    });

    it('keeps a failed resync open for review until cancelled', async () => {
      api.createSourcePreview.and.resolveTo(preview);
      api.getPreview.and.resolveTo(preview);
      api.applyPreview.and.rejectWith({ status: 401 });
      await component.resyncSource({ id: 's1' } as FigshareSourceSummary);
      expect(api.createSourcePreview).toHaveBeenCalledWith('s1', {});
      expect(component.busySourceId).toBe('');

      await component.applyPreview();
      expect(component.previewError).toContain('session has expired');
      expect(component.preview).toBe(preview);
      expect(component.applying).toBeFalse();
      expect(api.listSources).not.toHaveBeenCalled();
      component.cancelPreview();
      expect(component.view).toBe('sources');
      expect(component.preview).toBeNull();
    });

    it('reports preview creation errors in the wizard and page failures in the preview', async () => {
      component.view = 'import';
      api.createPreview.and.rejectWith('Figshare unavailable');
      await component.generatePreview(input);
      expect(component.wizardError).toContain('could not connect to Figshare');
      expect(component.generating).toBeFalse();
      expect(component.view).toBe('import');

      api.createPreview.and.resolveTo(preview);
      api.getPreview.and.rejectWith({ status: 0 });
      await component.generatePreview(input);
      expect(component.wizardError).toBe('');
      expect(component.previewError).toContain('could not be reached');
      expect(component.previewLoading).toBeFalse();
    });
  });

  it('restricts history to the requested source and clears loading on failure', async () => {
    api.listSyncRuns.and.rejectWith({ status: 401 });
    await component.showHistoryFor({ id: 's1' } as FigshareSourceSummary);
    expect(api.listSyncRuns).toHaveBeenCalledWith('s1');
    expect(component.view).toBe('history');
    expect(component.error).toContain('session has expired');
    expect(component.historyLoading).toBeFalse();
  });

  it('reloads filtered mappings after removal and approves the new working revision', async () => {
    const draft = { id: 'x1', workingRevision: 2 } as FigshareCrosswalkSummary;
    const usage = [{ brandName: 'Brand', configKey: 'subjects', bindingPath: 'metadata.subjects' }];
    api.getCrosswalkUsage.and.resolveTo(usage);
    api.listMappings.and.resolveTo({ records: [], total: 0 });
    api.saveMappings.and.resolveTo({ ...draft, workingRevision: 3 });
    api.approveCrosswalk.and.resolveTo({ ...draft, workingRevision: 3, approvedRevision: 3 });
    api.listCrosswalks.and.resolveTo({ records: [], total: 0 });
    await component.openCrosswalk(draft);
    expect(component.crosswalkUsage).toEqual(usage);
    expect(component.view).toBe('crosswalk-editor');
    const search = { q: 'Physics', status: 'draft', offset: 50 };
    await component.onMappingSearchChanged(search);
    const change = { op: 'remove' as const, localEntryId: 'e1', figshareCategoryId: 'cat1' };
    await component.onMappingRemoved(change);
    expect(api.saveMappings).toHaveBeenCalledWith('x1', { revision: 2, changes: [change] });
    expect(api.listMappings.calls.mostRecent().args).toEqual(['x1', { ...search, limit: 50 }]);

    await component.approveCrosswalk(component.activeCrosswalk!.workingRevision);
    expect(api.approveCrosswalk).toHaveBeenCalledWith('x1', 3);
    expect(component.activeCrosswalk?.approvedRevision).toBe(3);
    expect(api.listCrosswalks).toHaveBeenCalled();
    component.closeCrosswalkEditor();
    expect(component.view).toBe('crosswalks');
    expect(component.activeCrosswalk).toBeNull();
  });

  it('refreshes the crosswalk list only after a successful deletion', async () => {
    const draft = { id: 'x1' } as FigshareCrosswalkSummary;
    api.deleteCrosswalk.and.rejectWith({ status: 409 });
    await component.deleteCrosswalk(draft);
    expect(component.error).toContain('could not be completed');
    expect(api.listCrosswalks).not.toHaveBeenCalled();

    api.deleteCrosswalk.and.resolveTo();
    api.listCrosswalks.and.resolveTo({ records: [], total: 0 });
    await component.deleteCrosswalk(draft);
    expect(api.deleteCrosswalk).toHaveBeenCalledWith('x1');
    expect(component.error).toBe('');
    expect(component.message).toContain('Both vocabularies were left intact');
    expect(api.listCrosswalks).toHaveBeenCalledTimes(1);
  });

  it('renders stored timestamps in the shared admin display format', () => {
    expect(component.formatDate('2026-07-28T05:17:04.771Z')).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    expect(component.formatDate(null)).toBe('');
    expect(component.formatDate('not-a-date')).toBe('not-a-date');
  });

  it('maps catalogue scopes onto translation keys rather than showing the raw value', () => {
    expect(component.scopeLabelKey('account')).toBe('figshare-vocab-scope-account');
    expect(component.scopeLabelKey('public')).toBe('figshare-vocab-scope-public');
  });

  it('saves an added target against the working revision and reloads the page', async () => {
    component.activeCrosswalk = { id: 'crosswalk-1', workingRevision: 2 } as any;
    (api as any).saveMappings = jasmine
      .createSpy('saveMappings')
      .and.resolveTo({ id: 'crosswalk-1', workingRevision: 3 } as any);
    (api as any).listMappings = jasmine.createSpy('listMappings').and.resolveTo({ records: [], total: 0 });
    component.crosswalkError = 'a previous failure';

    await component.onMappingAdded({ op: 'add', localEntryId: 'entry-1', figshareCategoryId: 'cat-9' });

    expect((api as any).saveMappings).toHaveBeenCalledWith('crosswalk-1', {
      revision: 2,
      changes: [{ op: 'add', localEntryId: 'entry-1', figshareCategoryId: 'cat-9' }],
    });
    // The first edit of an approved crosswalk forks a revision server-side.
    expect(component.activeCrosswalk?.workingRevision).toBe(3);
    expect(component.crosswalkMessage).toBe('Target added to the working revision.');
    expect(component.crosswalkError).toBe('');
    expect(component.crosswalkSaving).toBeFalse();
    expect((api as any).listMappings).toHaveBeenCalled();
  });

  it('surfaces a save failure without clearing the working revision', async () => {
    component.activeCrosswalk = { id: 'crosswalk-1', workingRevision: 2 } as any;
    (api as any).saveMappings = jasmine.createSpy('saveMappings').and.rejectWith({ status: 409 });

    await component.onMappingAdded({ op: 'add', localEntryId: 'entry-1', figshareCategoryId: 'cat-9' });

    expect(component.crosswalkError).toBe('The request could not be completed. Please try again.');
    expect(component.crosswalkMessage).toBe('');
    expect(component.activeCrosswalk?.workingRevision).toBe(2);
  });

  it('clears a stale banner and marks the row busy while a clone runs', async () => {
    const source = { id: 'source-1', displayName: 'Taxonomy' } as any;
    let busyDuringCall = '';
    (api as any).cloneSource = jasmine.createSpy('cloneSource').and.callFake(async () => {
      busyDuringCall = component.busySourceId;
      return { localVocabularyId: 'local-1', crosswalkId: 'crosswalk-1', entries: 12 };
    });
    api.listCrosswalks.and.resolveTo({ records: [], total: 0 });
    component.error = 'a previous failure';

    await component.cloneSource(source);

    expect(busyDuringCall).toBe('source-1');
    expect(component.busySourceId).toBe('');
    expect(component.error).toBe('');
    expect(component.message).toContain('Editable clone created');
  });
  it('hides empty all-zero statistics and retains them when any list has records', () => {
    expect(component.showStatistics).toBeFalse();
    component.sourceTotal = 1;
    expect(component.showStatistics).toBeTrue();
    component.sourceTotal = 0;
    component.syncRuns = [{ id: 'run' }] as any;
    expect(component.showStatistics).toBeTrue();
  });
});
