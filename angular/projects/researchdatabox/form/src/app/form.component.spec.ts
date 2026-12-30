import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { Location } from '@angular/common';
import { filter, firstValueFrom, take, timeout } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { ConfigService, TranslationService } from '@researchdatabox/portal-ng-common';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Store } from '@ngrx/store';
import { FormComponent } from './form.component';
import { FormConfigFrame, FormStatus } from '@researchdatabox/sails-ng-common';
import { RecordActionResult } from '@researchdatabox/portal-ng-common';
import { SimpleInputComponent } from './component/simple-input.component';
import { CheckboxInputComponent } from './component/checkbox-input.component';
import { DropdownInputComponent } from './component/dropdown-input.component';
import { RadioInputComponent } from './component/radio-input.component';
import { GroupFieldComponent } from './component/group.component';
import { DeleteButtonComponent } from './component/delete-button.component';
import { SaveButtonComponent } from './component/save-button.component';
import { SaveStatusComponent } from './component/save-status.component';
import english from '../../../../../../language-defaults/en/translation.json';
import {
  createFormAndWaitForReady,
  createTestbedModule,
  DynamicAssetOptions,
  ensureApplicationRefFormComponent,
  setUpDynamicAssets,
} from './helpers.spec';
import * as FormActions from './form-state/state/form.actions';
import { FormService } from './form.service';
import { GenerationProvenanceStoreService } from './generation/generation-provenance-store.service';
import { FormServerSyncService, ServerSyncResult } from './form-server-sync.service';
import { CustomSetValueControl } from './form-state/custom-set-value.control';
import {
  FormComponentEventBus,
  createFormDeleteRequestedEvent,
  createFieldValueChangedEvent,
  createFormDeleteSuccessEvent,
  createFormSaveExecuteEvent,
  createFormSaveSuccessEvent,
  createFormStatusDirtyRequestEvent,
  createFormValidationGroupsChangeRequestEvent,
  FormComponentEventType,
  FormRedirectRequestedEvent,
  FormSaveFailureEvent,
  FormSaveSuccessEvent,
  FormStateFacade,
  FormValidationBroadcastEvent,
  selectPending,
  selectStatus,
} from './form-state';

function persistedSaveResponse(overrides: Record<string, unknown> = {}): any {
  return {
    success: true,
    outcome: 'saved',
    isComplete: () => true,
    wasPersisted: () => true,
    ...overrides,
  };
}

function staleSaveResponse(overrides: Partial<RecordActionResult> = {}): RecordActionResult {
  const result = new RecordActionResult();
  result.success = false;
  result.oid = 'oid-123';
  result.outcome = 'not-saved';
  result.requestId = '11111111-1111-4111-8111-111111111111';
  result.concurrencyOutcome = 'stale';
  result.metadata = { title: 'Latest title' };
  result.problems = [
    {
      kind: 'conflict',
      phase: 'persistence',
      issues: [{ code: 'record-revision-stale', message: 'The record changed.' }],
    },
  ];
  result.concurrency = {
    revision: 5,
    currentRevision: 5,
    entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
    formFingerprint: 'sha256:form_1',
  };
  return Object.assign(result, overrides);
}

function retryFailureResponse(outcome: 'not-saved' | 'unknown'): RecordActionResult {
  const result = new RecordActionResult();
  result.success = false;
  result.oid = 'oid-123';
  result.outcome = outcome;
  result.requestId = '22222222-2222-4222-8222-222222222222';
  result.concurrencyOutcome = outcome === 'unknown' ? 'unknown' : 'none';
  result.problems =
    outcome === 'unknown'
      ? [{ kind: 'system', phase: 'response', issues: [{ code: 'save-outcome-unknown', message: 'Reload required.' }] }]
      : [
          {
            kind: 'validation',
            phase: 'pre-save',
            issues: [{ code: 'title-invalid', message: 'Fix title.', field: 'title' }],
          },
        ];
  return result;
}

function conflictSaveResponse(
  concurrencyOutcome: 'precondition-required' | 'form-changed' | 'deleted' | 'authorization-lost',
  overrides: Partial<RecordActionResult> = {}
): RecordActionResult {
  const result = new RecordActionResult();
  result.success = false;
  result.oid = concurrencyOutcome === 'authorization-lost' ? '' : 'oid-123';
  result.outcome = 'not-saved';
  result.requestId = '33333333-3333-4333-8333-333333333333';
  result.concurrencyOutcome = concurrencyOutcome;
  result.metadata = null;
  result.problems = [
    {
      kind: concurrencyOutcome === 'authorization-lost' ? 'authorization' : 'conflict',
      phase: 'pre-save',
      issues: [
        {
          code:
            concurrencyOutcome === 'precondition-required'
              ? 'record-precondition-required'
              : concurrencyOutcome === 'form-changed'
                ? 'form-definition-changed'
                : concurrencyOutcome === 'deleted'
                  ? 'record-deleted'
                  : 'record-validation-edit-unauthorized',
          message: 'The save was rejected.',
        },
      ],
    },
  ];
  result.concurrency = {
    revision: 5,
    currentRevision: 5,
    entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
    formFingerprint: 'sha256:form_1',
  };
  return Object.assign(result, overrides);
}

async function createConcurrencyTestForm(
  includeDelete = false,
  serverSyncOnSave?: FormConfigFrame['serverSyncOnSave'],
  oid = 'oid-123',
  extraComponents: FormConfigFrame['componentDefinitions'] = []
) {
  const result = await createFormAndWaitForReady(
    {
      name: 'concurrency-rebase',
      type: 'rdmp',
      serverSyncOnSave,
      componentDefinitions: [
        {
          name: 'title',
          model: { class: 'SimpleInputModel', config: { value: 'Loaded title' } },
          component: { class: 'SimpleInputComponent' },
        },
        {
          name: 'notes',
          model: { class: 'SimpleInputModel', config: { value: 'Loaded notes' } },
          component: { class: 'SimpleInputComponent' },
        },
        ...(includeDelete
          ? [
              {
                name: 'delete',
                component: { class: 'DeleteButtonComponent' as const, config: { label: 'Delete' } },
              },
            ]
          : []),
        ...extraComponents,
      ],
    },
    {
      oid,
      recordType: 'rdmp',
      editMode: true,
      formName: 'rdmp-draft',
      downloadAndCreateOnInit: false,
    },
    undefined,
    {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp',
          callable: key => {
            throw new Error(`Unexpected compiled form key '${key}'`);
          },
        },
      ],
    }
  );
  result.formComponent.formDefMap?.updateConcurrency({
    ...(oid ? { entityTag: `"rb-record-v1.4.${'a'.repeat(43)}"`, revision: 4 } : {}),
    formFingerprint: 'sha256:form_1',
  });
  (result.formComponent as any).captureLoadedRecordBaseline();
  return result;
}

describe('FormComponent', () => {
  let originalUrl: string;

  const setWindowSearch = (search?: string) => {
    const url = new URL(window.location.href);
    url.search = search ?? '';
    if (url.toString() !== window.location.href) {
      window.history.replaceState({}, '', url.toString());
    }
  };

  const setFormDebugUrl = (value?: string) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('formDebug');
    if (value) {
      url.searchParams.set('formDebug', value);
    }
    setWindowSearch(url.search);
  };

  const ensureDebugPanelOpen = async (fixture: {
    nativeElement: HTMLElement;
    detectChanges: () => void;
    whenStable: () => Promise<any>;
  }) => {
    const launchButton = fixture.nativeElement.querySelector('.rb-form-debug-launch') as HTMLButtonElement | null;
    if (launchButton) {
      launchButton.click();
      fixture.detectChanges();
      await fixture.whenStable();
    }
  };

  beforeAll(() => {
    originalUrl = window.location.href;
  });

  beforeEach(async () => {
    setWindowSearch('');
    const { translationService } = await createTestbedModule({
      declarations: {
        SimpleInputComponent: SimpleInputComponent,
        GroupFieldComponent: GroupFieldComponent,
        DeleteButtonComponent,
        SaveButtonComponent,
        SaveStatusComponent,
      },
    });
    Object.assign(translationService.translationMap, {
      '@dmpt-form-saving': english['@dmpt-form-saving'],
      '@dmpt-form-save-schema-warning': english['@dmpt-form-save-schema-warning'],
      '@dmpt-form-save-warning-update': english['@dmpt-form-save-warning-update'],
      '@form-conflict-stale-title': 'This record has changed',
      '@form-conflict-reviewing-message': english['@form-conflict-reviewing-message'],
      '@form-conflict-stale-message': 'Your edits are still available.',
      '@form-conflict-review-action': 'Review changes',
      '@form-conflict-discard-action': 'Reload latest and discard mine',
      '@form-conflict-export-action': 'Download my edits',
      '@form-conflict-load-current-form-action': 'Load current form',
      '@form-conflict-review-heading': 'Review changes',
      '@form-conflict-review-instructions': 'Choose which value to keep.',
      '@form-conflict-whole-repeatable': 'Whole repeatable',
      '@form-conflict-whole-repeatable-help': 'Resolve this list as one value.',
      '@form-conflict-mine': 'Mine',
      '@form-conflict-latest': 'Latest',
      '@form-conflict-save-resolution': 'Save resolved changes',
      '@form-conflict-choices-required': 'Choose every value.',
      '@form-conflict-discard-warning-title': 'Discard your edits?',
      '@form-conflict-discard-warning-message': 'Reload and permanently discard your unsaved edits?',
      '@form-conflict-discard-warning-confirm': 'Discard my edits',
      '@form-conflict-discard-warning-cancel': 'Keep editing',
      '@form-conflict-navigation-warning': 'Leaving will discard unresolved changes.',
    });
  });

  afterEach(() => {
    setWindowSearch('');
  });

  afterAll(() => {
    window.history.replaceState({}, '', originalUrl);
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(FormComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  for (const layout of ['DefaultLayout', 'InlineLayout'] as const) {
    for (const editMode of [false, true]) {
      it(`renders a blank Required input in ${layout} in ${editMode ? 'Edit' : 'View'} mode`, async () => {
        const { fixture, formComponent } = await createFormAndWaitForReady(
          {
            name: 'explicit-mode-required',
            componentDefinitions: [
              {
                name: 'answer',
                constraints: { allowModes: ['edit', 'view'] },
                layout: { class: layout, config: { label: 'Answer' } },
                component: { class: 'SimpleInputComponent' },
                model: { class: 'SimpleInputModel', config: { value: '', validators: [{ class: 'required' }] } },
              },
            ],
          },
          {
            oid: 'separate-fixture',
            recordType: 'rdmp',
            editMode,
            formName: 'explicit-mode-required',
            downloadAndCreateOnInit: false,
          }
        );
        const root = fixture.nativeElement as HTMLElement;
        const input = root.querySelector('input[type=text]') as HTMLInputElement;
        expect(input.readOnly).toBe(!editMode);
        expect(input.hasAttribute('required')).toBe(editMode);
        expect(input.hasAttribute('aria-required')).toBe(editMode);
        expect(input.hasAttribute('aria-invalid')).toBe(editMode);
        expect(input.hasAttribute('aria-describedby')).toBe(editMode);
        expect(formComponent.form?.get('answer')?.hasError('required')).toBe(editMode);
        if (editMode) {
          input.dispatchEvent(new FocusEvent('blur'));
          await fixture.whenStable();
        }
        expect(!!root.querySelector('redbox-field-error-summary [data-validation-error-message]')).toBe(editMode);
        formComponent.form?.get('answer')?.setValue('Filled answer');
        await fixture.whenStable();
        expect(input.value).toBe('Filled answer');
        expect(input.hasAttribute('aria-invalid')).toBeFalse();
      });
    }
  }

  it('prepares the preview answer before field help and reports confirmed programmatic focus', async () => {
    const { fixture } = await createFormAndWaitForReady({
      name: 'preview-focus',
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel' },
          layout: { class: 'DefaultLayout', config: { label: 'Title', helpText: 'Enter a title' } },
        },
      ],
    });
    const form = fixture.componentInstance;
    Object.assign(form, { previewMode: true, previewToken: 'preview-fixture' });
    const field = fixture.nativeElement.querySelector('[data-form-field="title"]') as HTMLElement;
    const pointer = '/componentDefinitions/0';
    field.dataset['formDefinitionPointer'] = pointer;
    const help = field.querySelector('button')!;
    const answer = field.querySelector('input')!;
    const post = spyOn<any>(form, 'postPreviewMessage');
    expect(help.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const send = (details: Record<string, unknown>) =>
      form.receivePreviewMessage(
        new MessageEvent('message', {
          source: window.parent,
          origin: window.location.origin,
          data: { channel: 'redbox-form-preview', token: 'preview-fixture', ...details },
        })
      );
    await send({ type: 'revealField', name: 'title', pointer, request: 0 });
    expect(post).toHaveBeenCalledOnceWith('fieldSelected', { pointer });
    expect(answer.hasAttribute('data-preview-focus-target')).toBeFalse();
    expect(document.activeElement).not.toBe(answer);
    post.calls.reset();
    await send({ type: 'focusField', name: 'title', request: 1 });

    expect(answer.dataset['previewFocusTarget']).toBe('1');
    expect(help.hasAttribute('data-preview-focus-target')).toBeFalse();
    expect(document.activeElement).not.toBe(answer);
    post.calls.reset();
    await send({ type: 'confirmFieldFocus', request: 1 });
    expect(post).not.toHaveBeenCalled();

    // A retained active element can be confirmed without a new focusin event.
    spyOn(form, 'previewFieldFocused').and.stub();
    answer.focus({ preventScroll: true });
    await send({ type: 'confirmFieldFocus', request: 1 });
    expect(post).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(post).toHaveBeenCalledOnceWith('focusSettled', { pointer });
    expect(document.activeElement).toBe(answer);
  });

  it('reports only the last preview field when keyboard focus moves quickly', async () => {
    const { fixture } = await createFormAndWaitForReady({
      name: 'preview-selection',
      componentDefinitions: ['title', 'description'].map(name => ({
        name,
        component: { class: 'SimpleInputComponent' },
        model: { class: 'SimpleInputModel' },
      })),
    });
    const form = fixture.componentInstance;
    Object.assign(form, { previewMode: true });
    const post = spyOn<any>(form, 'postPreviewMessage');
    const fields: NodeListOf<HTMLElement> = fixture.nativeElement.querySelectorAll('[data-form-field]');
    const [title, description] = [...fields].map((field, index) => {
      field.dataset['formDefinitionPointer'] = '/componentDefinitions/' + index;
      return field.querySelector('input')!;
    });

    // An inactive headless window can change activeElement without delivering focusin.
    const focusField = (input: HTMLInputElement) => {
      input.focus();
      expect(document.activeElement).toBe(input);
      input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    };
    focusField(title);
    focusField(description);
    expect(post).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(post).toHaveBeenCalledOnceWith('focusSettled', { pointer: '/componentDefinitions/1' });
    expect(document.activeElement).toBe(description);

    post.calls.reset();
    focusField(title);
    title.blur();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(post).not.toHaveBeenCalled();
  });

  for (const testCase of [
    {
      error: new HttpErrorResponse({ status: 404, url: '/default/rdmp/record/form/auto/deleted-oid' }),
      message: 'missing-record',
    },
    {
      error: new HttpErrorResponse({ status: 404, url: '/default/rdmp/record/metadata/deleted-oid' }),
      message: 'missing-record',
    },
    {
      error: new HttpErrorResponse({ status: 500, url: '/default/rdmp/record/form/auto/oid-1' }),
      message: 'form-load-error',
    },
    {
      error: new HttpErrorResponse({ status: 404, url: '/default/rdmp/dynamicAsset/formTemplates/rdmp' }),
      message: 'form-load-error',
    },
    { error: new HttpErrorResponse({ status: 404 }), message: 'form-load-error' },
    { error: new Error('Unable to initialize form components'), message: 'form-load-error' },
  ]) {
    it(`replaces the spinner with an alert for ${testCase.error.message}`, async () => {
      spyOn(TestBed.inject(FormService), 'downloadFormComponents').and.rejectWith(testCase.error);
      const fixture = TestBed.createComponent(FormComponent);
      fixture.componentInstance.oid.set('deleted-oid');
      fixture.autoDetectChanges();
      await fixture.whenStable();

      const element: HTMLElement = fixture.nativeElement;
      expect(element.querySelector('.rb-form-loading')).toBeNull();
      expect(element.querySelector('.rb-form-shell__main--loading')).toBeNull();
      expect(element.querySelector('[role="alert"]')?.textContent).toContain(
        TestBed.inject(TranslationService).t(testCase.message)
      );
      expect(fixture.componentInstance.componentsLoaded()).toBeFalse();
    });
  }

  it('keeps PDF readiness pending until a form without related sources has loaded', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    fixture.componentInstance.downloadAndCreateOnInit.set(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.getAttribute('data-rb-related-state')).toBe('pending');
    fixture.destroy();

    const loaded = await createFormAndWaitForReady({
      name: 'legacy',
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel' },
        },
      ],
    });
    expect(loaded.formComponent.componentsLoaded()).toBeTrue();
    expect(loaded.fixture.nativeElement.getAttribute('data-rb-related-state')).toBe('ready');
    loaded.fixture.destroy();
  });

  it('rejects a record save when a failed check names a missing field and has no visible message', async () => {
    const { formComponent } = await createFormAndWaitForReady({
      name: 'missing_validation_target',
      validators: [
        {
          class: 'different-values',
          config: { controlNames: ['first', 'second'] },
          targetField: { dataModel: ['removed'] },
          message: 'Enter different answers.',
        },
      ],
      componentDefinitions: ['first', 'second'].map(name => ({
        name,
        component: { class: 'SimpleInputComponent' },
        model: { class: 'SimpleInputModel' },
      })),
    });
    const form = formComponent.form!;
    form.setValue({ first: 'same', second: 'same' });
    form.markAsDirty();
    expect(form.invalid).toBeTrue();
    expect(JSON.stringify(formComponent.getValidationErrors())).not.toContain('Enter different answers.');
    const dispatch = spyOn(formComponent['store'], 'dispatch').and.callThrough();
    await formComponent.saveForm();
    expect(
      dispatch.calls
        .allArgs()
        .some(
          ([action]) => Object.hasOwn(action, 'type') && Reflect.get(action, 'type') === '[Form] Submit Form Started'
        )
    ).toBeFalse();
    form.get('second')!.setValue('different');
    expect(form.valid).toBeTrue();
  });

  it('should render basic form config', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_1_event',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'hello world!',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);

    // Now run your expectations
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]');
    expect(inputElement).toBeTruthy();
    expect(compiled.classList.contains('redbox-form')).toBeTrue();
    expect(compiled.classList.contains('form')).toBeTrue();
  });

  it('retains an immutable loaded baseline and sends its exact tag, revision, and fingerprint', async () => {
    const formConfig: FormConfigFrame = {
      name: 'concurrency-load',
      type: 'rdmp',
      componentDefinitions: [
        {
          name: 'title',
          model: { class: 'SimpleInputModel', config: { value: 'Loaded title' } },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { formComponent } = await createFormAndWaitForReady(formConfig, {
      oid: 'oid-123',
      recordType: 'rdmp',
      editMode: true,
      formName: 'rdmp-draft',
      downloadAndCreateOnInit: false,
    });
    const loadedTag = `"rb-record-v1.4.${'a'.repeat(43)}"`;
    formComponent.formDefMap?.updateConcurrency({
      entityTag: loadedTag,
      revision: 4,
      formFingerprint: 'sha256:form_1',
    });
    (formComponent as any).captureLoadedRecordBaseline();

    const baseline = formComponent.recordBaseline();
    expect(baseline).toEqual(
      jasmine.objectContaining({
        oid: 'oid-123',
        recordType: 'rdmp',
        formName: 'rdmp-draft',
        metadata: { title: 'Loaded title' },
        entityTag: loadedTag,
        revision: 4,
        formFingerprint: 'sha256:form_1',
        trusted: true,
      })
    );
    expect(Object.isFrozen(baseline?.metadata)).toBeTrue();

    formComponent.form?.get('title')?.setValue('Local title');
    formComponent.form?.get('title')?.markAsDirty();
    expect(formComponent.recordBaseline()?.metadata['title']).toBe('Loaded title');
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      persistedSaveResponse({
        oid: 'oid-123',
        metadata: { title: 'Local title' },
        concurrency: {
          revision: 5,
          entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
          formFingerprint: 'sha256:form_1',
        },
      })
    );

    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { title: 'Local title' }, '', undefined, {
      entityTag: loadedTag,
      revision: 4,
      formFingerprint: 'sha256:form_1',
    });
    expect(formComponent.recordBaseline()).toEqual(
      jasmine.objectContaining({
        metadata: { title: 'Local title' },
        revision: 5,
        entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
      })
    );
    expect(formComponent.conflictState()).toBeNull();
  });

  it('captures base/local/latest conflict state without losing edits made in flight', async () => {
    const formConfig: FormConfigFrame = {
      name: 'concurrency-conflict',
      type: 'rdmp',
      componentDefinitions: [
        {
          name: 'title',
          model: { class: 'SimpleInputModel', config: { value: 'Loaded title' } },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { formComponent } = await createFormAndWaitForReady(formConfig, {
      oid: 'oid-123',
      recordType: 'rdmp',
      editMode: true,
      formName: 'rdmp-draft',
      downloadAndCreateOnInit: false,
    });
    const loadedTag = `"rb-record-v1.4.${'a'.repeat(43)}"`;
    formComponent.formDefMap?.updateConcurrency({
      entityTag: loadedTag,
      revision: 4,
      formFingerprint: 'sha256:form_1',
    });
    (formComponent as any).captureLoadedRecordBaseline();
    formComponent.form?.get('title')?.setValue('Sent title');
    formComponent.form?.get('title')?.markAsDirty();

    let resolveSave!: (value: RecordActionResult) => void;
    const updateSpy = spyOn(formComponent.recordService, 'update').and.callFake(
      () => new Promise<RecordActionResult>(resolve => (resolveSave = resolve))
    );
    const publishSpy = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
    const savePromise = formComponent.saveForm();
    await Promise.resolve();
    formComponent.form?.get('title')?.setValue('Edited while saving');
    formComponent.form?.get('title')?.markAsDirty();
    resolveSave(staleSaveResponse());
    await savePromise;

    expect(formComponent.form?.get('title')?.value).toBe('Edited while saving');
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.conflictState()).toEqual(
      jasmine.objectContaining({
        requestId: '11111111-1111-4111-8111-111111111111',
        base: { title: 'Loaded title' },
        local: { title: 'Edited while saving' },
        latest: { title: 'Latest title' },
        baseRevision: 4,
        latestRevision: 5,
        baseEntityTag: loadedTag,
        latestEntityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        baseFormFingerprint: 'sha256:form_1',
        latestFormFingerprint: 'sha256:form_1',
        status: 'stale',
        autoRetryAttempted: false,
      })
    );
    expect(formComponent.recordBaseline()?.metadata).toEqual({ title: 'Loaded title' });
    expect(publishSpy).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FORM_SAVE_FAILURE,
        error: '@form-conflict-stale-title',
      })
    );
  });

  it('keeps conflict state component-scoped and never creates it for unknown outcomes', () => {
    const firstFixture = TestBed.createComponent(FormComponent);
    const secondFixture = TestBed.createComponent(FormComponent);
    const first = firstFixture.componentInstance;
    const second = secondFixture.componentInstance;
    first.form = new FormGroup({ title: new FormControl('First local') });
    second.form = new FormGroup({ title: new FormControl('Second local') });
    first.oid.set('oid-first');
    second.oid.set('oid-second');
    (first as any).captureLoadedRecordBaseline();
    (second as any).captureLoadedRecordBaseline();

    (first as any).captureConflictResponse(staleSaveResponse({ oid: 'oid-first' }));
    const unknown = new RecordActionResult();
    unknown.outcome = 'unknown';
    unknown.concurrencyOutcome = 'unknown';
    (second as any).captureConflictResponse(unknown);
    (second as any).captureConflictResponse(staleSaveResponse({ oid: '' }));

    expect(first.conflictState()?.local).toEqual({ title: 'First local' });
    expect(second.conflictState()).toBeNull();
  });

  it('adopts latest state only through an explicit recovery decision', async () => {
    const formConfig: FormConfigFrame = {
      name: 'concurrency-adopt',
      type: 'rdmp',
      componentDefinitions: [
        {
          name: 'title',
          model: { class: 'SimpleInputModel', config: { value: 'Loaded title' } },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { formComponent } = await createFormAndWaitForReady(formConfig, {
      oid: 'oid-123',
      recordType: 'rdmp',
      editMode: true,
      formName: 'rdmp-draft',
      downloadAndCreateOnInit: false,
    });
    formComponent.formDefMap?.updateConcurrency({
      entityTag: `"rb-record-v1.4.${'a'.repeat(43)}"`,
      revision: 4,
      formFingerprint: 'sha256:form_1',
    });
    (formComponent as any).captureLoadedRecordBaseline();
    formComponent.form?.get('title')?.setValue('Mine');
    (formComponent as any).captureConflictResponse(staleSaveResponse());

    expect(formComponent.conflictState()).not.toBeNull();
    expect(formComponent.form?.get('title')?.value).toBe('Mine');
    expect(await formComponent.adoptLatestConflict('discard')).toBeTrue();
    expect(formComponent.form?.get('title')?.value).toBe('Latest title');
    expect(formComponent.form?.pristine).toBeTrue();
    expect(formComponent.conflictState()).toBeNull();
    expect(formComponent.recordBaseline()).toEqual(
      jasmine.objectContaining({ metadata: { title: 'Latest title' }, revision: 5 })
    );
  });

  it('does not clear an explicit discard conflict when a required replacement fails', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    (formComponent as any).captureConflictResponse(staleSaveResponse());
    spyOn((formComponent as any).serverSyncService, 'replaceWithServerMetadata').and.resolveTo({
      patched: ['notes'],
      skipped: [{ name: 'title', reason: 'set-failed' }],
    });

    expect(await formComponent.adoptLatestConflict('discard')).toBeFalse();
    expect(formComponent.conflictState()?.status).toBe('reviewing');
    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.recordBaseline()).toEqual(jasmine.objectContaining({ revision: 4 }));
  });

  it('does not let an obsolete async discard clear a replacement conflict or baseline', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    (formComponent as any).captureConflictResponse(staleSaveResponse());
    let finishSync!: (value: { patched: string[]; skipped: never[] }) => void;
    spyOn((formComponent as any).serverSyncService, 'replaceWithServerMetadata').and.returnValue(
      new Promise(resolve => {
        finishSync = resolve;
      })
    );
    const adoption = formComponent.adoptLatestConflict('discard');
    await Promise.resolve();
    const replacementConflict = {
      ...formComponent.conflictState()!,
      latestRevision: 6,
      status: 'stale' as const,
    };
    (formComponent as any).formConflictState.set(replacementConflict);
    const replacementBaseline = { ...formComponent.recordBaseline()!, revision: 6 };
    (formComponent as any).recordBaselineState.set(replacementBaseline);

    finishSync({ patched: ['title'], skipped: [] });

    expect(await adoption).toBeFalse();
    expect(formComponent.conflictState()).toBe(replacementConflict);
    expect(formComponent.recordBaseline()).toBe(replacementBaseline);
  });

  it('always mounts the accessible conflict presenter, keeps controls usable, and confirms discard', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    const shell = fixture.nativeElement as HTMLElement;
    expect(shell.querySelector('redbox-form-conflict-presenter')).not.toBeNull();
    expect((shell.querySelector('.rb-form-conflict') as HTMLElement).hidden).toBeTrue();

    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Latest title', notes: 'Loaded notes' } })
    );
    await formComponent.saveForm();
    fixture.detectChanges();

    const banner = shell.querySelector('.rb-form-conflict') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner.querySelector('[role="alert"]')).not.toBeNull();
    expect(banner.textContent).toContain('This record has changed');
    const titleInput = shell.querySelector('input[type="text"]') as HTMLInputElement;
    expect(titleInput.disabled).toBeFalse();
    titleInput.value = 'Still editing';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(formComponent.form?.get('title')?.value).toBe('Still editing');

    const reviewButton = Array.from(banner.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Review changes')
    ) as HTMLButtonElement;
    reviewButton.click();
    fixture.detectChanges();
    expect(shell.querySelector('.rb-form-conflict-review[role="region"]')).not.toBeNull();
    expect(shell.querySelectorAll('.rb-form-conflict-review input[type="radio"]')).toHaveSize(2);

    const discardButton = Array.from(banner.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Reload latest')
    ) as HTMLButtonElement;
    discardButton.click();
    fixture.detectChanges();
    const dialog = shell.querySelector('redbox-confirmation-dialog .modal') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('permanently discard');
    const confirmButton = dialog.querySelector('.btn-danger') as HTMLButtonElement;
    confirmButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(formComponent.form?.get('title')?.value).toBe('Latest title');
    expect(formComponent.conflictState()).toBeNull();
    expect((shell.querySelector('.rb-form-conflict') as HTMLElement).hidden).toBeTrue();
  });

  for (const replacementOid of ['oid-123', 'replacement-oid']) {
    it(`isolates pending manual conflict resolution when reloading ${replacementOid}`, async () => {
      const { fixture, formComponent } = await createConcurrencyTestForm();
      formComponent.form!.get('title')!.setValue('Old local title');
      formComponent.form!.markAsDirty();
      const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
        staleSaveResponse({ metadata: { title: 'Old latest title', notes: 'Loaded notes' } })
      );
      await formComponent.saveForm();
      formComponent.reviewConflictChanges();
      const oldReview = formComponent.conflictReview()!;

      let finishOld!: (result: ServerSyncResult) => void;
      let finishNew!: (result: ServerSyncResult) => void;
      const oldSync = new Promise<ServerSyncResult>(resolve => {
        finishOld = resolve;
      });
      const newSync = new Promise<ServerSyncResult>(resolve => {
        finishNew = resolve;
      });
      const sync = TestBed.inject(FormServerSyncService);
      const apply = sync.applyServerMetadata.bind(sync);
      let syncCalls = 0;
      const syncSpy = spyOn(sync, 'applyServerMetadata').and.callFake((...args) => {
        syncCalls += 1;
        return syncCalls === 1 ? oldSync : syncCalls === 2 ? newSync : apply(...args);
      });
      const oldResolution = formComponent.submitManualConflictResolution({ [oldReview.items[0].id]: 'mine' });
      expect(formComponent.manualConflictResolutionPending()).toBeTrue();
      const pending = TestBed.inject(Store).selectSignal(selectPending);
      expect(pending()).toContain('submitForm');

      const formService = TestBed.inject(FormService);
      const createComponents = formService.createFormComponentsMap.bind(formService);
      spyOn(formService, 'createFormComponentsMap').and.callFake(async (...args) => {
        const map = await createComponents(...args);
        map.updateConcurrency({
          entityTag: `"rb-record-v1.4.${'a'.repeat(43)}"`,
          revision: 4,
          formFingerprint: 'sha256:form_1',
        });
        return map;
      });
      formComponent.oid.set(replacementOid);
      await formComponent.downloadAndCreateFormComponents({
        name: 'concurrency-rebase',
        type: 'rdmp',
        componentDefinitions: [
          {
            name: 'title',
            model: { class: 'SimpleInputModel', config: { value: 'New base title' } },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'notes',
            model: { class: 'SimpleInputModel', config: { value: 'New notes' } },
            component: { class: 'SimpleInputComponent' },
          },
        ],
      });
      expect(formComponent.manualConflictResolutionPending()).toBeFalse();
      expect(pending()).not.toContain('submitForm');

      formComponent.form!.get('title')!.setValue('New local title');
      formComponent.form!.markAsDirty();
      update.and.resolveTo(
        staleSaveResponse({
          oid: replacementOid,
          metadata: { title: 'New latest title', notes: 'New notes' },
        })
      );
      await formComponent.saveForm();
      formComponent.reviewConflictChanges();
      const newReview = formComponent.conflictReview()!;
      update.and.resolveTo(
        RecordActionResult.fromResponse(
          {
            meta: {
              oid: replacementOid,
              outcome: 'saved',
              metadata: { title: 'New local title', notes: 'New notes' },
              concurrency: {
                revision: 6,
                entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
                formFingerprint: 'sha256:form_1',
              },
            },
          },
          200
        )
      );
      const newResolution = formComponent.submitManualConflictResolution({ [newReview.items[0].id]: 'mine' });
      const replacementConflict = formComponent.conflictState();
      expect(syncSpy).toHaveBeenCalledTimes(2);
      expect(formComponent.manualConflictResolutionPending()).toBeTrue();

      finishOld({ patched: [], skipped: [] });
      expect(await oldResolution).toBeFalse();
      expect(formComponent.manualConflictResolutionPending()).toBeTrue();
      expect(pending()).toEqual(['submitForm']);
      expect(formComponent.conflictState()).toBe(replacementConflict);
      expect(formComponent.form!.get('title')!.value).toBe('New local title');

      finishNew({ patched: [], skipped: [] });
      expect(await newResolution).toBeTrue();
      expect(formComponent.manualConflictResolutionPending()).toBeFalse();
      expect(update).toHaveBeenCalledTimes(3);
      expect(formComponent.recordBaseline()?.oid).toBe(replacementOid);
      expect(formComponent.conflictState()).toBeNull();
      fixture.destroy();
    });
  }

  it('saves from the conflict review panel and shows diagnostics from the new attempt', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm(true, undefined, 'oid-123', [
      { name: 'save_status', component: { class: 'SaveStatusComponent' } },
    ]);
    const shell: HTMLElement = fixture.nativeElement;
    const facade = TestBed.inject(FormStateFacade);
    const deleteButton = shell.querySelector<HTMLButtonElement>('.rb-form-delete-button button')!;
    const title = formComponent.form!.get('title')!;
    title.setValue('Mine');
    title.markAsDirty();
    formComponent.form?.get('notes')?.setValue('My local notes');
    formComponent.form?.get('notes')?.markAsDirty();
    let finishTitleWrite!: () => void;
    const titleWrite = new Promise<void>(resolve => {
      finishTitleWrite = resolve;
    });
    const setCustomValue = jasmine
      .createSpy<CustomSetValueControl<string>['setCustomValue']>('setCustomValue')
      .and.callFake(async (value, options) => {
        await titleWrite;
        title.setValue(value, options);
      });
    Object.assign(title, { setCustomValue });
    let completeRetry!: (response: RecordActionResult) => void;
    const retry = new Promise<RecordActionResult>(resolve => {
      completeRetry = resolve;
    });
    let notifyRetryStarted!: () => void;
    const retryStarted = new Promise<void>(resolve => {
      notifyRetryStarted = resolve;
    });
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Latest title', notes: 'Loaded notes' } })
    );

    TestBed.inject(Store).dispatch(FormActions.submitForm({}));
    await fixture.whenStable();
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(shell.querySelector('.rb-form-save-status.alert-danger')?.textContent).toContain('This record has changed');
    expect(deleteButton.disabled).toBeFalse();
    const initialAttempt = facade.submissionAttempt();
    updateSpy.and.callFake(() => {
      notifyRetryStarted();
      return retry;
    });

    shell.querySelector<HTMLButtonElement>('.rb-form-conflict__actions button.btn-primary')!.click();
    fixture.detectChanges();
    const choices = shell.querySelectorAll<HTMLInputElement>('.rb-form-conflict-review input[type="radio"]');
    expect(choices).toHaveSize(2);
    choices[1].click();
    fixture.detectChanges();
    const resolveConflict = spyOn(formComponent, 'submitManualConflictResolution').and.callThrough();
    shell.querySelector<HTMLButtonElement>('.rb-form-conflict-review__submit button')!.click();
    await fixture.whenStable();

    expect(setCustomValue).toHaveBeenCalledWith('Latest title', { emitEvent: false });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(facade.submissionAttempt()).toBe(initialAttempt + 1);
    expect(shell.querySelector('.rb-form-save-status.alert-danger')).toBeNull();
    expect(shell.querySelector('.rb-form-save-status.alert-info')?.textContent).toContain(english['@dmpt-form-saving']);
    expect(deleteButton.disabled).toBeTrue();

    finishTitleWrite();
    await retryStarted;
    await fixture.whenStable();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(facade.submissionAttempt()).toBe(initialAttempt + 1);
    expect(shell.querySelector('.rb-form-save-status.alert-danger')).toBeNull();
    expect(shell.querySelector('.rb-form-save-status.alert-info')?.textContent).toContain(english['@dmpt-form-saving']);

    const requestId = '22222222-2222-4222-8222-222222222222';
    completeRetry(
      persistedSaveResponse({
        oid: 'oid-123',
        outcome: 'saved-with-warnings',
        isComplete: () => false,
        requestId,
        metadata: { title: 'Latest title', notes: 'My local notes' },
        concurrency: {
          revision: 6,
          entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
          formFingerprint: 'sha256:form_1',
          resolution: 'client-manually-resolved',
          resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
        },
        problems: [
          { kind: 'processing', phase: 'post-save', issues: [{ message: 'Indexing failed' }] },
          { kind: 'validation', source: 'schema', phase: 'schema', issues: [{ message: 'Type mismatch' }] },
          { kind: 'validation', source: 'advisory', phase: 'pre-save', issues: [{ message: 'Consider a FoR code' }] },
        ],
      })
    );
    expect(await resolveConflict.calls.mostRecent().returnValue).toBeTrue();
    await fixture.whenStable();

    expect(facade.isSaving()).toBeFalse();
    const warnings = Array.from(
      shell.querySelectorAll('.rb-form-save-status.alert-warning'),
      warning => warning.textContent
    );
    expect(warnings).toEqual([
      jasmine.stringContaining('some follow-up processing could not be completed'),
      jasmine.stringContaining('schema check reported a problem'),
    ]);
    expect(warnings.every(warning => warning?.includes(requestId))).toBeTrue();
    expect(shell.querySelector('.rb-form-save-status.alert-info li')?.textContent).toContain('Consider a FoR code');

    expect(updateSpy).toHaveBeenCalledTimes(2);
    const manualArgs = updateSpy.calls.argsFor(1);
    expect(manualArgs).toEqual([
      'oid-123',
      { title: 'Latest title', notes: 'My local notes' },
      '',
      undefined,
      {
        entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        revision: 5,
        formFingerprint: 'sha256:form_1',
        resolution: 'client-manually-resolved',
        resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
      },
    ]);
    expect(manualArgs[4]).toBeDefined();
    expect(Object.hasOwn(manualArgs[4]!, 'force')).toBeFalse();
    expect(formComponent.conflictState()).toBeNull();
    expect(formComponent.recordBaseline()?.metadata).toEqual({ title: 'Latest title', notes: 'My local notes' });
  });

  it('reports a failed field setter while preparing a conflict resolution and allows retry', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm(true, undefined, 'oid-123', [
      { name: 'save_status', component: { class: 'SaveStatusComponent' } },
    ]);
    const shell: HTMLElement = fixture.nativeElement;
    const facade = TestBed.inject(FormStateFacade);
    const title = formComponent.form!.get('title')!;
    title.setValue('Mine');
    title.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Latest title', notes: 'Loaded notes' } })
    );
    TestBed.inject(Store).dispatch(FormActions.submitForm({}));
    await fixture.whenStable();
    expect(shell.querySelector('.rb-form-save-status.alert-danger')?.textContent).toContain('This record has changed');
    const initialAttempt = facade.submissionAttempt();

    formComponent.reviewConflictChanges();
    const item = formComponent.conflictReview()!.items[0];
    const setCustomValue = jasmine
      .createSpy<CustomSetValueControl<string>['setCustomValue']>('setCustomValue')
      .and.rejectWith(new Error('Title setter failed'));
    Object.assign(title, { setCustomValue });

    expect(await formComponent.submitManualConflictResolution({ [item.id]: 'latest' })).toBeFalse();
    await fixture.whenStable();

    expect(setCustomValue).toHaveBeenCalledWith('Latest title', { emitEvent: false });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(facade.submissionAttempt()).toBe(initialAttempt + 1);
    expect(facade.isSaving()).toBeFalse();
    expect(formComponent.manualConflictResolutionPending()).toBeFalse();
    expect(shell.querySelector('.rb-form-save-status.alert-info')).toBeNull();
    expect(shell.querySelector('.rb-form-save-status.alert-danger')?.textContent).toContain(
      english['@form-conflict-reviewing-message']
    );
    expect(shell.querySelector<HTMLButtonElement>('.rb-form-delete-button button')!.disabled).toBeFalse();

    setCustomValue.and.callFake(async (value, options) => {
      title.setValue(value, options);
    });
    updateSpy.and.resolveTo(
      persistedSaveResponse({
        oid: 'oid-123',
        metadata: { title: 'Latest title', notes: 'Loaded notes' },
      })
    );
    expect(await formComponent.submitManualConflictResolution({ [item.id]: 'latest' })).toBeTrue();
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(facade.isSaving()).toBeFalse();
    expect(formComponent.conflictState()).toBeNull();
  });

  it('accepts a new save submitted synchronously on manual retry success', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm(true);
    const title = formComponent.form!.get('title')!;
    title.setValue('Mine');
    title.markAsDirty();
    const saved = persistedSaveResponse({
      oid: 'oid-123',
      metadata: { title: 'Latest title', notes: 'Loaded notes' },
    });
    const followUpRequestId = '33333333-3333-4333-8333-333333333333';
    const update = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: saved.metadata })),
      Promise.resolve(saved),
      Promise.resolve({ ...saved, requestId: followUpRequestId })
    );
    await formComponent.saveForm();
    formComponent.reviewConflictChanges();
    const item = formComponent.conflictReview()!.items[0];
    const facade = TestBed.inject(FormStateFacade);
    const saved$ = TestBed.inject(FormComponentEventBus).select$(FormComponentEventType.FORM_SAVE_SUCCESS);
    const followUp = firstValueFrom(
      saved$.pipe(
        filter(event => event.requestId === followUpRequestId),
        timeout(1000)
      )
    );
    saved$.pipe(take(1)).subscribe(() => facade.submit({ force: true }));

    expect(await formComponent.submitManualConflictResolution({ [item.id]: 'latest' })).toBeTrue();
    await followUp;
    await fixture.whenStable();

    expect(update).toHaveBeenCalledTimes(3);
    expect(facade.isSaving()).toBeFalse();
    const shell: HTMLElement = fixture.nativeElement;
    expect(shell.querySelector<HTMLButtonElement>('.rb-form-delete-button button')!.disabled).toBeFalse();
  });

  it('settles a failed manual retry when a setter leaves an uncloneable value', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm(true);
    const title = formComponent.form!.get('title')!;
    title.setValue('Mine');
    title.markAsDirty();
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Latest title', notes: 'Loaded notes' } })
    );
    await formComponent.saveForm();
    formComponent.reviewConflictChanges();
    const item = formComponent.conflictReview()!.items[0];
    Object.assign(title, {
      async setCustomValue(_value, options) {
        title.setValue({ format: () => 'Uncloneable title' }, options);
        throw new Error('Title setter failed after writing');
      },
    } satisfies CustomSetValueControl<string>);
    const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
    const store = TestBed.inject(Store);

    expect(await formComponent.submitManualConflictResolution({ [item.id]: 'latest' })).toBeFalse();
    await fixture.whenStable();

    expect(update).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FORM_SAVE_FAILURE,
        error: '@record-save-not-dispatched',
      })
    );
    expect(formComponent.manualConflictResolutionPending()).toBeFalse();
    expect(store.selectSignal(selectStatus)()).toBe(FormStatus.READY);
    expect(store.selectSignal(selectPending)()).not.toContain('submitForm');
    const shell: HTMLElement = fixture.nativeElement;
    expect(shell.querySelector<HTMLButtonElement>('.rb-form-delete-button button')!.disabled).toBeFalse();
  });

  it('keeps the original baseline after invalid manual resolution and submits a corrected retry', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Latest title', notes: 'Loaded notes' } })),
      Promise.resolve(
        persistedSaveResponse({
          oid: 'oid-123',
          requestId: '22222222-2222-4222-8222-222222222222',
          metadata: { title: 'Mine', notes: 'Loaded notes' },
          concurrency: {
            revision: 6,
            entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
            formFingerprint: 'sha256:form_1',
            resolution: 'client-manually-resolved',
            resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
          },
        })
      )
    );

    await formComponent.saveForm();
    formComponent.reviewConflictChanges();
    const review = formComponent.conflictReview();
    const title = formComponent.form?.get('title');
    title?.setValidators(Validators.minLength(10));
    title?.updateValueAndValidity();

    const invalidResult = await formComponent.submitManualConflictResolution({ [review!.items[0].id]: 'mine' });

    expect(invalidResult).toBeFalse();
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(formComponent.form?.invalid).toBeTrue();
    expect(formComponent.conflictState()?.status).toBe('reviewing');
    expect(formComponent.recordBaseline()).toEqual(
      jasmine.objectContaining({
        metadata: { title: 'Loaded title', notes: 'Loaded notes' },
        revision: 4,
        entityTag: `"rb-record-v1.4.${'a'.repeat(43)}"`,
      })
    );

    title?.setValidators(Validators.minLength(3));
    title?.updateValueAndValidity();
    const correctedResult = await formComponent.submitManualConflictResolution({ [review!.items[0].id]: 'mine' });

    expect(correctedResult).toBeTrue();
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(updateSpy.calls.argsFor(1)[4]).toEqual(
      jasmine.objectContaining({
        entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        revision: 5,
        resolution: 'client-manually-resolved',
      })
    );
    expect(formComponent.conflictState()).toBeNull();
    expect(formComponent.recordBaseline()?.revision).toBe(6);
  });

  it('automatically rebases one ordinary no-overlap conflict against the latest exact tag', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const retryRequestId = '22222222-2222-4222-8222-222222222222';
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'Latest notes' } })),
      Promise.resolve(
        persistedSaveResponse({
          oid: 'oid-123',
          requestId: retryRequestId,
          metadata: { title: 'Mine', notes: 'Latest notes' },
          concurrency: {
            revision: 6,
            entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
            formFingerprint: 'sha256:form_1',
            resolution: 'client-auto-merged',
            resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
          },
        })
      )
    );

    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(updateSpy.calls.argsFor(1)).toEqual([
      'oid-123',
      { title: 'Mine', notes: 'Latest notes' },
      '',
      undefined,
      {
        entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        revision: 5,
        formFingerprint: 'sha256:form_1',
        resolution: 'client-auto-merged',
        resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
      },
    ]);
    expect(formComponent.saveResponse()?.requestId).toBe(retryRequestId);
    expect(formComponent.recordBaseline()).toEqual(
      jasmine.objectContaining({ metadata: { title: 'Mine', notes: 'Latest notes' }, revision: 6 })
    );
    expect(formComponent.conflictState()).toBeNull();
  });

  it('parks an automatic rebase when a required server control patch fails', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'Latest notes' } })
    );
    spyOn((formComponent as any).serverSyncService, 'applyServerMetadata').and.resolveTo({
      patched: ['title'],
      skipped: [{ name: 'notes', reason: 'set-failed' }],
    });
    const successEvents: FormSaveSuccessEvent[] = [];
    const successSub = TestBed.inject(FormComponentEventBus)
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .subscribe(event => successEvents.push(event));

    try {
      await formComponent.saveForm();

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(successEvents).toEqual([]);
      expect(formComponent.conflictState()?.status).toBe('reviewing');
      expect(formComponent.form?.dirty).toBeTrue();
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({ metadata: { title: 'Loaded title', notes: 'Loaded notes' }, revision: 4 })
      );
    } finally {
      successSub.unsubscribe();
    }
  });

  it('replans an automatic rebase without overwriting an edit made during asynchronous replacement', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'Latest notes' } })),
      Promise.resolve(
        persistedSaveResponse({
          oid: 'oid-123',
          metadata: { title: 'Mine after stale', notes: 'Latest notes' },
          concurrency: {
            revision: 6,
            entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
            formFingerprint: 'sha256:form_1',
          },
        })
      )
    );
    const serverSync = (formComponent as any).serverSyncService;
    const originalApply = serverSync.applyServerMetadata.bind(serverSync);
    let releaseReplacement!: () => void;
    let replacementStarted!: () => void;
    const replacementGate = new Promise<void>(resolve => (releaseReplacement = resolve));
    const started = new Promise<void>(resolve => (replacementStarted = resolve));
    let firstReplacement = true;
    spyOn(serverSync, 'applyServerMetadata').and.callFake(async (...args: any[]) => {
      if (firstReplacement) {
        firstReplacement = false;
        replacementStarted();
        await replacementGate;
      }
      return originalApply(...args);
    });

    const saving = formComponent.saveForm();
    await started;
    formComponent.form?.get('title')?.setValue('Mine after stale');
    formComponent.form?.get('title')?.markAsDirty();
    releaseReplacement();
    await saving;

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(updateSpy.calls.argsFor(1)[1]).toEqual({ title: 'Mine after stale', notes: 'Latest notes' });
    expect(formComponent.form?.value).toEqual({ title: 'Mine after stale', notes: 'Latest notes' });
    expect(formComponent.conflictState()).toBeNull();
  });

  it('returns a rejected automatic retry to an actionable review state', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const failureResponse = retryFailureResponse('not-saved');
    failureResponse.message = '@dmpt-form-invalid';
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'Latest notes' } })),
      Promise.resolve(failureResponse)
    );
    const publishSpy = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();

    await formComponent.saveForm();
    fixture.detectChanges();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(formComponent.conflictState()?.status).toBe('reviewing');
    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.saveResponse()?.outcome).toBe('not-saved');
    expect(fixture.nativeElement.textContent).toContain('Download my edits');
    expect(publishSpy).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FORM_SAVE_FAILURE,
        error: failureResponse.message,
        response: failureResponse,
      })
    );
  });

  it('requires reload after an unknown automatic retry without leaving recovery disabled', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'Latest notes' } })),
      Promise.resolve(retryFailureResponse('unknown'))
    );
    const publishSpy = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();

    await formComponent.saveForm();
    fixture.detectChanges();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(formComponent.conflictState()).toEqual(
      jasmine.objectContaining({ status: 'reviewing', retryRecovery: 'reload-required' })
    );
    expect(formComponent.recordBaseline()).toEqual(jasmine.objectContaining({ trusted: false }));
    expect(formComponent.recordBaseline()?.entityTag).toBeUndefined();
    expect(formComponent.recordBaseline()?.revision).toBeUndefined();
    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.manualConflictMergeAllowed).toBeFalse();
    expect(fixture.nativeElement.textContent).toContain('Download my edits');
    expect(fixture.nativeElement.textContent).toContain('Load current form');
    expect(publishSpy).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FORM_SAVE_FAILURE,
        error: '@dmpt-form-save-unknown-update',
      })
    );

    const recoverySteps: string[] = [];
    spyOn(formComponent, 'exportConflictLocalValues').and.callFake(() => {
      recoverySteps.push('export');
      (formComponent as any).conflictExportCompleted = true;
      return '{}';
    });
    spyOn<any>(formComponent, 'reloadWindow').and.callFake(() => recoverySteps.push('reload'));
    formComponent.reloadCurrentFormAfterConflict();
    expect(recoverySteps).toEqual(['export', 'reload']);
  });

  it('adopts latest without a retry when an ordinary local value is already current', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Mine', notes: 'Latest notes' } })
    );
    const successEvents: FormSaveSuccessEvent[] = [];
    const successSub = TestBed.inject(FormComponentEventBus)
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .subscribe(event => successEvents.push(event));

    try {
      await formComponent.saveForm();

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(formComponent.form?.value).toEqual({ title: 'Mine', notes: 'Latest notes' });
      expect(formComponent.form?.pristine).toBeTrue();
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({ metadata: { title: 'Mine', notes: 'Latest notes' }, revision: 5 })
      );
      expect(formComponent.conflictState()).toBeNull();
      expect(formComponent.saveResponse()?.concurrency?.resolution).toBe('already-current');
      expect(successEvents).toHaveSize(1);
      expect(successEvents[0].response?.concurrency?.resolution).toBe('already-current');
    } finally {
      successSub.unsubscribe();
    }
  });

  it('keeps already-current adoption actionable when sync reports an edit during replacement', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Mine', notes: 'Latest notes' } })
    );
    spyOn((formComponent as any).serverSyncService, 'applyServerMetadata').and.resolveTo({
      patched: ['notes'],
      skipped: [{ name: 'title', reason: 'local-edit-during-sync' }],
    });
    const successEvents: FormSaveSuccessEvent[] = [];
    const successSub = TestBed.inject(FormComponentEventBus)
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .subscribe(event => successEvents.push(event));

    try {
      await formComponent.saveForm();

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(successEvents).toEqual([]);
      expect(formComponent.conflictState()?.status).toBe('reviewing');
      expect(formComponent.recordBaseline()).toEqual(jasmine.objectContaining({ revision: 4 }));
      expect(formComponent.saveResponse()?.concurrency?.resolution).not.toBe('already-current');
    } finally {
      successSub.unsubscribe();
    }
  });

  it('advances the confirmed baseline and reports review when ordinary post-save sync fails', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const response = persistedSaveResponse({
      oid: 'oid-123',
      metadata: { title: 'Server-normalized', notes: 'Loaded notes' },
      concurrency: {
        revision: 5,
        entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        formFingerprint: 'sha256:form_1',
      },
    });
    const retryResponse = persistedSaveResponse({
      oid: 'oid-123',
      metadata: { title: 'Reviewed title', notes: 'Loaded notes' },
      concurrency: {
        revision: 6,
        entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
        formFingerprint: 'sha256:form_1',
      },
    });
    const update = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(response),
      Promise.resolve(retryResponse)
    );
    spyOn(TestBed.inject(FormServerSyncService), 'applyServerMetadata').and.returnValues(
      Promise.resolve({ patched: [], skipped: [{ name: 'title', reason: 'set-failed' }] }),
      Promise.resolve({ patched: [], skipped: [{ name: 'title', reason: 'unchanged' }] })
    );
    const successEvents: FormSaveSuccessEvent[] = [];
    const failureEvents: FormSaveFailureEvent[] = [];
    const eventBus = TestBed.inject(FormComponentEventBus);
    const successSub = eventBus
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .subscribe(event => successEvents.push(event));
    const failureSub = eventBus
      .select$(FormComponentEventType.FORM_SAVE_FAILURE)
      .subscribe(event => failureEvents.push(event));

    try {
      await formComponent.saveForm();

      expect(successEvents).toEqual([]);
      expect(failureEvents).toHaveSize(1);
      expect(failureEvents[0]).toEqual(
        jasmine.objectContaining({
          kind: 'server-sync-review',
          error: '@form-server-sync-review-message',
          response,
        })
      );
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({
          revision: 5,
          entityTag: response.concurrency.entityTag,
          metadata: response.metadata,
        })
      );
      expect(formComponent.form?.dirty).toBeTrue();
      expect(formComponent.saveResponse()).toBe(response);

      formComponent.form?.get('title')?.setValue('Reviewed title');
      await formComponent.saveForm();

      expect(update).toHaveBeenCalledTimes(2);
      expect(update.calls.argsFor(1)[4]).toEqual(response.concurrency);
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({
          revision: 6,
          entityTag: retryResponse.concurrency.entityTag,
          metadata: retryResponse.metadata,
        })
      );
      expect(successEvents).toHaveSize(1);
      expect(failureEvents).toHaveSize(1);
    } finally {
      successSub.unsubscribe();
      failureSub.unsubscribe();
    }
  });

  it('parks an already-current conflict when an edit arrives during adoption without publishing save success', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({ metadata: { title: 'Mine', notes: 'Latest notes' } })
    );
    const serverSync = (formComponent as any).serverSyncService;
    const originalApply = serverSync.applyServerMetadata.bind(serverSync);
    let releaseAdoption!: () => void;
    let adoptionStarted!: () => void;
    const adoptionGate = new Promise<void>(resolve => (releaseAdoption = resolve));
    const started = new Promise<void>(resolve => (adoptionStarted = resolve));
    spyOn(serverSync, 'applyServerMetadata').and.callFake(async (...args: any[]) => {
      adoptionStarted();
      await adoptionGate;
      return originalApply(...args);
    });
    const successEvents: FormSaveSuccessEvent[] = [];
    const failureEvents: FormSaveFailureEvent[] = [];
    const eventBus = TestBed.inject(FormComponentEventBus);
    const successSub = eventBus
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .subscribe(event => successEvents.push(event));
    const failureSub = eventBus
      .select$(FormComponentEventType.FORM_SAVE_FAILURE)
      .subscribe(event => failureEvents.push(event));

    try {
      const saving = formComponent.saveForm();
      await started;
      formComponent.form?.get('title')?.setValue('Edited during adoption');
      formComponent.form?.get('title')?.markAsDirty();
      releaseAdoption();
      await saving;

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(successEvents).toHaveSize(0);
      expect(failureEvents).toHaveSize(1);
      expect(failureEvents[0].error).toBe('@form-conflict-reviewing-message');
      expect(formComponent.conflictState()?.status).toBe('reviewing');
      expect(formComponent.form?.dirty).toBeTrue();
      expect(formComponent.form?.get('title')?.value).toBe('Edited during adoption');
      expect(formComponent.saveResponse()?.outcome).toBe('not-saved');
      expect(formComponent.saveResponse()?.concurrency?.resolution).not.toBe('already-current');
    } finally {
      successSub.unsubscribe();
      failureSub.unsubscribe();
    }
  });

  it('hands a second race to review without a third automatic request, then resubmits a manual resolution', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'First latest' } })),
      Promise.resolve(
        staleSaveResponse({
          requestId: '22222222-2222-4222-8222-222222222222',
          metadata: { title: 'Loaded title', notes: 'Second latest' },
          concurrency: {
            revision: 6,
            currentRevision: 6,
            entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
            formFingerprint: 'sha256:form_1',
            resolution: 'client-auto-merged',
            resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
          },
        })
      ),
      Promise.resolve(
        persistedSaveResponse({
          oid: 'oid-123',
          requestId: '33333333-3333-4333-8333-333333333333',
          metadata: { title: 'Mine', notes: 'Second latest' },
          concurrency: {
            revision: 7,
            entityTag: `"rb-record-v1.7.${'d'.repeat(43)}"`,
            formFingerprint: 'sha256:form_1',
            resolution: 'client-manually-resolved',
            resolutionOfRequestId: '22222222-2222-4222-8222-222222222222',
          },
        })
      )
    );

    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(formComponent.conflictState()).toEqual(
      jasmine.objectContaining({
        requestId: '22222222-2222-4222-8222-222222222222',
        base: { title: 'Loaded title', notes: 'First latest' },
        local: { title: 'Mine', notes: 'First latest' },
        latest: { title: 'Loaded title', notes: 'Second latest' },
        baseRevision: 5,
        latestRevision: 6,
        status: 'reviewing',
        autoRetryAttempted: true,
      })
    );

    expect(formComponent.conflictReview()?.items).toHaveSize(0);
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(await formComponent.submitManualConflictResolution({})).toBeTrue();
    expect(updateSpy).toHaveBeenCalledTimes(3);
    expect(updateSpy.calls.argsFor(2)).toEqual([
      'oid-123',
      { title: 'Mine', notes: 'Second latest' },
      '',
      undefined,
      {
        entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
        revision: 6,
        formFingerprint: 'sha256:form_1',
        resolution: 'client-manually-resolved',
        resolutionOfRequestId: '22222222-2222-4222-8222-222222222222',
      },
    ]);
    expect(formComponent.conflictState()).toBeNull();
  });

  it('does not infer named intent complete and retries it only after another explicit save', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Mine');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValues(
      Promise.resolve(staleSaveResponse({ metadata: { title: 'Mine', notes: 'Latest notes' } })),
      Promise.resolve(
        persistedSaveResponse({
          oid: 'oid-123',
          requestId: '22222222-2222-4222-8222-222222222222',
          metadata: { title: 'Mine', notes: 'Latest notes' },
          concurrency: {
            revision: 6,
            entityTag: `"rb-record-v1.6.${'c'.repeat(43)}"`,
            formFingerprint: 'sha256:form_1',
          },
        })
      )
    );

    await formComponent.saveForm({ force: true, operation: 'submit' });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(formComponent.conflictState()?.status).toBe('stale');

    await formComponent.saveForm({ force: true, operation: 'submit' });

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(updateSpy.calls.argsFor(1)).toEqual([
      'oid-123',
      { title: 'Mine', notes: 'Latest notes' },
      '',
      'submit',
      {
        entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        revision: 5,
        formFingerprint: 'sha256:form_1',
        resolution: 'client-auto-merged',
        resolutionOfRequestId: '11111111-1111-4111-8111-111111111111',
      },
    ]);
    expect(formComponent.conflictState()).toBeNull();
  });

  it('keeps an unversioned tab in comparison-only review after a typed 428', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.formDefMap?.updateConcurrency({});
    (formComponent as any).captureLoadedRecordBaseline();
    formComponent.form?.get('title')?.setValue('Mine from old tab');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      conflictSaveResponse('precondition-required', {
        metadata: { title: 'Latest title', notes: 'Latest notes' },
      })
    );

    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.calls.argsFor(0)).toEqual([
      'oid-123',
      { title: 'Mine from old tab', notes: 'Loaded notes' },
      '',
      undefined,
      {},
    ]);
    expect(formComponent.conflictState()).toEqual(
      jasmine.objectContaining({
        cause: 'precondition-required',
        status: 'reviewing',
        base: { title: 'Loaded title', notes: 'Loaded notes' },
        local: { title: 'Mine from old tab', notes: 'Loaded notes' },
        latest: { title: 'Latest title', notes: 'Latest notes' },
      })
    );
    expect(formComponent.conflictReview()).not.toBeNull();
    expect(formComponent.manualConflictMergeAllowed).toBeFalse();
    expect(await formComponent.submitManualConflictResolution({})).toBeFalse();
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('turns stale fingerprint drift into form-changed state and preserves local values before reload', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Unsaved title');
    formComponent.form?.get('title')?.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(
      staleSaveResponse({
        metadata: { title: 'Unsafe to merge through the old form', notes: 'Latest notes' },
        concurrency: {
          revision: 5,
          currentRevision: 5,
          entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
          formFingerprint: 'sha256:form_2',
        },
      })
    );

    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(formComponent.conflictState()).toEqual(
      jasmine.objectContaining({
        cause: 'form-changed',
        status: 'form-changed',
        local: { title: 'Unsaved title', notes: 'Loaded notes' },
        baseFormFingerprint: 'sha256:form_1',
        latestFormFingerprint: 'sha256:form_2',
      })
    );
    expect(formComponent.conflictReview()).toBeNull();
    expect(formComponent.manualConflictMergeAllowed).toBeFalse();
    expect(await formComponent.submitManualConflictResolution({})).toBeFalse();

    (formComponent as any).window = null;
    const exported = JSON.parse(formComponent.exportConflictLocalValues()!);
    expect(exported).toEqual({
      oid: 'oid-123',
      recordType: 'rdmp',
      formName: 'rdmp-draft',
      unsavedValues: { title: 'Unsaved title', notes: 'Loaded notes' },
    });
    const reloadSteps: string[] = [];
    spyOn(formComponent, 'exportConflictLocalValues').and.callFake(() => {
      reloadSteps.push('export');
      (formComponent as any).conflictExportCompleted = true;
      return JSON.stringify(exported);
    });
    const reloadSpy = spyOn<any>(formComponent, 'reloadWindow').and.callFake(() => reloadSteps.push('reload'));
    formComponent.reloadCurrentFormAfterConflict();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadSteps).toEqual(['export', 'reload']);
  });

  it('keeps typed form-definition drift non-mergeable even when the response repeats the old fingerprint', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Unsaved title');
    (formComponent as any).captureConflictResponse(
      conflictSaveResponse('form-changed', {
        metadata: { title: 'Latest title' },
      })
    );

    expect(formComponent.conflictState()).toEqual(
      jasmine.objectContaining({ cause: 'form-changed', status: 'form-changed', local: jasmine.any(Object) })
    );
    expect(formComponent.manualConflictMergeAllowed).toBeFalse();
    expect(formComponent.conflictReview()).toBeNull();
  });

  it('keeps an action-specific typed 403 editable with a form-level error and an ordinary Save retry', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Unsaved title');
    formComponent.form?.get('title')?.markAsDirty();
    const response = RecordActionResult.fromResponse(
      {
        meta: {
          outcome: 'not-saved',
          oid: 'oid-123',
          problems: [
            {
              kind: 'authorization',
              phase: 'pre-save',
              issues: [{ code: 'scu-rdmp-action-unauthorized', message: '@scu-rdmp-action-unauthorized' }],
            },
          ],
        },
      },
      403,
      '44444444-4444-4444-8444-444444444444'
    );
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(response);

    await formComponent.saveForm({ targetStep: 'closed' });
    fixture.detectChanges();

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(formComponent.saveResponse()?.outcome).toBe('not-saved');
    expect(formComponent.conflictState()).toBeNull();
    expect(formComponent.form?.get('title')?.value).toBe('Unsaved title');
    expect(formComponent.form?.get('title')?.disabled).toBeFalse();
    expect(formComponent.getValidationErrors()).toContain(
      jasmine.objectContaining({
        message: '@validator-error-form-level',
        errors: jasmine.arrayContaining([jasmine.objectContaining({ message: '@scu-rdmp-action-unauthorized' })]),
      })
    );
    expect(fixture.nativeElement.querySelector('.rb-form-conflict-review')).toBeNull();

    updateSpy.and.resolveTo(
      RecordActionResult.fromResponse(
        {
          meta: {
            outcome: 'saved',
            oid: 'oid-123',
            metadata: { title: 'Unsaved title', notes: 'Loaded notes' },
            concurrency: {
              revision: 5,
              entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
              formFingerprint: 'sha256:form_1',
            },
          },
        },
        200,
        '55555555-5555-4555-8555-555555555555'
      )
    );
    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(formComponent.saveResponse()?.wasPersisted()).toBeTrue();
    expect(formComponent.form?.errors).toBeNull();
    expect(formComponent.conflictState()).toBeNull();
  });

  for (const deleted of [false, true]) {
    it(`blocks ordinary and forced retries after typed ${deleted ? 'deletion' : 'edit-access loss'}`, async () => {
      const { fixture, formComponent } = await createConcurrencyTestForm();
      formComponent.form?.get('title')?.setValue('Unsaved title');
      formComponent.form?.get('title')?.markAsDirty();
      const response = RecordActionResult.fromResponse(
        {
          meta: {
            outcome: 'not-saved',
            oid: 'oid-123',
            problems: [
              {
                kind: deleted ? 'conflict' : 'authorization',
                phase: 'pre-save',
                issues: [
                  {
                    code: deleted ? 'record-deleted' : 'record-validation-edit-unauthorized',
                    message: 'Edit access was removed.',
                  },
                ],
              },
            ],
          },
        },
        deleted ? 412 : 403,
        '44444444-4444-4444-8444-444444444444'
      );
      const update = spyOn(formComponent.recordService, 'update').and.resolveTo(response);

      await formComponent.saveForm({ targetStep: 'closed' });
      fixture.detectChanges();
      expect(formComponent.conflictState()?.status).toBe(deleted ? 'deleted' : 'permission-lost');
      expect(formComponent.canRetryFormLevelServerErrors()).toBeFalse();
      expect(formComponent.form?.get('title')?.value).toBe('Unsaved title');
      await formComponent.saveForm();
      await formComponent.saveForm({ force: true, targetStep: 'closed' });
      expect(update).toHaveBeenCalledTimes(1);
      expect(formComponent.conflictState()?.status).toBe(deleted ? 'deleted' : 'permission-lost');
    });
  }

  it('keeps deleted and permission-lost outcomes authoritative and retains no returned latest state', async () => {
    for (const variant of ['deleted', 'authorization-lost'] as const) {
      const { fixture, formComponent } = await createConcurrencyTestForm();
      formComponent.form?.get('title')?.setValue(`Local ${variant}`);
      const response = conflictSaveResponse(variant, {
        data: { privateEnvelopeValue: 'PRIVATE_DATA_MUST_NOT_BE_RETAINED' },
        metadata: { title: 'LATEST_VALUE_MUST_NOT_RENDER', privateField: 'PRIVATE_VALUE_MUST_NOT_RENDER' },
        concurrency: {
          revision: 9,
          currentRevision: 9,
          entityTag: `"rb-record-v1.9.${'e'.repeat(43)}"`,
          formFingerprint: 'sha256:drift_must_not_override_privacy_outcome',
        },
      });
      (formComponent as any).captureConflictResponse(response);
      fixture.detectChanges();

      expect(formComponent.conflictState()).toEqual(
        jasmine.objectContaining({
          cause: variant === 'deleted' ? 'deleted' : 'permission-lost',
          status: variant === 'deleted' ? 'deleted' : 'permission-lost',
          local: jasmine.objectContaining({ title: `Local ${variant}` }),
          latest: null,
        })
      );
      expect(formComponent.conflictState()?.latestRevision).toBeUndefined();
      expect(formComponent.conflictState()?.latestEntityTag).toBeUndefined();
      expect(formComponent.conflictState()?.latestFormFingerprint).toBeUndefined();
      expect(formComponent.conflictReview()).toBeNull();
      expect(response.metadata).toBeNull();
      expect(response.data).toBeNull();
      expect(response.concurrency).toBeUndefined();
      expect(fixture.nativeElement.textContent).not.toContain('LATEST_VALUE_MUST_NOT_RENDER');
      expect(fixture.nativeElement.textContent).not.toContain('PRIVATE_VALUE_MUST_NOT_RENDER');
      expect(fixture.nativeElement.querySelector('.rb-form-conflict-review')).toBeNull();
    }
  });

  it('exports before reloading when a stale response has no trusted same-form fingerprint', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Unsaved title');
    (formComponent as any).captureConflictResponse(
      staleSaveResponse({
        concurrency: {
          revision: 5,
          currentRevision: 5,
          entityTag: `"rb-record-v1.5.${'b'.repeat(43)}"`,
        },
      })
    );
    fixture.detectChanges();

    expect(formComponent.conflictState()?.cause).toBe('record-stale');
    expect(formComponent.manualConflictMergeAllowed).toBeFalse();
    expect(fixture.nativeElement.textContent).toContain('Load current form');

    const steps: string[] = [];
    spyOn(formComponent, 'exportConflictLocalValues').and.callFake(() => {
      steps.push('export');
      (formComponent as any).conflictExportCompleted = true;
      return '{}';
    });
    spyOn<any>(formComponent, 'reloadWindow').and.callFake(() => steps.push('reload'));
    formComponent.reloadCurrentFormAfterConflict();

    expect(steps).toEqual(['export', 'reload']);
  });

  function expectNavigationWarning(formComponent: FormComponent, warns: boolean): void {
    // Karma treats a beforeunload event on its own window as a page reload.
    const unload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    formComponent.protectUnresolvedConflictNavigation(unload);
    expect(unload.defaultPrevented).toBe(warns);
  }

  it('warns after a user edit and allows navigation once the edit is saved', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="text"]')!;
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
      persistedSaveResponse({
        oid: 'oid-123',
        metadata: { title: 'Saved title', notes: 'Loaded notes' },
      })
    );
    expectNavigationWarning(formComponent, false);

    input.value = 'Unsaved title';
    input.dispatchEvent(new Event('input'));
    expectNavigationWarning(formComponent, true);

    await formComponent.saveForm();

    expect(update.calls.mostRecent().args[1]).toEqual({ title: 'Unsaved title', notes: 'Loaded notes' });
    expect(input.value).toBe('Saved title');
    expect(formComponent.form?.pristine).toBeTrue();
    expectNavigationWarning(formComponent, false);
  });

  it('keeps an edited destination dirty when a pending metadata transfer replaces its value', fakeAsync(async () => {
    let completeLookup!: (title: string) => void;
    const lookup = new Promise<string>(resolve => {
      completeLookup = resolve;
    });
    const evaluateTransfer = jasmine
      .createSpy('evaluateTransfer')
      .and.callFake(async () => [{ fieldPath: '/project_name', value: await lookup }]);
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'linked-data-record',
        componentDefinitions: [
          {
            name: 'project_name',
            model: { class: 'SimpleInputModel' },
            component: { class: 'SimpleInputComponent' },
          },
        ],
        behaviours: [
          {
            name: 'transfer-linked-rdmp',
            condition: '::form.definition.ready',
            runOnFormReady: true,
            actions: [{ type: 'runTemplate', config: { template: 'value', hasTemplate: true, applyResults: true } }],
          },
        ],
      },
      { editMode: true },
      undefined,
      {
        entries: [
          {
            urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp',
            callable: evaluateTransfer,
          },
        ],
      }
    );
    flushMicrotasks();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="text"]')!;
    const projectName = formComponent.form!.get('project_name')!;
    expect(evaluateTransfer).toHaveBeenCalledTimes(1);
    expectNavigationWarning(formComponent, false);

    input.value = 'Early edit';
    input.dispatchEvent(new Event('input'));
    expect(projectName.value).toBe('Early edit');
    expect(projectName.dirty).toBeTrue();

    completeLookup('RDMP title');
    flushMicrotasks();

    // The UNDA transfer already replaces the destination on develop.
    expect(projectName.value).toBe('RDMP title');
    expect(projectName.dirty).toBeTrue();
    expectNavigationWarning(formComponent, true);
  }));

  for (const type of ['setValue', 'runTemplate'] as const) {
    it(`makes a ready-time ${type} write after Save dirty and saveable`, fakeAsync(async () => {
      let completeLookup!: (notes: string) => void;
      const lookup = new Promise<string>(resolve => {
        completeLookup = resolve;
      });
      const evaluate = jasmine.createSpy('evaluate').and.callFake(async () => {
        const notes = await lookup;
        return type === 'setValue' ? notes : [{ fieldPath: '/notes', value: notes }];
      });
      const { fixture, formComponent } = await createFormAndWaitForReady(
        {
          name: 'pending-prefill',
          componentDefinitions: [
            {
              name: 'notes',
              model: { class: 'SimpleInputModel', config: { value: 'Loaded notes' } },
              component: { class: 'SimpleInputComponent' },
            },
            { name: 'save', component: { class: 'SaveButtonComponent' } },
          ],
          behaviours: [
            {
              name: 'prefill-notes',
              condition: '::form.definition.ready',
              runOnFormReady: true,
              actions:
                type === 'setValue'
                  ? [{ type, config: { fieldPath: '/notes', valueTemplate: 'value', hasValueTemplate: true } }]
                  : [{ type, config: { template: 'value', hasTemplate: true, applyResults: true } }],
            },
          ],
        },
        { editMode: true, oid: 'oid-123' },
        undefined,
        {
          entries: [
            {
              urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp',
              callable: evaluate,
            },
          ],
        }
      );
      const notes = formComponent.form!.get('notes')!;
      const saveButton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        'redbox-form-save-button button'
      )!;
      const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
        persistedSaveResponse({ oid: 'oid-123' })
      );
      flushMicrotasks();
      expect(evaluate).toHaveBeenCalledTimes(1);

      await formComponent.saveForm({ force: true });
      fixture.detectChanges();
      expect(update.calls.mostRecent().args[1]).toEqual({ notes: 'Loaded notes' });
      expect(saveButton.disabled).toBeTrue();
      expectNavigationWarning(formComponent, false);

      completeLookup('Late notes');
      flushMicrotasks();
      fixture.detectChanges();

      expect(notes.value).toBe('Late notes');
      expect(notes.dirty).toBeTrue();
      expect(saveButton.disabled).toBeFalse();
      expectNavigationWarning(formComponent, true);

      await formComponent.saveForm();
      expect(update).toHaveBeenCalledTimes(2);
      expect(update.calls.mostRecent().args[1]).toEqual({ notes: 'Late notes' });
      expectNavigationWarning(formComponent, false);
    }));
  }

  it('marks a metadata transfer dirty when its ready-time field expression completes after Save', fakeAsync(async () => {
    let completeLookup!: (title: string) => void;
    const lookup = new Promise<string>(resolve => {
      completeLookup = resolve;
    });
    const evaluate = jasmine
      .createSpy('evaluate')
      .and.callFake(async (_key: string, path: (string | number)[], context: { value?: string }) => {
        if (path.includes('expressions')) return lookup;
        return context.value ? [{ fieldPath: '/title', value: context.value }] : [];
      });
    const { formComponent } = await createFormAndWaitForReady(
      {
        name: 'pending-field-expression',
        componentDefinitions: [
          {
            name: 'seed',
            model: { class: 'SimpleInputModel', config: { value: 'linked-record' } },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'resolvedTitle',
            model: { class: 'SimpleInputModel' },
            component: { class: 'SimpleInputComponent' },
            expressions: [
              {
                name: 'lookup-title',
                config: {
                  condition: '/seed::field.value.changed',
                  conditionKind: 'jsonpointer',
                  runOnFormReady: true,
                  target: 'model.value',
                  hasTemplate: true,
                  template: 'value',
                },
              },
            ],
          },
          {
            name: 'title',
            model: { class: 'SimpleInputModel', config: { value: 'Loaded title' } },
            component: { class: 'SimpleInputComponent' },
          },
        ],
        behaviours: [
          {
            name: 'transfer-title',
            condition: '/resolvedTitle::field.value.changed',
            runOnFormReady: false,
            actions: [{ type: 'runTemplate', config: { template: 'value', hasTemplate: true, applyResults: true } }],
          },
        ],
      },
      { editMode: true, oid: 'oid-123' },
      undefined,
      {
        entries: [
          { urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp', callable: evaluate },
        ],
      }
    );
    const title = formComponent.form!.get('title')!;
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
      RecordActionResult.fromResponse({ meta: { oid: 'oid-123', outcome: 'saved' } })
    );
    expect(evaluate.calls.allArgs().filter(([, path]) => path.includes('expressions')).length).toBe(1);

    await formComponent.saveForm({ force: true });
    expect(update.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ title: 'Loaded title' }));
    expectNavigationWarning(formComponent, false);

    completeLookup('Related title');
    flushMicrotasks();

    expect(title.value).toBe('Related title');
    expect(title.dirty).toBeTrue();
    expectNavigationWarning(formComponent, true);
    await formComponent.saveForm();
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ title: 'Related title' }));
  }));

  it('warns while an ordinary save is in flight and after it fails', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    const title = formComponent.form!.get('title')!;
    title.setValue('Unsaved title');
    title.markAsDirty();
    let finishSave!: (response: RecordActionResult) => void;
    spyOn(formComponent.recordService, 'update').and.returnValue(
      new Promise<RecordActionResult>(resolve => {
        finishSave = resolve;
      })
    );

    const saving = formComponent.saveForm();
    expect(formComponent.form?.pristine).toBeTrue();
    expectNavigationWarning(formComponent, true);
    finishSave(retryFailureResponse('unknown'));
    await saving;

    expectNavigationWarning(formComponent, true);
  });

  for (const [editTiming, syncMode] of [
    ['during transport', 'preserveLocalEdits'],
    ['during the redirect delay', 'preserveLocalEdits'],
    ['during transport', 'always'],
    ['during the redirect delay', 'always'],
  ] as const) {
    it(`preserves a new edit ${editTiming} that cancels Save & Close with ${syncMode} sync`, fakeAsync(async () => {
      const { formComponent } = await createConcurrencyTestForm(false, syncMode);
      const title = formComponent.form!.get('title')!;
      const notes = formComponent.form!.get('notes')!;
      title.setValue('Saved title');
      title.markAsDirty();
      const navigate = spyOn(
        formComponent as unknown as { changeLocationHref(url: string): void },
        'changeLocationHref'
      );
      const response = RecordActionResult.fromResponse({
        meta: {
          outcome: 'saved',
          oid: 'oid-123',
          metadata: { title: 'Normalised title', notes: 'Server notes' },
          concurrency: { revision: 5, formFingerprint: 'sha256:form_1' },
        },
      });
      let finishSave!: (result: RecordActionResult) => void;
      const update = spyOn(formComponent.recordService, 'update').and.returnValue(
        new Promise<RecordActionResult>(resolve => {
          finishSave = resolve;
        })
      );

      const saving = formComponent.saveForm({
        closeOnSave: true,
        redirectLocation: '/next',
        redirectDelaySeconds: 2,
      });
      const editNotes = () => {
        notes.setValue('Later notes');
        notes.markAsDirty();
      };
      if (editTiming === 'during transport') editNotes();
      finishSave(response);
      await saving;
      expect(formComponent.saveNavigationPending()).toBeTrue();
      expect(formComponent.recordBaseline()?.revision).toBe(4);
      tick(1000);
      if (editTiming === 'during the redirect delay') editNotes();
      tick(1000);

      expect(navigate).not.toHaveBeenCalled();
      expect(formComponent.saveNavigationPending()).toBeFalse();
      expect(title.value).toBe('Normalised title');
      expect(notes.value).toBe('Later notes');
      expect(notes.dirty).toBeTrue();
      expect(formComponent.recordBaseline()?.revision).toBe(5);
      expectNavigationWarning(formComponent, true);
      update.and.resolveTo(
        RecordActionResult.fromResponse({
          meta: {
            outcome: 'saved',
            oid: 'oid-123',
            metadata: { title: 'Normalised title', notes: 'Later notes' },
            concurrency: { revision: 6, formFingerprint: 'sha256:form_1' },
          },
        })
      );
      await formComponent.saveForm();
      expect(update).toHaveBeenCalledTimes(2);
      expect(update.calls.mostRecent().args[1]).toEqual({ title: 'Normalised title', notes: 'Later notes' });
      expect(update.calls.mostRecent().args[4]?.revision).toBe(5);
      expectNavigationWarning(formComponent, false);
    }));
  }

  for (const [oid, reason] of [
    ['oid-123', 'local-edit-during-sync'],
    ['', 'set-failed'],
  ] as const) {
    it(`uses the confirmed strict version after a cancelled Save & Close reports ${reason}`, fakeAsync(async () => {
      const { formComponent } = await createConcurrencyTestForm(false, 'preserveLocalEdits', oid);
      const form = formComponent.form!;
      const title = form.get('title')!;
      const notes = form.get('notes')!;
      const http = TestBed.inject(HttpTestingController);
      const url = formComponent.recordService.brandingAndPortalUrl;
      const savedOid = oid || 'oid-created';
      const revision = oid ? 5 : 1;
      const entityTag = `"rb-record-v1.${revision}.${'b'.repeat(43)}"`;
      const formFingerprint = 'sha256:form_1';
      const savedMetadata = { title: 'Normalised title', notes: 'Loaded notes' };
      const navigate = spyOn(
        formComponent as unknown as { changeLocationHref(url: string): void },
        'changeLocationHref'
      );
      const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
      const sync = spyOn(TestBed.inject(FormServerSyncService), 'applyServerMetadata').and.callThrough();
      let finishTitleWrite!: () => void;
      const titleWrite = new Promise<void>(resolve => {
        finishTitleWrite = resolve;
      });
      Object.assign(title, {
        async setCustomValue(value, options) {
          if (value === savedMetadata.title) {
            if (reason === 'set-failed') throw new Error('Title setter failed');
            await titleWrite;
          }
          title.setValue(value, options);
        },
      } satisfies CustomSetValueControl<string>);
      title.setValue('Sent title');
      title.markAsDirty();

      const saving = formComponent.saveForm({
        closeOnSave: true,
        redirectLocation: '/next',
        redirectDelaySeconds: 1,
      });
      http.expectOne({ method: oid ? 'PUT' : 'POST', url: `${url}/recordmeta/${oid || 'rdmp'}` }).flush({
        meta: {
          outcome: 'saved',
          oid: savedOid,
          metadata: savedMetadata,
          concurrency: { mode: 'strict', revision, entityTag, formFingerprint },
        },
      });
      await saving;
      expect(formComponent.saveNavigationPending()).toBeTrue();
      expect(sync).not.toHaveBeenCalled();
      expect(title.pristine).toBeTrue();
      notes.setValue('Edited during the redirect delay');
      notes.markAsDirty();
      tick(1000);
      expect(sync).toHaveBeenCalledTimes(1);
      if (reason === 'local-edit-during-sync') {
        title.setValue('Edited during server sync');
        title.markAsDirty();
        finishTitleWrite();
      }
      flushMicrotasks();

      expect((await sync.calls.mostRecent().returnValue).skipped).toContain({ name: 'title', reason });
      expect(navigate).not.toHaveBeenCalled();
      expect(formComponent.saveNavigationPending()).toBeFalse();
      expect(formComponent.oid()).toBe(savedOid);
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({
          oid: savedOid,
          revision,
          entityTag,
          metadata: savedMetadata,
          trusted: true,
        })
      );
      expect(publish).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: FormComponentEventType.FORM_SAVE_FAILURE,
          error: '@form-server-sync-review-message',
        })
      );
      expect(notes.dirty).toBeTrue();
      expect(title.dirty).toBeTrue();
      expectNavigationWarning(formComponent, true);

      const update = spyOn(formComponent.recordService, 'update').and.callThrough();
      const retrying = formComponent.saveForm();
      const request = http.expectOne({ method: 'PUT', url: `${url}/recordmeta/${savedOid}` });
      const editedMetadata = {
        title: reason === 'local-edit-during-sync' ? 'Edited during server sync' : 'Sent title',
        notes: 'Edited during the redirect delay',
      };
      expect(update.calls.mostRecent().args[4]).toEqual({ revision, entityTag, formFingerprint });
      expect(request.request.headers.get('If-Match')).toBe(entityTag);
      expect(request.request.body).toEqual(editedMetadata);
      request.flush({
        meta: {
          outcome: 'saved',
          oid: savedOid,
          metadata: editedMetadata,
          concurrency: {
            mode: 'strict',
            revision: revision + 1,
            entityTag: `"rb-record-v1.${revision + 1}.${'c'.repeat(43)}"`,
            formFingerprint,
          },
        },
      });
      await retrying;
      expectNavigationWarning(formComponent, false);
    }));
  }

  for (const closeOnSave of [false, true]) {
    for (const lateEdit of ['outside the group', 'inside the group', 'after a group replacement'] as const) {
      it(`uses ordinary group sync for a late edit ${lateEdit} with closeOnSave=${closeOnSave}`, fakeAsync(async () => {
        const { formComponent } = await createFormAndWaitForReady(
          {
            name: 'grouped-save',
            componentDefinitions: [
              {
                name: 'contact',
                model: { class: 'GroupModel' },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: ['name', 'notes', 'obsolete'].map(name => ({
                      name,
                      model: { class: 'SimpleInputModel', config: { value: `Original ${name}` } },
                      component: { class: 'SimpleInputComponent' },
                    })),
                  },
                },
              },
              ...['details', 'obsolete'].map(name => ({
                name,
                model: { class: 'SimpleInputModel' as const, config: { value: `Original ${name}` } },
                component: { class: 'SimpleInputComponent' as const },
              })),
            ],
          },
          { oid: 'oid-123', editMode: true }
        );
        const contact = formComponent.form!.get('contact')!;
        const name = contact.get('name')!;
        const notes = contact.get('notes')!;
        const details = formComponent.form!.get('details')!;
        const navigate = spyOn(
          formComponent as unknown as { changeLocationHref(url: string): void },
          'changeLocationHref'
        );
        let finishSave!: (result: RecordActionResult) => void;
        const update = spyOn(formComponent.recordService, 'update').and.returnValue(
          new Promise<RecordActionResult>(resolve => {
            finishSave = resolve;
          })
        );
        name.setValue('Sent name');
        name.markAsDirty();

        const saving = formComponent.saveForm(
          closeOnSave ? { closeOnSave, redirectLocation: '/next', redirectDelaySeconds: 1 } : { closeOnSave }
        );
        expect(update).toHaveBeenCalledTimes(1);
        if (lateEdit === 'after a group replacement') {
          contact.setValue({ name: 'Behaviour name', notes: 'Behaviour notes', obsolete: 'Original obsolete' });
          contact.markAsDirty();
          expect(name.pristine).toBeTrue();
        }
        const editedControl = lateEdit === 'outside the group' ? details : notes;
        editedControl.setValue('Late edit');
        editedControl.markAsDirty();

        finishSave(
          RecordActionResult.fromResponse({
            meta: {
              outcome: 'saved',
              oid: 'oid-123',
              metadata: {
                contact:
                  lateEdit === 'inside the group'
                    ? { name: 'Normalised name', notes: 'Original notes' }
                    : { name: 'Normalised name', notes: 'Original notes', obsolete: null },
              },
            },
          })
        );
        await saving;
        if (closeOnSave) {
          expect(formComponent.saveNavigationPending()).toBeTrue();
          tick(1000);
        }

        expect(navigate).not.toHaveBeenCalled();
        expect(formComponent.saveNavigationPending()).toBeFalse();
        const expected = {
          contact: {
            name:
              lateEdit === 'outside the group'
                ? 'Normalised name'
                : lateEdit === 'inside the group'
                  ? 'Sent name'
                  : 'Behaviour name',
            notes: lateEdit === 'outside the group' ? 'Original notes' : 'Late edit',
            obsolete: lateEdit === 'outside the group' ? null : 'Original obsolete',
          },
          details: lateEdit === 'outside the group' ? 'Late edit' : 'Original details',
          obsolete: 'Original obsolete',
        };
        expect(formComponent.form!.getRawValue()).toEqual(expected);
        expect(editedControl.dirty).toBeTrue();
        expectNavigationWarning(formComponent, true);

        update.and.resolveTo(
          RecordActionResult.fromResponse({
            meta: { outcome: 'saved', oid: 'oid-123', metadata: expected },
          })
        );
        await formComponent.saveForm();
        expect(update).toHaveBeenCalledTimes(2);
        expect(update.calls.mostRecent().args[1]).toEqual(expected);
        expectNavigationWarning(formComponent, false);
      }));
    }
  }

  for (const reloadFails of [false, true]) {
    it(`preserves the encoded tab on first save when the in-place reload ${reloadFails ? 'fails' : 'succeeds'}`, async () => {
      const { fixture, formComponent } = await createConcurrencyTestForm(false, undefined, '');
      formComponent.formDefMap!.formConfigMeta = { editableRowPaths: [] };
      const location = fixture.debugElement.injector.get(Location);
      const replaceState = spyOn(location, 'replaceState');
      const navigate = spyOn<any>(formComponent, 'changeLocationHref');
      const reload = spyOn(formComponent, 'downloadAndCreateFormComponents').and.callFake(async () => {
        expect(formComponent.oid()).toBe('oid-created');
        if (reloadFails) throw new Error('reload failed');
      });
      const http = TestBed.inject(HttpTestingController);
      const url = formComponent.recordService.brandingAndPortalUrl;
      formComponent.form!.get('title')!.markAsDirty();

      const saving = formComponent.saveForm({ focusTabOnCreate: 'Final review' });
      http.expectOne({ method: 'POST', url: `${url}/recordmeta/rdmp` }).flush({
        meta: { outcome: 'saved', oid: 'oid-created', concurrency: { revision: 1, savedRevision: 0 } },
      });
      await saving;

      const path = '/default/rdmp/record/edit/oid-created?focusTabId=Final%20review';
      expect(replaceState).toHaveBeenCalledWith(path);
      expect(reload).toHaveBeenCalledOnceWith(undefined, 0);
      if (reloadFails) expect(navigate).toHaveBeenCalledOnceWith(path, true);
      else expect(navigate).not.toHaveBeenCalled();
    });
  }

  it('keeps an edit made during create when the saved record needs to reopen', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm(false, undefined, '');
    formComponent.formDefMap!.formConfigMeta = { editableRowPaths: [] };
    const navigate = spyOn<any>(formComponent, 'changeLocationHref');
    const title = formComponent.form!.get('title')!;
    const http = TestBed.inject(HttpTestingController);
    const url = formComponent.recordService.brandingAndPortalUrl;
    title.markAsDirty();

    const saving = formComponent.saveForm();
    const create = http.expectOne({ method: 'POST', url: `${url}/recordmeta/rdmp` });
    title.setValue('Changed during create');
    title.markAsDirty();
    create.flush({ meta: { outcome: 'saved', oid: 'oid-created' } });
    await saving;
    fixture.detectChanges();

    expect(navigate).not.toHaveBeenCalled();
    expect(formComponent.oid()).toBe('oid-created');
    expect(formComponent.saveNavigationPending()).toBeFalse();
    expect(formComponent.formReloadRequired()).toBeTrue();
    expect(fixture.nativeElement.querySelector('.rb-form-components').hasAttribute('inert')).toBeFalse();
    expect(title.value).toBe('Changed during create');
    expect(title.dirty).toBeTrue();
    expectNavigationWarning(formComponent, true);
  });

  it('sends the created record tag on the next strict Save after a never-sync close is cancelled', fakeAsync(async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'new-strict-record',
        serverSyncOnSave: 'never',
        componentDefinitions: [
          {
            name: 'title',
            model: { class: 'SimpleInputModel', config: { value: 'Draft' } },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'notes',
            model: { class: 'SimpleInputModel', config: { value: 'Submitted notes' } },
            component: { class: 'SimpleInputComponent' },
          },
        ],
      },
      { oid: '', editMode: true }
    );
    const location = fixture.debugElement.injector.get(Location);
    const replaceState = spyOn(location, 'replaceState');
    const navigate = spyOn(formComponent as unknown as { changeLocationHref(url: string): void }, 'changeLocationHref');
    const http = TestBed.inject(HttpTestingController);
    const url = formComponent.recordService.brandingAndPortalUrl;
    const title = formComponent.form!.get('title')!;
    const notes = formComponent.form!.get('notes')!;
    const createdTag = `"rb-record-v1.1.${'a'.repeat(43)}"`;
    const updatedTag = `"rb-record-v1.2.${'b'.repeat(43)}"`;
    const formFingerprint = 'sha256:form_1';
    title.markAsDirty();

    const creating = formComponent.saveForm({
      closeOnSave: true,
      redirectLocation: '/next',
      redirectDelaySeconds: 1,
    });
    const createRequest = http.expectOne({ method: 'POST', url: `${url}/recordmeta/rdmp` });
    expect(createRequest.request.headers.has('If-Match')).toBeFalse();
    expect(createRequest.request.body).toEqual({ title: 'Draft', notes: 'Submitted notes' });
    createRequest.flush({
      meta: {
        outcome: 'saved',
        oid: 'oid-created',
        metadata: { title: 'Normalised draft', notes: 'Normalised notes' },
        concurrency: { mode: 'strict', revision: 1, entityTag: createdTag, formFingerprint },
      },
    });
    await creating;
    expect(formComponent.saveNavigationPending()).toBeTrue();
    title.setValue('Edited after create');
    title.markAsDirty();
    tick(1000);

    expect(navigate).not.toHaveBeenCalled();
    expect(formComponent.saveNavigationPending()).toBeFalse();
    expect(title.value).toBe('Edited after create');
    expect(title.dirty).toBeTrue();
    expect(notes.value).toBe('Submitted notes');
    expect(formComponent.oid()).toBe('oid-created');
    expect(replaceState).toHaveBeenCalledWith('/default/rdmp/record/edit/oid-created');
    expect(formComponent.recordBaseline()?.entityTag).toBe(createdTag);
    expectNavigationWarning(formComponent, true);

    const saving = formComponent.saveForm();
    const updateRequest = http.expectOne({ method: 'PUT', url: `${url}/recordmeta/oid-created` });
    expect(updateRequest.request.headers.get('If-Match')).toBe(createdTag);
    expect(updateRequest.request.headers.get('X-ReDBox-Form-Fingerprint')).toBe(formFingerprint);
    expect(updateRequest.request.body).toEqual({ title: 'Edited after create', notes: 'Submitted notes' });
    updateRequest.flush({
      meta: {
        outcome: 'saved',
        oid: 'oid-created',
        metadata: { title: 'Edited after create', notes: 'Submitted notes' },
        concurrency: { mode: 'strict', revision: 2, entityTag: updatedTag, formFingerprint },
      },
    });
    await saving;

    expect(formComponent.saveResponse()?.isComplete()).toBeTrue();
    expect(formComponent.recordBaseline()?.entityTag).toBe(updatedTag);
    expectNavigationWarning(formComponent, false);
    http.expectNone(request => request.url.startsWith(`${url}/recordmeta/`));
  }));

  for (const action of ['delete', 'workflow'] as const) {
    for (const outcome of ['unknown', 'not-saved'] as const) {
      it(`leaves a clean form pristine after a ${action} failure with outcome ${outcome}`, async () => {
        const { formComponent } = await createConcurrencyTestForm();
        const response = retryFailureResponse(outcome);
        const beforeAction = formComponent.form!.getRawValue();

        if (action === 'delete') {
          const remove = spyOn(formComponent.recordService, 'delete').and.resolveTo(response);
          await formComponent.deleteRecord({ closeOnDelete: true });
          expect(remove).toHaveBeenCalledTimes(1);
        } else {
          const update = spyOn(formComponent.recordService, 'update').and.resolveTo(response);
          await formComponent.saveForm({ force: true, targetStep: 'finalised', operation: 'submit' });
          expect(update.calls.mostRecent().args.slice(2, 4)).toEqual(['finalised', 'submit']);
        }

        expect(formComponent.conflictState()).toBeNull();
        expect(formComponent.form!.getRawValue()).toEqual(beforeAction);
        expect(formComponent.form!.pristine).toBeTrue();
        expect(formComponent.form!.get('title')!.pristine).toBeTrue();
        expectNavigationWarning(formComponent, false);
      });
    }
  }

  it('warns after a failed delete and suppresses the warning on the confirmed delete redirect', fakeAsync(async () => {
    const { formComponent } = await createConcurrencyTestForm();
    const title = formComponent.form!.get('title')!;
    title.setValue('Unsubmitted title');
    title.markAsDirty();
    const remove = spyOn(formComponent.recordService, 'delete').and.resolveTo(retryFailureResponse('unknown'));
    const navigate = spyOn(
      formComponent as unknown as { changeLocationHref(url: string): void },
      'changeLocationHref'
    ).and.callFake(() => expectNavigationWarning(formComponent, false));
    const options = { closeOnDelete: true, redirectLocation: '/dashboard', redirectDelaySeconds: 1 };

    await formComponent.deleteRecord(options);
    tick(1000);
    expect(navigate).not.toHaveBeenCalled();
    expectNavigationWarning(formComponent, true);

    remove.and.resolveTo(RecordActionResult.fromResponse({ meta: { outcome: 'saved', oid: 'oid-123' } }));
    await formComponent.deleteRecord(options);
    expectNavigationWarning(formComponent, true);
    tick(1000);
    expect(navigate).toHaveBeenCalledOnceWith('/dashboard');
    expectNavigationWarning(formComponent, true);
  }));

  for (const redirectLocation of ['#notes', `${window.location.href.split('#')[0]}#notes`]) {
    it(`falls back to the dashboard for a same-document delete redirect to ${redirectLocation}`, fakeAsync(async () => {
      const { formComponent } = await createConcurrencyTestForm();
      formComponent.recordService.brandingAndPortalUrl = 'http://localhost/default/rdmp';
      const navigate = spyOn(
        formComponent as unknown as { changeLocationHref(url: string): void },
        'changeLocationHref'
      );
      spyOn(formComponent.recordService, 'delete').and.resolveTo(
        RecordActionResult.fromResponse({ meta: { outcome: 'saved', oid: 'oid-123' } })
      );
      formComponent.form!.get('title')!.markAsDirty();

      await formComponent.deleteRecord({ closeOnDelete: true, redirectLocation, redirectDelaySeconds: 0 });
      expectNavigationWarning(formComponent, true);
      tick(0);

      expect(navigate).toHaveBeenCalledOnceWith('http://localhost/default/rdmp/dashboard/rdmp');
      expectNavigationWarning(formComponent, false);
    }));
  }

  for (const eventType of ['hashchange', 'popstate']) {
    it(`restores the warning if a delete redirect keeps the document alive and fires ${eventType}`, fakeAsync(async () => {
      const { formComponent } = await createConcurrencyTestForm();
      const navigate = spyOn(
        formComponent as unknown as { changeLocationHref(url: string): void },
        'changeLocationHref'
      ).and.callFake(() => window.dispatchEvent(new Event(eventType)));
      spyOn(formComponent.recordService, 'delete').and.resolveTo(
        RecordActionResult.fromResponse({ meta: { outcome: 'saved', oid: 'oid-123' } })
      );
      formComponent.form!.get('title')!.markAsDirty();

      await formComponent.deleteRecord({
        closeOnDelete: true,
        redirectLocation: '/dashboard',
        redirectDelaySeconds: 0,
      });
      tick(0);

      expect(navigate).toHaveBeenCalledOnceWith('/dashboard');
      expectNavigationWarning(formComponent, true);
    }));
  }

  it('opens the record type dashboard when Back after deletion would only change the fragment', fakeAsync(async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    formComponent.recordService.brandingAndPortalUrl = 'http://localhost/default/rdmp';
    const currentEntry = { index: 1, url: window.location.href };
    const previousEntry = { sameDocument: true, url: `${currentEntry.url}#notes` };
    spyOnProperty(window as { navigation?: unknown }, 'navigation', 'get').and.returnValue({
      canGoBack: true,
      currentEntry,
      entries: () => [previousEntry, currentEntry],
    });
    const back = spyOn(fixture.debugElement.injector.get(Location), 'historyGo');
    const navigate = spyOn(formComponent as unknown as { changeLocationHref(url: string): void }, 'changeLocationHref');
    spyOn(formComponent.recordService, 'delete').and.resolveTo(
      RecordActionResult.fromResponse({ meta: { outcome: 'saved', oid: 'oid-123' } })
    );
    formComponent.form!.get('title')!.markAsDirty();

    await formComponent.deleteRecord({ closeOnDelete: true, redirectDelaySeconds: 0 });
    expectNavigationWarning(formComponent, true);
    tick(0);

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledOnceWith('http://localhost/default/rdmp/dashboard/rdmp');
  }));

  it('opens the record type dashboard after deletion when this is the first history entry', fakeAsync(async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    formComponent.recordService.brandingAndPortalUrl = 'http://localhost/default/rdmp';
    spyOnProperty(window as { navigation?: unknown }, 'navigation', 'get').and.returnValue({
      canGoBack: false,
      currentEntry: null,
    });
    const back = spyOn(fixture.debugElement.injector.get(Location), 'historyGo');
    const navigate = spyOn(formComponent as unknown as { changeLocationHref(url: string): void }, 'changeLocationHref');
    spyOn(formComponent.recordService, 'delete').and.resolveTo(
      RecordActionResult.fromResponse({ meta: { outcome: 'saved', oid: 'oid-123' } })
    );
    formComponent.form!.get('title')!.markAsDirty();

    await formComponent.deleteRecord({ closeOnDelete: true, redirectDelaySeconds: 0 });
    expectNavigationWarning(formComponent, true);
    tick(0);

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledOnceWith('http://localhost/default/rdmp/dashboard/rdmp');
    expectNavigationWarning(formComponent, false);
  }));

  it('warns for edits and a deleted-record conflict after deletion leaves the editor open', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    spyOn(formComponent.recordService, 'delete').and.resolveTo(
      RecordActionResult.fromResponse({ meta: { outcome: 'saved', oid: 'oid-123' } })
    );
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(conflictSaveResponse('deleted'));
    const redirect = spyOn(formComponent, 'doRedirect');

    await formComponent.deleteRecord({ closeOnDelete: false });
    expect(redirect).not.toHaveBeenCalled();
    expectNavigationWarning(formComponent, false);

    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = 'Edit after delete';
    input.dispatchEvent(new Event('input'));
    expectNavigationWarning(formComponent, true);

    await formComponent.saveForm();
    expect(update).toHaveBeenCalledTimes(1);
    expect(formComponent.conflictState()?.status).toBe('deleted');
    expectNavigationWarning(formComponent, true);
  });

  for (const navigation of ['redirect', 'workflow reload'] as const) {
    it(`allows a successful save to trigger a ${navigation} without an unload warning`, fakeAsync(async () => {
      const { formComponent } = await createConcurrencyTestForm();
      const title = formComponent.form!.get('title')!;
      title.setValue('Saved title');
      title.markAsDirty();
      const nextFingerprint = navigation === 'workflow reload' ? 'sha256:destination_form' : 'sha256:form_1';
      spyOn(formComponent.recordService, 'update').and.resolveTo(
        persistedSaveResponse({
          oid: 'oid-123',
          concurrency: { revision: 5, formFingerprint: nextFingerprint },
        })
      );
      const reload = spyOn(formComponent as unknown as { reloadWindow(): void }, 'reloadWindow').and.callFake(() =>
        expectNavigationWarning(formComponent, false)
      );
      const redirect = spyOn(
        formComponent as unknown as { changeLocationHref(url: string): void },
        'changeLocationHref'
      ).and.callFake(() => expectNavigationWarning(formComponent, false));

      expectNavigationWarning(formComponent, true);
      await formComponent.saveForm(
        navigation === 'workflow reload'
          ? { targetStep: 'active' }
          : { closeOnSave: true, redirectLocation: '/next', redirectDelaySeconds: 0 }
      );
      tick(0);

      expect(reload).toHaveBeenCalledTimes(navigation === 'workflow reload' ? 1 : 0);
      expect(redirect).toHaveBeenCalledTimes(navigation === 'redirect' ? 1 : 0);
    }));
  }

  it('warns before navigation for unresolved memory-only work and bypasses only the explicit exported reload', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.form?.get('title')?.setValue('Unsaved title');
    (formComponent as any).captureConflictResponse(conflictSaveResponse('form-changed'));
    const localStorageSpy = spyOn(window.localStorage, 'setItem');
    const sessionStorageSpy = spyOn(window.sessionStorage, 'setItem');
    (formComponent as any).window = null;

    const firstEvent = { preventDefault: jasmine.createSpy('preventDefault'), returnValue: '' } as any;
    expect(formComponent.protectUnresolvedConflictNavigation(firstEvent)).toBe(
      'Leaving will discard unresolved changes.'
    );
    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(firstEvent.returnValue).toBe('Leaving will discard unresolved changes.');

    const reloadSpy = spyOn<any>(formComponent, 'reloadWindow');
    formComponent.reloadCurrentFormAfterConflict();
    expect(reloadSpy).not.toHaveBeenCalled();
    const explicitReloadEvent = { preventDefault: jasmine.createSpy('preventDefault'), returnValue: '' } as any;
    expect(formComponent.protectUnresolvedConflictNavigation(explicitReloadEvent)).toBe(
      'Leaving will discard unresolved changes.'
    );
    expect(explicitReloadEvent.preventDefault).toHaveBeenCalledTimes(1);

    const laterEvent = { preventDefault: jasmine.createSpy('preventDefault'), returnValue: '' } as any;
    expect(formComponent.protectUnresolvedConflictNavigation(laterEvent)).toBe(
      'Leaving will discard unresolved changes.'
    );
    expect(localStorageSpy).not.toHaveBeenCalled();
    expect(sessionStorageSpy).not.toHaveBeenCalled();
  });

  it('cleans one-shot navigation state on destroy', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();

    (formComponent as any).allowConflictNavigationOnce = true;
    fixture.destroy();
    expect((formComponent as any).allowConflictNavigationOnce).toBeFalse();
    expect((formComponent as any).window).toBeNull();
  });

  it('parses request params on startup and exposes accessors', () => {
    setWindowSearch('?focusTabId=tab2&workspace=active&flag&multi=a&multi=b&empty=');

    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;

    expect(formComponent.requestParams()).toEqual({
      focusTabId: 'tab2',
      workspace: 'active',
      flag: true,
      multi: ['a', 'b'],
      empty: '',
    });
    expect(formComponent.getRequestParam('focusTabId')).toBe('tab2');
    expect(formComponent.getRequestParam('missing')).toBeUndefined();
  });

  it('refreshRequestParamsFromUrl updates the runtime request params', () => {
    setWindowSearch('?initial=one');

    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    expect(formComponent.requestParams()).toEqual({ initial: 'one' });

    setWindowSearch('?flag&multi=one&multi=two&empty=');
    formComponent.refreshRequestParamsFromUrl();

    expect(formComponent.requestParams()).toEqual({
      flag: true,
      multi: ['one', 'two'],
      empty: '',
    });
  });

  for (const scenario of [
    { name: 'enabled for a saved record', meta: { generationEnabled: true }, oid: 'saved-record', loads: true },
    { name: 'disabled for a saved record', meta: { generationEnabled: false }, oid: 'saved-record', loads: false },
    { name: 'missing the capability flag', meta: {}, oid: 'saved-record', loads: false },
    { name: 'enabled for an unsaved form', meta: { generationEnabled: true }, oid: '', loads: false },
  ]) {
    it(`gates automatic generation provenance when ${scenario.name}`, async () => {
      const config: FormConfigFrame = {
        name: 'generation-provenance-gate',
        componentDefinitions: [
          {
            name: 'title',
            model: { class: 'SimpleInputModel', config: { value: 'Saved title' } },
            component: { class: 'SimpleInputComponent' },
          },
        ],
      };
      const { fixture, formComponent } = await createFormAndWaitForReady(config, { oid: scenario.oid });
      const formService = TestBed.inject(FormService);
      const provenance = TestBed.inject(GenerationProvenanceStoreService);
      const map = await formService.createFormComponentsMap(
        config,
        formService.buildLineagePaths({
          angularComponents: [],
          dataModel: [],
          formConfig: ['componentDefinitions'],
          layout: [],
        }),
        scenario.meta
      );
      spyOn(formService, 'downloadFormComponents').and.resolveTo(map);
      const load = spyOn(provenance, 'load').and.resolveTo();
      const clear = spyOn(provenance, 'clear');

      await formComponent.downloadAndCreateFormComponents();

      expect(formComponent.form?.get('title')?.value).toBe('Saved title');
      expect(clear).toHaveBeenCalled();
      if (scenario.loads) expect(load).toHaveBeenCalledOnceWith('saved-record');
      else expect(load).not.toHaveBeenCalled();
      fixture.destroy();
    });
  }

  it('exposes server role names and the current oid independently of request parameters', async () => {
    const { formComponent } = await createFormAndWaitForReady({
      name: 'runtime-context',
      componentDefinitions: [
        { name: 'title', model: { class: 'SimpleInputModel' }, component: { class: 'SimpleInputComponent' } },
      ],
    });
    formComponent.formDefMap!.formConfigMeta = { runtimeContext: { user: { roles: ['Admin', 'Researcher'] } } };
    formComponent.oid.set('saved-oid');
    formComponent.refreshRequestParamsFromUrl('http://localhost/?oid=spoofed&rdmpOid=source-oid');
    expect(formComponent.getExpressionRuntimeContext()).toEqual({
      user: { roles: ['Admin', 'Researcher'] },
      oid: 'saved-oid',
      requestParams: { oid: 'spoofed', rdmpOid: 'source-oid' },
    });
    expect(formComponent.getQuerySource()!.runtimeContext).toEqual(formComponent.getExpressionRuntimeContext());
    formComponent.oid.set('updated-oid');
    expect(formComponent.getExpressionRuntimeContext()['oid']).toBe('updated-oid');
  });

  it('returns an empty request-param map when the URL has no query string', () => {
    setWindowSearch('');

    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;

    expect(formComponent.requestParams()).toEqual({});
  });

  it('should call saveForm when form.save.execute is published (Task 15)', async () => {
    // Ensure initComponent runs so the EventBus subscription is created
    const formConfig: FormConfigFrame = {
      name: 'save-exec-test',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_exec',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'trigger save exec',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);

    const spy = spyOn(formComponent, 'saveForm').and.stub();

    // Publish execute command after subscription is in place
    bus.publish(
      createFormSaveExecuteEvent({
        force: true,
        enabledValidationGroups: ['none'],
        operation: 'submit',
        targetStep: 'S1',
      })
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({
      force: true,
      operation: 'submit',
      targetStep: 'S1',
      enabledValidationGroups: ['none'],
      closeOnSave: undefined,
      redirectLocation: undefined,
      redirectDelaySeconds: undefined,
    });
  });

  it('broadcastFormStatus publishes current validation status and refreshes the status signal', async () => {
    const formConfig: FormConfigFrame = {
      name: 'broadcast-form-status',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_status',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'status value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormValidationBroadcastEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_VALIDATION_BROADCAST).subscribe(event => events.push(event));

    try {
      formComponent.broadcastFormStatus();

      expect(events.length).toBe(1);
      expect(events[0].isValid).toBe(formComponent.dataStatus.valid);
      expect(events[0].errors).toBe(formComponent.dataStatus.errors);
      expect(events[0].status).toEqual(formComponent.dataStatus);
      expect(formComponent.formGroupStatus()).toEqual(formComponent.dataStatus);
    } finally {
      sub.unsubscribe();
    }
  });

  it('broadcasts the settled result of form-level async validation without restarting it', async () => {
    const formConfig: FormConfigFrame = {
      name: 'async-form-validator-status-broadcast',
      debugValue: false,
      defaultComponentConfig: { defaultComponentCssClasses: 'row' },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'async_field',
          model: { class: 'SimpleInputModel', config: { value: 'ready' } },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);
    const broadcasts: FormValidationBroadcastEvent[] = [];
    const sub = bus
      .select$(FormComponentEventType.FORM_VALIDATION_BROADCAST)
      .subscribe(event => broadcasts.push(event));
    let validatorCalls = 0;

    try {
      formComponent.form!.setAsyncValidators([
        async () => {
          validatorCalls += 1;
          await Promise.resolve();
          return null;
        },
      ]);
      formComponent.form!.updateValueAndValidity();
      await fixture.whenStable();

      expect(validatorCalls).toBe(1);
      expect(formComponent.form!.status).toBe('VALID');
      expect(broadcasts.length).toBeGreaterThan(0);
      const settledBroadcast = broadcasts[broadcasts.length - 1];
      expect(settledBroadcast?.status?.pending).toBeFalse();
      expect(settledBroadcast?.isValid).toBeTrue();
    } finally {
      sub.unsubscribe();
    }
  });

  it('broadcastFormStatus is a no-op when the form has not been created yet', () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const bus = TestBed.inject(FormComponentEventBus);
    const publishSpy = spyOn(bus, 'publish').and.callThrough();

    formComponent.broadcastFormStatus();

    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('broadcasts refreshed validation status after validation groups change', async () => {
    const formConfig: FormConfigFrame = {
      name: 'validation-group-status-broadcast',
      debugValue: false,
      validationGroups: {
        none: { description: '', initialMembership: 'none' },
        tester: { description: '' },
      },
      enabledValidationGroups: ['none'],
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'required_when_tester',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: '',
              validators: [{ class: 'required', groups: { include: ['tester'] } }],
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormValidationBroadcastEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_VALIDATION_BROADCAST).subscribe(event => events.push(event));

    try {
      expect(formComponent.form?.valid).toBeTrue();

      bus.publish(
        createFormValidationGroupsChangeRequestEvent({
          initial: 'current',
          groups: { include: ['tester'] },
        })
      );
      fixture.detectChanges();
      await fixture.whenStable();

      expect(formComponent.enabledValidationGroups).toEqual(['none', 'tester']);
      expect(formComponent.form?.valid).toBeFalse();
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(events[events.length - 1].isValid).toBeFalse();
      expect(events[events.length - 1].status).toEqual(formComponent.dataStatus);
      expect(formComponent.formGroupStatus()).toEqual(formComponent.dataStatus);
    } finally {
      sub.unsubscribe();
    }
  });

  it('allows legacy callers to invoke saveForm directly (Task 17)', async () => {
    const formConfig: FormConfigFrame = {
      name: 'legacy-save',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_legacy',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'legacy value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { formComponent } = await createFormAndWaitForReady(formConfig);
    const submitSpy = spyOn(formComponent, 'saveForm').and.stub();
    await formComponent.saveForm({
      force: true,
      targetStep: 'legacy-step',
      enabledValidationGroups: ['none'],
    });
    expect(submitSpy).toHaveBeenCalledWith({
      force: true,
      targetStep: 'legacy-step',
      enabledValidationGroups: ['none'],
    });
  });

  it('waits for pending async validation before saving', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    let resolveValidation: (() => void) | undefined;
    let validatorRuns = 0;
    const asyncValidator = () => {
      validatorRuns += 1;
      if (validatorRuns === 1) {
        return new Promise<null>(resolve => {
          resolveValidation = () => resolve(null);
        });
      }
      return new Promise<null>(() => undefined);
    };
    formComponent.form = new FormGroup(
      {
        async_field: new FormControl('ready'),
      },
      {
        asyncValidators: [asyncValidator],
      }
    );
    formComponent.oid.set('oid-123');
    formComponent.form.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    let saveCompleted = false;
    const savePromise = formComponent.saveForm().then(() => {
      saveCompleted = true;
    });
    await Promise.resolve();

    expect(formComponent.form.pending).toBeTrue();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(saveCompleted).toBeFalse();

    resolveValidation?.();
    await savePromise;

    expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { async_field: 'ready' }, '', undefined, {});
    expect(saveCompleted).toBeTrue();
    expect(validatorRuns).toBe(1);
  });

  it('waits for pending async validation started without emitting form events', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    let resolveValidation: (() => void) | undefined;
    const asyncValidator = () =>
      new Promise<null>(resolve => {
        resolveValidation = () => resolve(null);
      });
    formComponent.form = new FormGroup({
      async_field: new FormControl('ready'),
    });
    formComponent.form.setAsyncValidators([asyncValidator]);
    formComponent.form.updateValueAndValidity({ emitEvent: false });
    formComponent.oid.set('oid-123');
    formComponent.form.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    const savePromise = formComponent.saveForm();
    await Promise.resolve();

    expect(formComponent.form.pending).toBeTrue();
    expect(updateSpy).not.toHaveBeenCalled();

    resolveValidation?.();
    await savePromise;

    expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { async_field: 'ready' }, '', undefined, {});
  });

  it('saves without delay when validation is already settled', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({
      settled_field: new FormControl('ready'),
    });
    formComponent.oid.set('oid-123');
    formComponent.form.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    await formComponent.saveForm();

    expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { settled_field: 'ready' }, '', undefined, {});
  });

  it('does not save invalid forms when forced', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({
      required_field: new FormControl('', Validators.required),
    });
    formComponent.form.updateValueAndValidity();
    formComponent.oid.set('oid-123');
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    await formComponent.saveForm({ force: true, targetStep: 'review' });

    expect(formComponent.form.invalid).toBeTrue();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('keeps conflict recovery separate from form validation errors', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    const response = staleSaveResponse();
    response.problems[0].issues.push({ field: 'title', code: 'record-revision-stale', message: 'The record changed.' });
    (formComponent as any).captureConflictResponse(response);
    (formComponent as any).applyServerSaveProblems(response);
    expect(formComponent.conflictState()).not.toBeNull();
    expect(formComponent.form?.errors).toBeNull();
    expect(formComponent.form!.get('title')!.errors).toBeNull();
  });

  it('replaces prior server errors with uniquely keyed translated save issues', function () {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const control = new FormControl('value');
    control.setErrors({ required: true, 'server#old': { class: 'server' } });
    formComponent.form = new FormGroup({ title: control });

    (formComponent as any).clearServerSaveProblems();
    (formComponent as any).applyServerSaveProblems({
      requestId: 'request-1',
      problems: [
        {
          kind: 'validation',
          phase: 'pre-save',
          issues: [
            { field: 'title', message: '@record-save-failed' },
            { pointer: '/metadata/title', message: '@record-save-invalid-hook-configuration' },
          ],
        },
      ],
    });

    expect(control.errors?.['required']).toBeTrue();
    expect(control.errors?.['server#old']).toBeUndefined();
    expect(control.errors?.['server#0']).toEqual({ class: 'server', message: '@record-save-failed', params: {} });
    expect(control.errors?.['server#1']).toEqual({
      class: 'server',
      message: '@record-save-invalid-hook-configuration',
      params: {},
    });
  });

  it('clears rejected source field errors from display controls outside the saved form on retry', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const sourceName = new FormControl('Alice Alpha');
    const sourceEmail = new FormControl('alpha@example.test');
    const localNote = new FormControl('local edit');
    formComponent.form = new FormGroup({ localNote });
    formComponent.oid.set('oid-123');
    // Disabled/display-only fields can remain in component entries without
    // belonging to the persisted form tree. Server issues still target them.
    formComponent.componentDefArr = [
      {
        name: 'sourceCi',
        compConfigJson: { name: 'sourceCi' } as any,
        formControlMap: { name: sourceName, email: sourceEmail },
        lineagePaths: { angularComponents: ['sourceCi'], dataModel: ['sourceCi'] } as any,
      },
    ];
    (formComponent as any).applyServerSaveProblems({
      problems: [
        {
          kind: 'validation',
          phase: 'pre-save',
          issues: [
            { pointer: '/metadata/sourceCi/name', message: 'Name is required' },
            { pointer: '/metadata/sourceCi/email', message: 'Email is required' },
          ],
        },
      ],
    });
    expect(sourceName.errors?.['server#0']).toBeDefined();
    expect(sourceEmail.errors?.['server#1']).toBeDefined();
    // Clearing save problems must retain unrelated client validation.
    sourceName.setErrors({ ...sourceName.errors, required: true });
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    await formComponent.saveForm({ force: true });

    expect(updateSpy).toHaveBeenCalled();
    expect(sourceName.errors).toEqual({ required: true });
    expect(sourceEmail.errors).toBeNull();
    fixture.destroy();
  });

  it('leaves ambiguous repeatable pointer suffixes at form level', function () {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const first = new FormControl('one');
    const second = new FormControl('two');
    formComponent.form = new FormGroup({ repeatable: new FormGroup({}) });
    formComponent.componentDefArr = [
      {
        name: 'title',
        compConfigJson: {} as any,
        model: { formControl: first } as any,
        lineagePaths: { dataModel: ['repeatable', 0, 'title'] } as any,
      },
      {
        name: 'title',
        compConfigJson: {} as any,
        model: { formControl: second } as any,
        lineagePaths: { dataModel: ['repeatable', 1, 'title'] } as any,
      },
    ];

    (formComponent as any).applyServerSaveProblems({
      problems: [
        {
          kind: 'validation',
          phase: 'pre-save',
          issues: [{ pointer: '/metadata/missing/title', message: '@record-save-failed' }],
        },
      ],
    });

    expect(first.errors).toBeNull();
    expect(second.errors).toBeNull();
    expect(formComponent.form.errors?.['server#0']).toEqual({
      class: 'server',
      message: '@record-save-failed',
      params: {},
    });
  });

  it('maps server validator ownership and metadata to the configured target field', function () {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const source = new FormControl('source');
    const target = new FormControl('target');
    formComponent.form = new FormGroup({ source, target });
    formComponent.componentDefArr = [
      {
        name: 'source',
        compConfigJson: { name: 'source' } as any,
        model: { formControl: source } as any,
        lineagePaths: {
          formConfig: ['componentDefinitions', 0],
          dataModel: ['source'],
          angularComponents: ['source'],
          angularComponentsJsonPointer: '/source',
        } as any,
      },
      {
        name: 'target',
        compConfigJson: { name: 'target' } as any,
        model: { formControl: target } as any,
        lineagePaths: {
          formConfig: ['componentDefinitions', 1],
          dataModel: ['target'],
          angularComponents: ['details', 'target'],
          angularComponentsJsonPointer: '/details/target',
        } as any,
      },
    ];
    const bus = TestBed.inject(FormComponentEventBus);
    const focusEvents: any[] = [];
    const sub = bus.select$(FormComponentEventType.FIELD_FOCUS_REQUEST).subscribe(event => focusEvents.push(event));

    try {
      (formComponent as any).applyServerSaveProblems({
        requestId: 'request-target',
        problems: [
          {
            kind: 'validation',
            phase: 'pre-save',
            issues: [
              {
                pointer: '/source',
                message: '@validator-error-min-length',
                class: 'minLength',
                params: { requiredLength: 3, actualLength: 2 },
                targetField: { formConfig: ['componentDefinitions', 1] },
                lineagePaths: { angularComponents: ['source'] },
              },
            ],
          },
        ],
      });

      expect(source.errors).toBeNull();
      expect(target.errors?.['server#0']).toEqual({
        class: 'minLength',
        message: '@validator-error-min-length',
        params: { requiredLength: 3, actualLength: 2 },
        targetField: { formConfig: ['componentDefinitions', 1] },
      });
      expect(focusEvents.length).toBe(1);
      expect(focusEvents[0].lineagePath).toEqual(['details', 'target']);
      expect(focusEvents[0].requestId).toBe('request-target');
    } finally {
      sub.unsubscribe();
    }
  });

  it('uses server lineage to select one nested repeatable field without a pointer', function () {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const first = new FormControl('one');
    const second = new FormControl('two');
    formComponent.form = new FormGroup({ repeatable: new FormGroup({}) });
    formComponent.componentDefArr = [
      {
        name: 'title',
        compConfigJson: { name: 'title' } as any,
        model: { formControl: first } as any,
        lineagePaths: {
          dataModel: ['repeatable', 0, 'title'],
          angularComponents: ['repeatable', 0, 'title'],
        } as any,
      },
      {
        name: 'title',
        compConfigJson: { name: 'title' } as any,
        model: { formControl: second } as any,
        lineagePaths: {
          dataModel: ['repeatable', 1, 'title'],
          angularComponents: ['repeatable', 1, 'title'],
        } as any,
      },
    ];

    (formComponent as any).applyServerSaveProblems({
      problems: [
        {
          kind: 'validation',
          phase: 'pre-save',
          issues: [
            {
              message: '@validator-error-required',
              lineagePaths: { dataModel: ['repeatable', 1, 'title'] },
            },
          ],
        },
      ],
    });

    expect(first.errors).toBeNull();
    expect(second.errors?.['server#0']).toEqual({
      class: 'server',
      message: '@validator-error-required',
      params: {},
    });
  });

  it('emits the unknown outcome language key without pre-translating it', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({ title: new FormControl('changed') });
    formComponent.form.markAsDirty();
    formComponent.oid.set('oid-123');
    spyOn(formComponent.recordService, 'update').and.resolveTo({
      outcome: 'unknown',
      requestId: 'request-unknown',
      isComplete: () => false,
      wasPersisted: () => false,
    } as any);
    const bus = TestBed.inject(FormComponentEventBus);
    const failureEvents: any[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_FAILURE).subscribe(event => failureEvents.push(event));

    try {
      await formComponent.saveForm();

      expect(failureEvents.length).toBe(1);
      expect(failureEvents[0].error).toBe('@dmpt-form-save-unknown-update');
      expect(failureEvents[0].requestId).toBe('request-unknown');
    } finally {
      sub.unsubscribe();
    }
  });

  it('keeps valid edits dirty and retryable after an uncertain transport failure', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({ title: new FormControl('Retry this value', Validators.required) });
    formComponent.form.markAsDirty();
    formComponent.oid.set('oid-123');
    spyOn(formComponent.recordService, 'update').and.resolveTo(retryFailureResponse('unknown'));

    await formComponent.saveForm();

    expect(formComponent.form.valid).toBeTrue();
    expect(formComponent.form.dirty).toBeTrue();
    expect(formComponent.form.getRawValue()).toEqual({ title: 'Retry this value' });
  });

  it('emits a persisted warning without requesting close or redirect', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({ title: new FormControl('changed') });
    formComponent.form.markAsDirty();
    formComponent.oid.set('oid-123');
    spyOn(formComponent.recordService, 'update').and.resolveTo(
      persistedSaveResponse({
        outcome: 'saved-with-warnings',
        isComplete: () => false,
        requestId: 'request-warning',
        metadata: { postSaveSyncWarning: 'true' },
      })
    );
    const bus = TestBed.inject(FormComponentEventBus);
    const successEvents: FormSaveSuccessEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(event => successEvents.push(event));

    try {
      await formComponent.saveForm({ closeOnSave: true, redirectLocation: '/next', redirectDelaySeconds: 5 });

      expect(successEvents.length).toBe(1);
      expect(successEvents[0].response?.outcome).toBe('saved-with-warnings');
      expect(successEvents[0].requestId).toBe('request-warning');
      expect(successEvents[0].closeOnSave).toBeUndefined();
      expect(successEvents[0].redirectLocation).toBeUndefined();
      expect(formComponent.saveResponse()?.outcome).toBe('saved-with-warnings');
    } finally {
      sub.unsubscribe();
    }
  });

  it('requests Save & Close for a complete save with schema and advisory diagnostics', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({ title: new FormControl('changed') });
    formComponent.form.markAsDirty();
    formComponent.oid.set('oid-123');
    const response = RecordActionResult.fromResponse(
      {
        meta: {
          outcome: 'saved-with-warnings',
          oid: 'oid-123',
          problems: [
            { kind: 'validation', source: 'schema', phase: 'schema', issues: [{ message: 'Type mismatch' }] },
            { kind: 'validation', source: 'advisory', phase: 'pre-save', issues: [{ message: 'Consider a FoR code' }] },
          ],
          completion: { attachments: { status: 'not-required', items: [] } },
        },
      },
      200,
      '11111111-1111-4111-8111-111111111111'
    );
    spyOn(formComponent.recordService, 'update').and.resolveTo(response);
    const bus = TestBed.inject(FormComponentEventBus);
    const successEvents: FormSaveSuccessEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(event => successEvents.push(event));

    try {
      await formComponent.saveForm({ closeOnSave: true });
      expect(response.isComplete()).toBeTrue();
      expect(successEvents.length).toBe(1);
      expect(successEvents[0].closeOnSave).toBeTrue();
      expect(successEvents[0].response?.problems?.[0].source).toBe('schema');
      expect(successEvents[0].response?.problems?.[1].source).toBe('advisory');
    } finally {
      sub.unsubscribe();
    }
  });

  it('requests Save & Close for a complete save with advisory suggestions', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({ title: new FormControl('changed') });
    formComponent.form.markAsDirty();
    formComponent.oid.set('oid-123');
    const response = RecordActionResult.fromResponse(
      {
        meta: {
          outcome: 'saved',
          oid: 'oid-123',
          problems: [
            { kind: 'validation', source: 'advisory', phase: 'pre-save', issues: [{ message: 'Consider a FoR code' }] },
          ],
        },
      },
      200,
      '11111111-1111-4111-8111-111111111111'
    );
    spyOn(formComponent.recordService, 'update').and.resolveTo(response);
    const bus = TestBed.inject(FormComponentEventBus);
    const successEvents: FormSaveSuccessEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(event => successEvents.push(event));

    try {
      await formComponent.saveForm({ closeOnSave: true });
      expect(successEvents.length).toBe(1);
      expect(successEvents[0].closeOnSave).toBeTrue();
      expect(successEvents[0].response?.problems?.[0].source).toBe('advisory');
    } finally {
      sub.unsubscribe();
    }
  });

  it('reports undefined and unmodified forms as distinct save failures', async () => {
    const undefinedFixture = TestBed.createComponent(FormComponent);
    const undefinedComponent = undefinedFixture.componentInstance;
    const undefinedBus = TestBed.inject(FormComponentEventBus);
    const undefinedFailures: any[] = [];
    const undefinedSub = undefinedBus
      .select$(FormComponentEventType.FORM_SAVE_FAILURE)
      .subscribe(event => undefinedFailures.push(event));

    await undefinedComponent.saveForm();

    expect(undefinedFailures[undefinedFailures.length - 1]?.error).toBe('@dmpt-form-not-defined');
    undefinedSub.unsubscribe();

    const modifiedFixture = TestBed.createComponent(FormComponent);
    const modifiedComponent = modifiedFixture.componentInstance;
    modifiedComponent.form = new FormGroup({ title: new FormControl('unchanged') });
    const modifiedBus = TestBed.inject(FormComponentEventBus);
    const modifiedFailures: any[] = [];
    const modifiedSub = modifiedBus
      .select$(FormComponentEventType.FORM_SAVE_FAILURE)
      .subscribe(event => modifiedFailures.push(event));

    await modifiedComponent.saveForm();

    expect(modifiedFailures[modifiedFailures.length - 1]?.error).toBe('@dmpt-form-not-modified');
    modifiedSub.unsubscribe();
  });

  it('maps angular JSON pointers to lineage-aware focus requests', () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    const control = new FormControl('value');
    formComponent.form = new FormGroup({ title: control });
    formComponent.componentDefArr = [
      {
        name: 'title',
        compConfigJson: {},
        model: { formControl: control },
        lineagePaths: {
          angularComponents: ['section', 'title'],
          angularComponentsJsonPointer: '/section/title',
          dataModel: ['title'],
        },
      } as any,
    ];
    const bus = TestBed.inject(FormComponentEventBus);
    const focusEvents: any[] = [];
    const sub = bus.select$(FormComponentEventType.FIELD_FOCUS_REQUEST).subscribe(event => focusEvents.push(event));

    try {
      (formComponent as any).applyServerSaveProblems({
        requestId: 'request-focus',
        problems: [
          {
            kind: 'validation',
            phase: 'pre-save',
            issues: [{ pointer: '/section/title', message: '@record-save-failed' }],
          },
        ],
      });

      expect(control.errors?.['server#0']).toBeDefined();
      expect(focusEvents.length).toBe(1);
      expect(focusEvents[0].lineagePath).toEqual(['section', 'title']);
      expect(focusEvents[0].requestId).toBe('request-focus');
      expect(focusEvents[0].source).toBe('server-save-validation');
    } finally {
      sub.unsubscribe();
    }
  });

  it('treats saved-with-warnings as a persisted operation save without closing the form', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup({ title: new FormControl('changed') });
    formComponent.form.markAsDirty();
    formComponent.oid.set('oid-123');
    const response = persistedSaveResponse({
      outcome: 'saved-with-warnings',
      requestId: 'request-warning',
      isComplete: () => false,
    });
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(response);
    const bus = TestBed.inject(FormComponentEventBus);
    const successEvents: FormSaveSuccessEvent[] = [];
    const failureEvents: any[] = [];
    const successSub = bus
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .subscribe(event => successEvents.push(event));
    const failureSub = bus
      .select$(FormComponentEventType.FORM_SAVE_FAILURE)
      .subscribe(event => failureEvents.push(event));

    try {
      await formComponent.saveForm({
        force: true,
        operation: 'publish',
        targetStep: 'published',
        enabledValidationGroups: ['all', 'publish'],
        closeOnSave: true,
      });

      expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { title: 'changed' }, 'published', 'publish', {});
      expect(successEvents.length).toBe(1);
      expect(successEvents[0].response?.outcome).toBe('saved-with-warnings');
      expect(successEvents[0].closeOnSave).toBeUndefined();
      expect(failureEvents).toEqual([]);
    } finally {
      successSub.unsubscribe();
      failureSub.unsubscribe();
    }
  });

  it('fails save when pending async validation times out', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    (formComponent as any).pendingValidationTimeoutMs = 1;
    formComponent.form = new FormGroup(
      {
        async_field: new FormControl('ready'),
      },
      {
        asyncValidators: [() => new Promise<null>(() => undefined)],
      }
    );
    formComponent.oid.set('oid-123');
    formComponent.form.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());
    const bus = TestBed.inject(FormComponentEventBus);
    const failureEvents: any[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_FAILURE).subscribe(event => failureEvents.push(event));

    try {
      await formComponent.saveForm();

      expect(updateSpy).not.toHaveBeenCalled();
      expect(failureEvents.length).toBe(1);
      expect(failureEvents[0]).toEqual(
        jasmine.objectContaining({
          kind: 'client-validation',
          error: '@dmpt-form-validation-timeout',
        })
      );
    } finally {
      sub.unsubscribe();
    }
  });

  it('restores interactive validators when a different save group times out', async () => {
    const { formComponent } = await createFormAndWaitForReady({
      name: 'timed-out-save-validation',
      enabledValidationGroups: ['all'],
      validationGroups: {
        all: { description: '', initialMembership: 'all' },
        slow: { description: '', initialMembership: 'none' },
      },
      validators: [
        {
          class: 'jsonata-expression',
          groups: { include: ['slow'], exclude: ['all'] },
          config: { expression: 'true', evaluator: () => new Promise<boolean>(() => undefined) },
        },
      ],
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: { value: 'Draft title' } },
        },
      ],
    });
    (formComponent as any).pendingValidationTimeoutMs = 1;
    const update = spyOn(formComponent.recordService, 'update');
    const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();

    await formComponent.saveForm({ force: true, enabledValidationGroups: ['slow'] });

    expect(update).not.toHaveBeenCalled();
    expect(formComponent.enabledValidationGroups).toEqual(['all']);
    expect(formComponent.form!.valid).toBeTrue();
    expect(publish).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FORM_SAVE_FAILURE,
        error: '@dmpt-form-validation-timeout',
      })
    );
  });

  it('does not save when destroyed while async validation is pending', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.form = new FormGroup(
      {
        async_field: new FormControl('ready'),
      },
      {
        asyncValidators: [() => new Promise<null>(() => undefined)],
      }
    );
    formComponent.oid.set('oid-123');
    formComponent.form.markAsDirty();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    const savePromise = formComponent.saveForm();
    await Promise.resolve();
    expect(formComponent.form.pending).toBeTrue();

    formComponent.ngOnDestroy();
    await savePromise;

    expect(updateSpy).not.toHaveBeenCalled();
  });

  // Exercises the pending-validation save path under the full production
  // subscription stack. createFormAndWaitForReady wires up formGroupChangesSub
  // (form.events -> broadcastFormStatus), which the bare-FormGroup tests above
  // skip. When the validator resolves, Angular emits a StatusChangeEvent in the
  // same Angular tick that saveForm() resumes; this test pins down that the
  // resulting broadcastFormStatus call does not deadlock or torpedo the save.
  it('completes save when async validation resolves with form.events subscription live', async () => {
    const formConfig: FormConfigFrame = {
      name: 'async-validation-broadcast-subscription',
      debugValue: false,
      defaultComponentConfig: { defaultComponentCssClasses: 'row' },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'async_field',
          model: { class: 'SimpleInputModel', config: { value: 'ready' } },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);

    // Single barrier shared across every call to the async validator: any
    // re-trigger (including broadcastFormStatus -> updateValueAndValidity) awaits
    // the same promise, so the form stays pending until we explicitly release it.
    let releaseBarrier!: (value: null) => void;
    const barrier = new Promise<null>(resolve => {
      releaseBarrier = resolve;
    });
    const asyncValidator = () => barrier;

    formComponent.form!.markAsDirty();
    formComponent.form!.setAsyncValidators([asyncValidator]);
    formComponent.form!.updateValueAndValidity();
    await Promise.resolve();
    expect(formComponent.form!.pending).toBeTrue();

    const broadcastSpy = spyOn(formComponent, 'broadcastFormStatus').and.callThrough();
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    const bus = TestBed.inject(FormComponentEventBus);
    const successEvents: FormSaveSuccessEvent[] = [];
    const failureEvents: any[] = [];
    const validationBroadcasts: FormValidationBroadcastEvent[] = [];
    const successSub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(evt => successEvents.push(evt));
    const failureSub = bus.select$(FormComponentEventType.FORM_SAVE_FAILURE).subscribe(evt => failureEvents.push(evt));
    const broadcastEventSub = bus
      .select$(FormComponentEventType.FORM_VALIDATION_BROADCAST)
      .subscribe(evt => validationBroadcasts.push(evt));

    try {
      const savePromise = formComponent.saveForm();
      await Promise.resolve();
      expect(updateSpy).not.toHaveBeenCalled();
      expect(formComponent.form!.pending).toBeTrue();

      const broadcastCallsBeforeResolve = broadcastSpy.calls.count();
      const broadcastEventsBeforeResolve = validationBroadcasts.length;

      releaseBarrier(null);
      await savePromise;

      // The formGroupChangesSub subscription must have fired broadcastFormStatus
      // at least once between releasing the barrier and the save completing.
      // That call publishes a FORM_VALIDATION_BROADCAST with the already-settled
      // status (it does not re-run validators on this path); if publishing that
      // broadcast interfered with the save resumption we would either see no
      // update call or a FORM_SAVE_FAILURE.
      expect(broadcastSpy.calls.count()).toBeGreaterThan(broadcastCallsBeforeResolve);
      expect(validationBroadcasts.length).toBeGreaterThan(broadcastEventsBeforeResolve);
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy.calls.mostRecent().args[1]).toEqual({ async_field: 'ready' });
      expect(successEvents.length).toBe(1);
      expect(failureEvents.length).toBe(0);
    } finally {
      successSub.unsubscribe();
      failureSub.unsubscribe();
      broadcastEventSub.unsubscribe();
    }
  });

  it('applies requested validation groups before saving', async () => {
    const formConfig: FormConfigFrame = {
      name: 'grouped-save-validation',
      debugValue: false,
      enabledValidationGroups: ['all', 'value-driven'],
      validationGroups: {
        all: {
          description: 'Default validation group.',
          initialMembership: 'all',
        },
        'value-driven': {
          description: 'A group enabled by form values before review submit.',
          initialMembership: 'none',
        },
        'submit-for-review': {
          description: 'Review submission validation group.',
          initialMembership: 'none',
        },
      },
      componentDefinitions: [
        {
          name: 'dirty_field',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'dirty value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
        {
          name: 'review_required',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: '',
              validators: [
                {
                  class: 'required',
                  groups: {
                    include: ['submit-for-review'],
                    exclude: ['all'],
                  },
                },
              ],
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());
    formComponent.form?.markAsDirty();

    expect(formComponent.form?.valid).toBeTrue();

    await formComponent.saveForm({
      targetStep: 'queued',
      enabledValidationGroups: ['all', 'value-driven', 'submit-for-review'],
    });

    expect(formComponent.enabledValidationGroups).toEqual(['all', 'value-driven']);
    expect(formComponent.form?.valid).toBeTrue();
    expect(formComponent.form?.get('review_required')?.hasError('required')).toBeFalse();
    expect(formComponent.getValidationErrors(true)[0]?.errors[0]?.class).toBe('required');
    expect(updateSpy).not.toHaveBeenCalled();

    await formComponent.saveForm({
      targetStep: 'queued',
      enabledValidationGroups: ['all', 'value-driven', 'submit-for-review'],
    });

    expect(formComponent.enabledValidationGroups).toEqual(['all', 'value-driven']);
    expect(formComponent.form?.valid).toBeTrue();
    expect(formComponent.getValidationErrors(true)[0]?.errors[0]?.class).toBe('required');
    expect(updateSpy).not.toHaveBeenCalled();

    formComponent.form?.get('dirty_field')?.setValue('changed again');
    await fixture.whenStable();

    expect(formComponent.enabledValidationGroups).toEqual(['all', 'value-driven']);
    expect(formComponent.form?.get('review_required')?.hasError('required')).toBeFalse();
    expect(formComponent.form?.valid).toBeTrue();
    expect(formComponent.getValidationErrors(true)[0]?.errors[0]?.class).toBe('required');

    formComponent.form?.get('review_required')?.setValue('Reviewed');
    await fixture.whenStable();
    expect(formComponent.getValidationErrors(true)).toEqual([]);
  });

  it('switches root validators for drafts and full saves, revealing failures without moving focus', async () => {
    const formConfig: FormConfigFrame = {
      name: 'root-grouped-validation',
      enabledValidationGroups: ['all'],
      validationGroups: {
        all: { description: '', initialMembership: 'all' },
        'draft-minimum': { description: '', initialMembership: 'none' },
        'interactive-extra': { description: '', initialMembership: 'none' },
      },
      validators: [
        {
          class: 'jsonata-expression',
          config: { expression: 'left != right' },
          targetField: { angularComponents: ['left'] },
        },
      ],
      componentDefinitions: ['left', 'right'].map(name => ({
        name,
        component: { class: 'SimpleInputComponent' },
        model: { class: 'SimpleInputModel', config: { value: 'same' } },
      })),
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const form = formComponent.form!;
    const bus = TestBed.inject(FormComponentEventBus);
    const publish = spyOn(bus, 'publish').and.callThrough();
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    if (formComponent.dataStatus.pending) {
      await firstValueFrom(
        form.statusChanges.pipe(
          filter(() => !formComponent.dataStatus.pending),
          timeout({ first: 1000 })
        )
      );
    }
    expect(form.hasError('jsonata-expression')).toBeTrue();
    const settled = firstValueFrom(
      bus.select$(FormComponentEventType.FORM_VALIDATION_BROADCAST).pipe(
        filter(event => event.status?.pending === false && form.hasError('jsonata-expression')),
        timeout({ first: 1000 })
      )
    );
    await formComponent.saveForm({ force: true, enabledValidationGroups: ['draft-minimum'] });
    expect(update).toHaveBeenCalledTimes(1);
    await settled;
    expect(formComponent.enabledValidationGroups).toEqual(['all']);
    expect(form.hasError('jsonata-expression')).toBeTrue();
    expect(formComponent.formGroupStatus().pending).toBeFalse();

    bus.publish(
      createFormValidationGroupsChangeRequestEvent({ initial: 'none', groups: { include: ['draft-minimum'] } })
    );
    expect(form.hasError('jsonata-expression')).toBeFalse();
    const formElement: HTMLElement = fixture.nativeElement;
    const [targetInput, currentInput] = Array.from(
      formElement.querySelectorAll<HTMLInputElement>('redbox-simpleinput input')
    );
    const scroll = spyOn(targetInput, 'scrollIntoView');
    currentInput.focus({ preventScroll: true });
    expect(formElement.ownerDocument.activeElement).toBe(currentInput);
    publish.calls.reset();

    const fullSave = formComponent.saveForm({ force: true, enabledValidationGroups: ['all'] });
    form.get('left')!.setValue('edited during validation');
    form.get('right')!.setValue('edited during validation');
    bus.publish(createFormValidationGroupsChangeRequestEvent({ groups: { include: ['interactive-extra'] } }));
    expect(formComponent.enabledValidationGroups).toEqual(['all']);
    await fullSave;
    await fixture.whenStable();
    expect(formComponent.enabledValidationGroups).toEqual(['draft-minimum', 'interactive-extra']);
    expect(form.hasError('jsonata-expression')).toBeFalse();
    expect(formComponent.getValidationErrors(true)[0]?.errors[0]?.class).toBe('jsonata-expression');
    expect(update).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FORM_SAVE_FAILURE,
        kind: 'client-validation',
        error: '@dmpt-form-invalid',
      })
    );
    expect(publish).not.toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: FormComponentEventType.FIELD_FOCUS_REQUEST,
      })
    );
    expect(formElement.ownerDocument.activeElement).toBe(currentInput);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('restores nested group validity after temporary save validation', async () => {
    const formConfig: FormConfigFrame = {
      name: 'nested-grouped-save-validation',
      debugValue: false,
      enabledValidationGroups: ['none'],
      validationGroups: {
        none: {
          description: 'Allow incomplete draft saves.',
          initialMembership: 'none',
        },
        activation: {
          description: 'Validate fields required for activation.',
          initialMembership: 'all',
        },
      },
      componentDefinitions: [
        {
          name: 'description',
          model: {
            class: 'SimpleInputModel',
            config: { value: 'Original description' },
          },
          component: { class: 'SimpleInputComponent' },
        },
        {
          name: 'contributor_ci',
          model: { class: 'GroupModel' },
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'name',
                  model: {
                    class: 'SimpleInputModel',
                    config: {
                      value: '',
                      validators: [{ class: 'required' }],
                    },
                  },
                  component: { class: 'SimpleInputComponent' },
                },
              ],
            },
          },
        },
      ],
    };

    const { formComponent } = await createFormAndWaitForReady(formConfig);
    const updateSpy = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());

    expect(formComponent.form?.valid).toBeTrue();

    await formComponent.saveForm({
      force: true,
      targetStep: 'active',
      enabledValidationGroups: ['activation'],
    });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(formComponent.getValidationErrors(true)[0]?.lineagePaths.angularComponents).toEqual([
      'contributor_ci',
      'name',
    ]);
    expect(formComponent.enabledValidationGroups).toEqual(['none']);
    expect(formComponent.form?.get('contributor_ci.name')?.hasError('required')).toBeFalse();
    expect(formComponent.form?.get('contributor_ci')?.valid).toBeTrue();
    expect(formComponent.form?.valid).toBeTrue();
  });

  it('compares validation groups independent of order', () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance as unknown as {
      validationGroupNamesEqual: (first: string[], second: string[]) => boolean;
    };

    expect(formComponent.validationGroupNamesEqual(['all', 'value-driven'], ['value-driven', 'all'])).toBeTrue();
    expect(formComponent.validationGroupNamesEqual(['all', 'value-driven'], ['all', 'submit-for-review'])).toBeFalse();
  });

  it('omits disabled controls from Form Values Debug data', async () => {
    const formConfig: FormConfigFrame = {
      name: 'debug-filter-disabled',
      debugValue: true,
      componentDefinitions: [
        {
          name: 'enabled_text',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'enabled value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
        {
          name: 'disabled_group',
          model: {
            class: 'GroupModel',
            config: {
              disabled: true,
              value: {},
            },
          },
          component: {
            class: 'GroupComponent',
            config: {
              disabled: true,
              componentDefinitions: [],
            },
          },
        },
      ],
    };

    const { formComponent } = await createFormAndWaitForReady(formConfig);
    const debugValues = formComponent.getDebugFormValue();

    expect(debugValues['enabled_text']).toBe('enabled value');
    expect(debugValues['disabled_group']).toBeUndefined();
  });

  it('updates URL to edit path and publishes event after successful create', async () => {
    const formConfig: FormConfigFrame = {
      name: 'create-url-update',
      debugValue: false,
      componentDefinitions: [
        {
          name: 'text_create',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'create value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, {
      oid: '',
      recordType: 'rdmp',
      editMode: true,
      formName: 'default-1.0-draft',
      downloadAndCreateOnInit: false,
    });
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormSaveSuccessEvent[] = [];
    const eventContextOids: unknown[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(event => {
      events.push(event);
      eventContextOids.push(formComponent.getQuerySource()?.runtimeContext?.['oid']);
    });

    try {
      const location = fixture.debugElement.injector.get(Location);
      const replaceStateSpy = spyOn(location, 'replaceState').and.stub();
      (formComponent.recordService as any).brandingAndPortalUrl = 'http://localhost/default/rdmp';
      spyOn(formComponent.recordService, 'create').and.resolveTo(persistedSaveResponse({ oid: 'oid-123' }));

      expect(formComponent.getQuerySource()?.runtimeContext?.['oid']).toBe('');
      await formComponent.saveForm({ force: true });

      expect(formComponent.oid()).toBe('oid-123');
      expect(formComponent.getQuerySource()!.runtimeContext?.['oid']).toBe('oid-123');
      expect(replaceStateSpy).toHaveBeenCalledWith('/default/rdmp/record/edit/oid-123');

      expect(events.length).toBe(1);
      expect(eventContextOids).toEqual(['oid-123']);
      expect(events[0].type).toEqual(FormComponentEventType.FORM_SAVE_SUCCESS);
      expect(events[0].savedData).toEqual({ text_create: 'create value' });
      expect(events[0].oid).toEqual('oid-123');
      expect(events[0].response).toEqual(jasmine.objectContaining({ success: true, oid: 'oid-123', outcome: 'saved' }));
      expect(events[0].modelSnapshot).toEqual({ text_create: 'create value' });
      expect(events[0].closeOnSave).toEqual(undefined);
      expect(events[0].redirectLocation).toEqual(undefined);
      expect(events[0].redirectDelaySeconds).toEqual(undefined);
    } finally {
      sub.unsubscribe();
    }
  });

  for (const closeOnSave of [false, true]) {
    it(`blocks another mutation after a transition while ${closeOnSave ? 'redirecting' : 'reloading'}`, async () => {
      const { formComponent } = await createConcurrencyTestForm();
      const reload = spyOn<any>(formComponent, 'reloadWindow');
      const redirect = spyOn(formComponent, 'doRedirect');
      const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
        persistedSaveResponse({
          oid: 'oid-123',
          concurrency: { revision: 5, formFingerprint: 'sha256:destination_form' },
        })
      );
      const remove = spyOn(formComponent.recordService, 'delete');

      await formComponent.saveForm({ force: true, targetStep: 'active', closeOnSave });
      await formComponent.saveForm({ force: true });
      await formComponent.deleteRecord();

      expect(update).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      expect(formComponent.recordBaseline()?.formFingerprint).toBe('sha256:form_1');
      expect(formComponent.saveNavigationPending()).toBeTrue();
      expect(reload).toHaveBeenCalledTimes(closeOnSave ? 0 : 1);
      expect(redirect).toHaveBeenCalledTimes(closeOnSave ? 1 : 0);
    });
  }

  for (const closeOnSave of [false, true]) {
    it(`keeps edits made during a transition available for export with closeOnSave=${closeOnSave}`, async () => {
      const { fixture, formComponent } = await createConcurrencyTestForm(true);
      const reload = spyOn<any>(formComponent, 'reloadWindow');
      const redirect = spyOn(formComponent, 'doRedirect');
      const remove = spyOn(formComponent.recordService, 'delete');
      const title = formComponent.form!.get('title')!;
      const update = spyOn(formComponent.recordService, 'update').and.callFake(async () => {
        title.setValue('Added during save');
        title.markAsDirty();
        return persistedSaveResponse({
          oid: 'oid-123',
          concurrency: { revision: 5, formFingerprint: 'sha256:destination_form' },
        });
      });

      await formComponent.saveForm({ force: true, targetStep: 'active', closeOnSave });
      await formComponent.saveForm({ force: true });

      const conflict = formComponent.conflictState();
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('redbox-form-delete-button button') as HTMLButtonElement;
      expect(button.disabled).toBeTrue();
      button.click();
      TestBed.inject(FormComponentEventBus).publish(createFormDeleteRequestedEvent({}));
      expect(remove).not.toHaveBeenCalled();
      expect(formComponent.conflictState()).toBe(conflict);
      expect(update).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(redirect).not.toHaveBeenCalled();
      expect(conflict).toEqual(
        jasmine.objectContaining({
          status: 'form-changed',
          local: { title: 'Added during save', notes: 'Loaded notes' },
        })
      );
      spyOn(HTMLAnchorElement.prototype, 'click');
      const exported = JSON.parse(formComponent.exportConflictLocalValues()!);
      expect(exported.unsavedValues.title).toBe('Added during save');
      formComponent.reloadCurrentFormAfterConflict();
      expect(reload).toHaveBeenCalledTimes(1);
    });
  }

  it('cancels a delayed transition close when an input changes after the save response', fakeAsync(async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm();
    const navigate = spyOn<any>(formComponent, 'changeLocationHref');
    spyOn(formComponent.recordService, 'update').and.resolveTo(
      persistedSaveResponse({
        oid: 'oid-123',
        concurrency: { revision: 5, formFingerprint: 'sha256:destination_form' },
      })
    );

    await formComponent.saveForm({
      force: true,
      targetStep: 'active',
      closeOnSave: true,
      redirectLocation: '/next',
      redirectDelaySeconds: 2,
    });
    expect(formComponent.saveNavigationPending()).toBeTrue();
    tick(1000);
    const input = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = 'Added after save';
    input.dispatchEvent(new Event('input'));
    tick(1000);

    expect(navigate).not.toHaveBeenCalled();
    expect(formComponent.saveNavigationPending()).toBeFalse();
    expect(formComponent.formReloadRequired()).toBeTrue();
    spyOn(HTMLAnchorElement.prototype, 'click');
    expect(JSON.parse(formComponent.exportConflictLocalValues()!).unsavedValues.title).toBe('Added after save');
  }));

  it('closes a transitioned form when a late undefined property leaves the saved JSON unchanged', fakeAsync(async () => {
    const { formComponent } = await createConcurrencyTestForm();
    const locations = new FormControl<{ location: string; isc?: string }[]>([{ location: 'Research share' }]);
    formComponent.form!.addControl('dataLocations', locations);
    const navigate = spyOn<any>(formComponent, 'changeLocationHref');
    spyOn(formComponent.recordService, 'update').and.resolveTo(
      persistedSaveResponse({
        oid: 'oid-123',
        concurrency: { revision: 5, formFingerprint: 'sha256:destination_form' },
      })
    );

    await formComponent.saveForm({
      force: true,
      targetStep: 'archived',
      closeOnSave: true,
      redirectLocation: '/next',
      redirectDelaySeconds: 2,
    });
    tick(1000);
    locations.setValue([{ location: 'Research share', isc: undefined }]);
    tick(1000);

    expect(navigate).toHaveBeenCalledOnceWith('/next');
    expect(formComponent.formReloadRequired()).toBeFalse();
  }));

  for (const closeOnSave of [false, true]) {
    it(`clears the old conflict when a transition retry succeeds with closeOnSave=${closeOnSave}`, fakeAsync(async () => {
      const { formComponent } = await createConcurrencyTestForm();
      const checkUnload = () => {
        const unload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
        expect(formComponent.protectUnresolvedConflictNavigation(unload)).toBeUndefined();
        expect(unload.defaultPrevented).toBeFalse();
      };
      const reload = spyOn<any>(formComponent, 'reloadWindow').and.callFake(checkUnload);
      const navigate = spyOn<any>(formComponent, 'changeLocationHref').and.callFake(checkUnload);
      const update = spyOn(formComponent.recordService, 'update').and.returnValues(
        Promise.resolve(staleSaveResponse({ metadata: { title: 'Loaded title', notes: 'Latest notes' } })),
        Promise.resolve(
          persistedSaveResponse({
            oid: 'oid-123',
            concurrency: { revision: 6, formFingerprint: 'sha256:destination_form' },
          })
        )
      );

      const options = {
        force: true,
        targetStep: 'active',
        closeOnSave,
        redirectLocation: '/next',
        redirectDelaySeconds: 1,
      };
      await formComponent.saveForm(options);
      expect(formComponent.conflictState()?.status).toBe('stale');
      await formComponent.saveForm(options);
      tick(1000);

      expect(update).toHaveBeenCalledTimes(2);
      expect(update.calls.argsFor(1)[4]?.revision).toBe(5);
      expect(formComponent.conflictState()).toBeNull();
      expect(reload).toHaveBeenCalledTimes(closeOnSave ? 0 : 1);
      expect(navigate).toHaveBeenCalledTimes(closeOnSave ? 1 : 0);
    }));
  }

  for (const transition of [false, true]) {
    it(`closes to the record view when this is the first history entry with transition=${transition}`, fakeAsync(async () => {
      const { fixture, formComponent } = await createConcurrencyTestForm();
      (formComponent.recordService as any).brandingAndPortalUrl = 'http://localhost/default/rdmp';
      spyOnProperty(window.history, 'length', 'get').and.returnValue(1);
      const back = spyOn(fixture.debugElement.injector.get(Location), 'historyGo');
      const navigate = spyOn<any>(formComponent, 'changeLocationHref');
      spyOn(formComponent.recordService, 'update').and.resolveTo(
        persistedSaveResponse({
          oid: 'oid-123',
          concurrency: { revision: 5, formFingerprint: transition ? 'sha256:destination_form' : 'sha256:form_1' },
        })
      );

      await formComponent.saveForm({
        force: true,
        targetStep: transition ? 'active' : '',
        closeOnSave: true,
        redirectDelaySeconds: 0,
      });
      tick(0);

      expect(back).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledOnceWith('/default/rdmp/record/view/oid-123');
    }));
  }

  for (const testCase of [
    {
      reason: 'a different stage with the same form and no fingerprint',
      data: { metaMetadata: { form: 'rdmp-draft' }, workflow: { stage: 'active' } },
      concurrency: { revision: 5 },
    },
    {
      reason: 'a different form with no fingerprint',
      data: { metaMetadata: { form: 'rdmp-active' }, workflow: { stage: 'draft' } },
      concurrency: { revision: 5 },
    },
    {
      reason: 'a different stage with a repeated source fingerprint',
      data: { metaMetadata: { form: 'rdmp-draft' }, workflow: { stage: 'active' } },
      concurrency: { revision: 5, formFingerprint: 'sha256:form_1' },
    },
    {
      reason: 'an explicit reload flag without a committed representation',
      data: null,
      concurrency: { revision: 5, formReloadRequired: true },
    },
  ]) {
    it(`locks the old form on ${testCase.reason}`, async () => {
      const { formComponent } = await createConcurrencyTestForm();
      formComponent.formDefMap!.formConfigMeta = {
        formName: 'rdmp-draft',
        workflow: { stage: 'draft' },
      };
      const reload = spyOn<any>(formComponent, 'reloadWindow');
      const response = RecordActionResult.fromResponse({
        data: testCase.data,
        meta: { oid: 'oid-123', outcome: 'saved', concurrency: testCase.concurrency },
      });
      const update = spyOn(formComponent.recordService, 'update').and.resolveTo(response);
      const remove = spyOn(formComponent.recordService, 'delete');

      await formComponent.saveForm({ force: true });
      await formComponent.saveForm({ force: true });
      await formComponent.deleteRecord();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(formComponent.saveNavigationPending()).toBeTrue();
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({
          revision: 4,
          formFingerprint: 'sha256:form_1',
        })
      );
      expect(update).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
    });
  }

  for (const editDuringSave of [false, true]) {
    it(`keeps a route-authorised form open after a same-stage save with editDuringSave=${editDuringSave}`, async () => {
      const { formComponent } = await createConcurrencyTestForm();
      formComponent.formDefMap!.formConfigMeta = {
        formName: 'rdmp-finalise',
        workflow: { stage: 'draft' },
      };
      const reload = spyOn<any>(formComponent, 'reloadWindow');
      const title = formComponent.form!.get('title')!;
      const response = RecordActionResult.fromResponse({
        data: { metaMetadata: { form: 'rdmp-draft' }, workflow: { stage: 'draft' } },
        meta: { oid: 'oid-123', outcome: 'saved', concurrency: { revision: 5, formFingerprint: 'sha256:form_1' } },
      });
      const update = spyOn(formComponent.recordService, 'update').and.callFake(async () => {
        if (editDuringSave && update.calls.count() === 1) {
          title.setValue('Added during save');
          title.markAsDirty();
        }
        return response;
      });

      await formComponent.saveForm({ force: true });

      expect(reload).not.toHaveBeenCalled();
      expect(formComponent.saveNavigationPending()).toBeFalse();
      expect(formComponent.formReloadRequired()).toBeFalse();
      expect(formComponent.conflictState()).toBeNull();
      expect(formComponent.recordBaseline()).toEqual(
        jasmine.objectContaining({
          revision: 5,
          formFingerprint: 'sha256:form_1',
        })
      );

      await formComponent.saveForm({ force: true });
      expect(update).toHaveBeenCalledTimes(2);
    });
  }

  it('reloads a route-authorised form after its save changes stage', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    formComponent.formDefMap!.formConfigMeta = {
      formName: 'rdmp-finalise',
      workflow: { stage: 'draft' },
    };
    const reload = spyOn<any>(formComponent, 'reloadWindow');
    const response = RecordActionResult.fromResponse({
      data: { metaMetadata: { form: 'rdmp-finalise' }, workflow: { stage: 'finalised' } },
      meta: {
        oid: 'oid-123',
        outcome: 'saved',
        concurrency: { revision: 5, formFingerprint: 'sha256:finalised_form' },
      },
    });
    spyOn(formComponent.recordService, 'update').and.resolveTo(response);

    await formComponent.saveForm({ force: true, targetStep: 'finalised' });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(formComponent.saveNavigationPending()).toBeTrue();
  });

  it('leaves an incomplete transition warning visible and blocks mutations on the old form', async () => {
    const { fixture, formComponent } = await createConcurrencyTestForm(true);
    const reload = spyOn<any>(formComponent, 'reloadWindow');
    const warning = persistedSaveResponse({
      oid: 'oid-123',
      outcome: 'saved-with-warnings',
      isComplete: () => false,
      concurrency: { revision: 5, formFingerprint: 'sha256:destination_form' },
    });
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(warning);
    const remove = spyOn(formComponent.recordService, 'delete');
    const bus = TestBed.inject(FormComponentEventBus);
    const failureEvents: FormSaveFailureEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_FAILURE).subscribe(event => failureEvents.push(event));

    try {
      await formComponent.saveForm({ force: true, targetStep: 'active' });
      const conflict = formComponent.conflictState();
      await formComponent.saveForm({ force: true });
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('redbox-form-delete-button button') as HTMLButtonElement;
      expect(button.disabled).toBeTrue();
      button.click();
      bus.publish(createFormDeleteRequestedEvent({}));

      expect(update).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(formComponent.saveResponse()).toBe(warning);
      expect(conflict?.status).toBe('form-changed');
      expect(formComponent.conflictState()).toBe(conflict);
      expect(failureEvents.map(event => event.error)).toEqual(['@record-form-reload-required']);
      const store = TestBed.inject(Store);
      expect(store.selectSignal(selectStatus)()).toBe(FormStatus.READY);
      expect(store.selectSignal(selectPending)()).not.toContain('deleteRecord');

      const staleDelete = staleSaveResponse({ concurrency: { revision: 5 } });
      (formComponent as any).captureConflictResponse(staleDelete);
      expect(formComponent.conflictState()).toBe(conflict);
      spyOn(HTMLAnchorElement.prototype, 'click');
      expect(formComponent.exportConflictLocalValues()).toContain('Loaded title');
      formComponent.reloadCurrentFormAfterConflict();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      sub.unsubscribe();
    }
  });

  it('keeps confirmed non-save wording for a genuine form-definition 409', async () => {
    const { formComponent } = await createConcurrencyTestForm();
    const response = RecordActionResult.fromResponse(
      {
        meta: {
          oid: 'oid-123',
          outcome: 'not-saved',
          problems: conflictSaveResponse('form-changed').problems,
        },
      },
      409
    );
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(response);
    const bus = TestBed.inject(FormComponentEventBus);
    const failureEvents: FormSaveFailureEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_FAILURE).subscribe(event => failureEvents.push(event));

    try {
      await formComponent.saveForm({ force: true });
      await formComponent.saveForm({ force: true });

      expect(update).toHaveBeenCalledTimes(1);
      expect(formComponent.formReloadRequired()).toBeFalse();
      expect(formComponent.conflictState()?.status).toBe('form-changed');
      expect(failureEvents.map(event => event.error)).toEqual([
        '@record-save-form-definition-changed',
        '@record-save-form-definition-changed',
      ]);
    } finally {
      sub.unsubscribe();
    }
  });

  it('includes an answer made read-only by an opening behaviour in the save payload', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady({
      name: 'funding-checks',
      componentDefinitions: [
        {
          name: 'scheme',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: { value: 'Stored scheme' } },
        },
        { name: 'unrelated', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } },
      ],
      behaviours: [
        {
          name: 'Prepare funding checks',
          condition: '::form.definition.ready',
          conditionKind: 'jsonpointer',
          runOnFormReady: true,
          actions: [{ type: 'setUIProperty', config: { target: 'field.readonly', fieldPath: '/scheme', value: true } }],
        },
      ],
    });
    await fixture.whenStable();
    const scheme = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-form-field="scheme"] input'
    )!;
    expect(scheme.readOnly).toBeTrue();
    expect(formComponent.form!.get('scheme')!.enabled).toBeTrue();
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(persistedSaveResponse());
    formComponent.form!.get('unrelated')!.setValue('Edited after opening');
    formComponent.form!.markAsDirty();
    await formComponent.saveForm();

    expect(update).toHaveBeenCalledTimes(1);
    expect(update.calls.mostRecent().args[1]).toEqual({ scheme: 'Stored scheme', unrelated: 'Edited after opening' });
  });

  for (const { editMode, previewMode } of [
    { editMode: false, previewMode: false },
    { editMode: false, previewMode: true },
    { editMode: true, previewMode: false },
  ]) {
    it(`runs opening settings and ${editMode ? 'fills answers in Edit' : 'preserves the answer payload in ' + (previewMode ? 'Preview View' : 'ordinary View')}`, async () => {
      const stored = {
        single: 'Stored single',
        plural: 'Stored plural',
        formula: 'Stored formula',
        property: 'Stored property',
        fallback: 'Stored fallback',
      };
      const opening = {
        condition: '::form.definition.ready',
        conditionKind: 'jsonpointer',
        runOnFormReady: true,
      } as const;
      const answer = (name: string, value: string, visible = true) => ({
        name,
        component: { class: 'SimpleInputComponent' as const, config: { visible } },
        model: { class: 'SimpleInputModel' as const, config: { value } },
        layout: { class: 'DefaultLayout' as const, config: { label: name } },
      });
      const config: FormConfigFrame = {
        name: 'opening-view',
        type: 'rdmp',
        componentDefinitions: [
          ...Object.entries(stored).map(([name, value]) => answer(name, value)),
          answer('revealed', editMode ? 'Edit version' : 'View version', false),
        ],
        behaviours: [
          {
            ...opening,
            name: 'Opening writers',
            actions: [
              { type: 'setValue', config: { fieldPath: '/single', hasValueTemplate: true } },
              { type: 'setValues', config: { values: [{ fieldPath: '/plural', hasValueTemplate: true }] } },
              {
                type: 'setUIProperty',
                config: { fieldPath: '/property', target: 'model.value', value: 'New property' },
              },
              { type: 'runTemplate', config: { hasTemplate: true, applyResults: true } },
            ],
          },
          {
            ...opening,
            name: 'Opening fallback',
            actions: [{ type: 'runTemplate', config: { hasTemplate: true } }],
            onError: [
              {
                type: 'setUIProperties',
                config: {
                  properties: [
                    { fieldPath: '/fallback', target: 'model.value', value: 'New fallback' },
                    { fieldPath: '/revealed', target: 'field.readonly', value: true },
                  ],
                },
              },
            ],
          },
        ],
      };
      const evaluate = jasmine.createSpy('evaluate').and.callFake((key: string) => {
        if (key.startsWith('behaviours__1__')) throw new Error('Opening fallback fixture');
        if (key.endsWith('__template'))
          return [
            { fieldPath: '/formula', value: 'New formula' },
            { fieldPath: '/revealed', target: 'field.visible', value: true },
          ];
        return key.includes('__values__') ? 'New plural' : 'New single';
      });
      const fixture = TestBed.createComponent(FormComponent);
      const form = fixture.componentInstance;
      ensureApplicationRefFormComponent(fixture.componentRef);
      form.oid.set('stored-opening-record');
      form.recordType.set('rdmp');
      form.editMode.set(editMode);
      Object.assign(form, { previewMode, previewToken: 'a7507fff-0c40-465a-b06c-b1cf2c422506' });
      const formService = TestBed.inject(FormService);
      spyOn<any>(formService, 'getFormConfig').and.resolveTo({ data: config, meta: {} });
      const sample = spyOn(formService, 'getModelData').and.resolveTo({ ...stored, revealed: 'View version' });
      const postPreview = spyOn<any>(form, 'postPreviewMessage');
      const update = spyOn(form.recordService, 'update').and.resolveTo(persistedSaveResponse());
      setUpDynamicAssets({
        entries: [
          { urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/', callable: evaluate },
          { urlKeyStart: 'http://localhost/default/rdmp/admin/form-config/draft-preview/', callable: evaluate },
        ],
      });
      fixture.autoDetectChanges();
      await fixture.whenStable();

      const payload = editMode
        ? {
            single: 'New single',
            plural: 'New plural',
            formula: 'New formula',
            property: 'New property',
            fallback: 'New fallback',
            revealed: 'Edit version',
          }
        : { ...stored, revealed: 'View version' };
      const root: HTMLElement = fixture.nativeElement;
      for (const [name, value] of Object.entries(payload)) {
        const input = root.querySelector<HTMLInputElement>(`[data-form-field="${name}"] input`)!;
        expect(input.value).withContext(name).toBe(value);
        expect(input.readOnly)
          .withContext(name)
          .toBe(!editMode || name === 'revealed');
        expect(input.getClientRects().length).withContext(name).toBeGreaterThan(0);
      }
      expect(form.getDebugFormValue()).toEqual(payload);
      expect(evaluate).toHaveBeenCalled();
      if (previewMode) {
        expect(sample).toHaveBeenCalledTimes(1);
        expect(form['readPreviewSample']()).toEqual(payload);
        expect(postPreview).not.toHaveBeenCalledWith('sampleChanged', jasmine.anything());
      }
      if (editMode) {
        await form.saveForm({ force: true });
        expect(update.calls.mostRecent().args[1]).toEqual(payload);
      } else {
        expect(form.form?.pristine).toBeTrue();
        expect(update).not.toHaveBeenCalled();
      }
    });
  }

  it('uses the debounced lookup result and fallback in a downstream rule on the record form', async () => {
    const calc = jasmine.createSpy('evaluate').and.callFake((key: string, _parts: unknown[], context: any) => {
      switch (key) {
        case 'behaviours__0__processors__0__config__template':
          return context.value.trim().replace(/\s+/g, ' ');
        case 'behaviours__0__actions__0__config__template':
          return context.value.title;
        case 'behaviours__0__actions__1__config__valueTemplate':
        case 'behaviours__0__actions__2__config__valueTemplate':
          return context.recordTitle;
        case 'behaviours__0__onError__0__config__valueTemplate':
        case 'behaviours__0__onError__1__config__valueTemplate':
          return 'Lookup failed';
        case 'componentDefinitions__2__expressions__0__config__template':
          return 'Reviewed: ' + context.formData.title;
        default:
          throw new Error('Unexpected compiled key: ' + key);
      }
    });
    const { formComponent } = await createFormAndWaitForReady(
      {
        name: 'linked-funding-details',
        componentDefinitions: [
          { name: 'lookup', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } },
          { name: 'title', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } },
          {
            name: 'review',
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel' },
            expressions: [
              {
                name: 'Summarise title',
                config: {
                  condition: '/title::field.value.changed',
                  conditionKind: 'jsonpointer',
                  target: 'model.value',
                  template: '"Reviewed: " & formData.title',
                  hasTemplate: true,
                },
              },
            ],
          },
        ],
        behaviours: [
          {
            name: 'Read linked title',
            condition: '/lookup::field.value.changed',
            conditionKind: 'jsonpointer',
            runOnFormReady: false,
            debounceMs: 500,
            processors: [{ type: 'jsonataTransform', config: { hasTemplate: true } }, { type: 'fetchMetadata' }],
            actions: [
              { type: 'runTemplate', config: { hasTemplate: true, resultKey: 'recordTitle' } },
              { type: 'setValue', config: { fieldPath: '/title', hasValueTemplate: true } },
              {
                type: 'emitEvent',
                config: { fieldId: '/title', eventType: 'field.value.changed', sourceId: '*', hasValueTemplate: true },
              },
            ],
            onError: [
              { type: 'setValue', config: { fieldPath: '/title', hasValueTemplate: true } },
              {
                type: 'emitEvent',
                config: { fieldId: '/title', eventType: 'field.value.changed', sourceId: '*', hasValueTemplate: true },
              },
            ],
          },
        ],
      },
      undefined,
      undefined,
      {
        entries: [
          {
            urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp',
            callable: calc,
          },
        ],
      }
    );
    const lookup = spyOn(formComponent.recordService, 'getRecordMeta').and.resolveTo({ title: 'Linked title' });
    const bus = TestBed.inject(FormComponentEventBus);
    const changeLookup = (value: string) =>
      bus.publish(createFieldValueChangedEvent({ fieldId: '/lookup', sourceId: '*', value }));

    const settle = () => new Promise<void>(resolve => setTimeout(resolve, 550));
    await settle(); // Let the form's initial answer events drain before changing the lookup.
    lookup.calls.reset();
    changeLookup('old');
    changeLookup('  record-7  ');
    await settle();
    expect(lookup).toHaveBeenCalledOnceWith('record-7');
    expect(formComponent.form!.value).toEqual(
      jasmine.objectContaining({ title: 'Linked title', review: 'Reviewed: Linked title' })
    );
    await settle();
    expect(lookup).toHaveBeenCalledTimes(1);

    lookup.and.rejectWith(new Error('Lookup rejected'));
    changeLookup('missing');
    await settle();
    expect(formComponent.form!.value).toEqual(
      jasmine.objectContaining({ title: 'Lookup failed', review: 'Reviewed: Lookup failed' })
    );
    await settle();
    expect(lookup.calls.allArgs()).toEqual([['record-7'], ['missing']]);
  });

  it('preserves edits made during a never-sync save and emits the current model snapshot', async () => {
    const formConfig: FormConfigFrame = {
      name: 'save-never-sync',
      debugValue: false,
      serverSyncOnSave: 'never',
      componentDefinitions: [
        {
          name: 'text_never_sync',
          model: {
            class: 'SimpleInputModel',
            config: { value: 'initial value' },
          },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { formComponent } = await createFormAndWaitForReady(formConfig, {
      oid: 'oid-123',
      recordType: 'rdmp',
      editMode: true,
      formName: 'save-never-sync',
      downloadAndCreateOnInit: false,
    });
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormSaveSuccessEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(event => events.push(event));
    let resolveUpdate!: (response: any) => void;
    const updatePromise = new Promise<any>(resolve => {
      resolveUpdate = resolve;
    });
    const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValue(updatePromise);

    try {
      const control = formComponent.form!.get('text_never_sync')!;
      control.setValue('sent value');
      control.markAsDirty();
      formComponent.form!.markAsDirty();
      const savePromise = formComponent.saveForm();

      expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { text_never_sync: 'sent value' }, '', undefined, {});
      control.setValue('edited during save');
      control.markAsDirty();
      resolveUpdate(
        persistedSaveResponse({
          oid: 'oid-123',
          metadata: { text_never_sync: 'server value' },
        })
      );
      await savePromise;

      expect(control.value).toBe('edited during save');
      expectNavigationWarning(formComponent, true);
      expect(control.dirty).toBeTrue();
      expect(events.length).toBe(1);
      expect(events[0].modelSnapshot).toEqual({ text_never_sync: 'edited during save' });
    } finally {
      sub.unsubscribe();
    }
  });

  for (const mode of [undefined, 'preserveLocalEdits', 'always', 'never'] as const) {
    it(`applies the ${mode ?? 'default'} save-response policy to an intercepted save`, async () => {
      const formConfig: FormConfigFrame = {
        name: 'save-never-sync',
        debugValue: false,
        ...(mode && { serverSyncOnSave: mode }),
        componentDefinitions: [
          {
            name: 'text_never_sync',
            model: {
              class: 'SimpleInputModel',
              config: { value: 'initial value' },
            },
            component: { class: 'SimpleInputComponent' },
          },
        ],
      };
      const { formComponent } = await createFormAndWaitForReady(formConfig, {
        oid: 'oid-123',
        recordType: 'rdmp',
        editMode: true,
        formName: 'save-never-sync',
        downloadAndCreateOnInit: false,
      });
      const bus = TestBed.inject(FormComponentEventBus);
      const events: FormSaveSuccessEvent[] = [];
      const sub = bus.select$(FormComponentEventType.FORM_SAVE_SUCCESS).subscribe(event => events.push(event));
      let resolveUpdate!: (response: any) => void;
      const updatePromise = new Promise<any>(resolve => {
        resolveUpdate = resolve;
      });
      const updateSpy = spyOn(formComponent.recordService, 'update').and.returnValue(updatePromise);

      try {
        const control = formComponent.form!.get('text_never_sync')!;
        control.setValue('sent value');
        control.markAsDirty();
        formComponent.form!.markAsDirty();
        const savePromise = formComponent.saveForm();

        expect(updateSpy).toHaveBeenCalledOnceWith('oid-123', { text_never_sync: 'sent value' }, '', undefined, {});
        control.setValue('edited during save');
        control.markAsDirty();
        resolveUpdate(
          persistedSaveResponse({
            oid: 'oid-123',
            metadata: { text_never_sync: 'server value' },
          })
        );
        await savePromise;

        const expected = mode === 'always' ? 'server value' : 'edited during save';
        expect(control.value).toBe(expected);
        expect(control.dirty).toBe(mode !== 'always');
        expect(events.length).toBe(1);
        expect(events[0].modelSnapshot).toEqual({ text_never_sync: expected });
      } finally {
        sub.unsubscribe();
      }
    });
  }

  it('renders the debug panel component when URL debug mode is enabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'debug-layout',
      debugValue: true,
      componentDefinitions: [
        {
          name: 'text_debug_layout',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, undefined, { formDebugParam: true });
    const debugPanels = fixture.nativeElement.querySelectorAll('redbox-form-debug-panel');
    expect(debugPanels.length).toBe(1);
  });

  it('renders translated config debug section when debug mode is enabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'translated-config-debug',
      debugValue: true,
      componentDefinitions: [
        {
          name: 'text_translated_config',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, undefined, { formDebugParam: true });
    await ensureDebugPanelOpen(fixture);
    const configTabButton = Array.from(
      fixture.nativeElement.querySelectorAll('.rb-form-debug-tabs button') as NodeListOf<HTMLButtonElement>
    ).find(button => button.textContent?.trim() === 'Config');
    configTabButton?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const headings = Array.from(fixture.nativeElement.querySelectorAll('h4') as NodeListOf<HTMLHeadingElement>).map(
      item => item.textContent?.trim() ?? ''
    );
    expect(headings).toContain('Form Debug');
    const subheadings = Array.from(fixture.nativeElement.querySelectorAll('h5') as NodeListOf<HTMLHeadingElement>).map(
      item => item.textContent?.trim() ?? ''
    );
    expect(subheadings).toContain('Translated Form Config Debug');
  });

  it('hides all debug sections when debug mode is disabled', async () => {
    setFormDebugUrl();
    const formConfig: FormConfigFrame = {
      name: 'debug-hidden',
      debugValue: false,
      componentDefinitions: [
        {
          name: 'text_hidden',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    expect(fixture.nativeElement.querySelectorAll('redbox-form-debug-panel').length).toBe(0);
    expect(fixture.nativeElement.querySelectorAll('.rb-form-debug-expand').length).toBe(0);
  });

  it('enables debug UI when formDebug query param is true-like', async () => {
    const formConfig: FormConfigFrame = {
      name: 'debug-query-enabled',
      componentDefinitions: [
        {
          name: 'text_query_enabled',
          model: {
            class: 'SimpleInputModel',
            config: { value: 'value' },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, undefined, { formDebugParam: 'YES' });
    expect(fixture.nativeElement.querySelectorAll('redbox-form-debug-panel').length).toBe(1);
  });

  it('does not enable debug UI for invalid formDebug query param values', async () => {
    const formConfig: FormConfigFrame = {
      name: 'debug-query-disabled',
      componentDefinitions: [
        {
          name: 'text_query_disabled',
          model: {
            class: 'SimpleInputModel',
            config: { value: 'value' },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, undefined, {
      formDebugParam: 'off',
    });
    formComponent.debugState.isDebugEnabled.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('redbox-form-debug-panel').length).toBe(0);
  });

  it('shows loading indicator before components are loaded', async () => {
    const fixture = TestBed.createComponent(FormComponent);
    const formComponent = fixture.componentInstance;
    formComponent.downloadAndCreateOnInit.set(false);
    fixture.autoDetectChanges();
    await fixture.whenStable();

    const loadingElement = fixture.nativeElement.querySelector('.rb-form-loading');
    expect(loadingElement).toBeTruthy();
    const spinner: HTMLImageElement = loadingElement.querySelector('img.rb-form-loading__spinner');
    expect(spinner.getAttribute('src')).toBe('/images/loading.svg');
    await spinner.decode();
    expect(spinner.naturalWidth).toBeGreaterThan(0);
  });

  it('loads the spinner under the /redbox context before components are loaded', async () => {
    const configService = TestBed.inject(ConfigService);
    const previousContext = configService.rootContext;
    configService.rootContext = '/redbox';
    try {
      const fixture = TestBed.createComponent(FormComponent);
      fixture.componentInstance.downloadAndCreateOnInit.set(false);
      fixture.autoDetectChanges();
      await fixture.whenStable();

      const spinner: HTMLImageElement = fixture.nativeElement.querySelector('img.rb-form-loading__spinner');
      expect(spinner.getAttribute('src')).toBe('/redbox/images/loading.svg');
      await spinner.decode();
      expect(spinner.naturalWidth).toBeGreaterThan(0);
    } finally {
      configService.rootContext = previousContext;
    }
  });

  it('hides loading indicator after components are loaded', async () => {
    const formConfig: FormConfigFrame = {
      name: 'loading-indicator-hidden',
      componentDefinitions: [
        {
          name: 'text_loading_hidden',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'value',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const fixture = TestBed.createComponent(FormComponent);

    ensureApplicationRefFormComponent(fixture.componentRef);

    const formComponent = fixture.componentInstance;
    formComponent.downloadAndCreateOnInit.set(false);
    fixture.autoDetectChanges();
    await fixture.whenStable();

    setUpDynamicAssets();
    await formComponent.downloadAndCreateFormComponents(formConfig);
    fixture.detectChanges();
    await fixture.whenStable();

    const loadingElement = fixture.nativeElement.querySelector('.rb-form-loading');
    expect(loadingElement).toBeNull();
  });

  it('marks the form dirty when a FORM_STATUS_DIRTY_REQUEST event is published', async () => {
    const formConfig: FormConfigFrame = {
      name: 'dirty-request-event',
      componentDefinitions: [
        {
          name: 'text_dirty_request',
          model: {
            class: 'SimpleInputModel',
            config: { value: 'value' },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);

    expect(formComponent.form?.dirty).toBeFalse();
    bus.publish(
      createFormStatusDirtyRequestEvent({ fieldId: 'text_dirty_request', sourceId: 'test-spec', reason: 'user-delete' })
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.form?.get('text_dirty_request')?.dirty).toBeTrue();
    expect(formComponent.subMaps['formStatusDirtyRequestSub']).toBeTruthy();
  });

  it('changes enabledValidationGroups when requested', async () => {
    const formConfig: FormConfigFrame = {
      name: 'validation-groups-change-request-form',
      debugValue: true,
      validationGroups: {
        none: { description: '', initialMembership: 'none' },
        tester: { description: '' },
      },
      enabledValidationGroups: ['none'],
      componentDefinitions: [
        {
          name: 'text_1',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'value',
              validators: [{ class: 'minLength', config: { minLength: 3 }, groups: { include: ['tester'] } }],
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
          expressions: [
            {
              name: 'text_1_set_validation_groups',
              config: {
                template: '{"initial": "current", "groups": {"include":["tester"]}}',
                condition: '/text_1::field.value.changed',
                conditionKind: 'jsonpointer',
                target: 'form.enabledValidationGroups',
                hasTemplate: true,
              },
            },
          ],
        },
      ],
    };
    const dynamicAssetOptions: DynamicAssetOptions = {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp',
          callable: function (keyStr: string, key: (string | number)[], context: any, extra?: any) {
            switch (keyStr) {
              case 'componentDefinitions__0__expressions__0__config__template':
                return { initial: 'current', groups: { include: ['tester'] } };
              default:
                throw new Error(`Unknown key: ${keyStr}`);
            }
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(
      formConfig,
      undefined,
      undefined,
      dynamicAssetOptions
    );
    const compiled = fixture.nativeElement as HTMLElement;

    const events: any[] = [];
    const eventBus = TestBed.inject(FormComponentEventBus);
    const sub = eventBus.selectAll$().subscribe(e => events.push(e));

    try {
      const inputEl = compiled.querySelector<HTMLInputElement>('input');
      if (!inputEl) {
        throw new Error('could not find inputEl');
      }

      expect(inputEl.value).toEqual('value');

      inputEl.value = 'new-value';
      inputEl.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await fixture.whenStable();

      fixture.detectChanges();
      await fixture.whenStable();

      expect(events.length).withContext(JSON.stringify(events)).toBeGreaterThanOrEqual(5);

      const validationChangeEvents = events.filter(
        event => event.type === FormComponentEventType.FORM_VALIDATION_CHANGE_REQUEST
      );
      expect(validationChangeEvents.length).withContext(JSON.stringify(events)).toBeGreaterThanOrEqual(1);

      const event = validationChangeEvents[validationChangeEvents.length - 1];
      expect(event.type).toEqual(FormComponentEventType.FORM_VALIDATION_CHANGE_REQUEST);
      expect(event.initial).toEqual('current');
      expect(event.groups).toEqual({ include: ['tester'] });

      expect(formComponent.enabledValidationGroups).toEqual(['none', 'tester']);
    } finally {
      sub?.unsubscribe();
    }
  });

  it('should publish a redirect requested event and redirect on save success and closeOnSave is truthy', async () => {
    const formConfig: FormConfigFrame = {
      name: 'save-exec-test',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_exec',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'trigger save exec',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormRedirectRequestedEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_REDIRECT_REQUESTED).subscribe(event => events.push(event));

    try {
      const location = fixture.debugElement.injector.get(Location);
      const changeLocationHrefSpy = spyOn<any>(formComponent, 'changeLocationHref');
      const redirected = new Promise<void>(resolve => changeLocationHrefSpy.and.callFake(() => resolve()));
      const locationHistoryGoSpy = spyOn(location, 'historyGo').and.stub();
      bus.publish(
        createFormSaveSuccessEvent({
          closeOnSave: true,
          redirectLocation: 'redirect-location/one',
          redirectDelaySeconds: 2,
        })
      );

      await redirected;

      expect(changeLocationHrefSpy).toHaveBeenCalledWith('redirect-location/one');
      expect(locationHistoryGoSpy).not.toHaveBeenCalled();
      expect(events.length).toEqual(1);
      expect(events[0].historyDelta).toEqual(undefined);
      expect(events[0].redirectLocation).toEqual('redirect-location/one');
      expect(events[0].redirectDelaySeconds).toEqual(2);
    } finally {
      sub?.unsubscribe();
    }
  });
  it('allows a delayed history traversal after a successful delete starts navigating', fakeAsync(async () => {
    const formConfig: FormConfigFrame = {
      name: 'save-exec-test',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_exec',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'trigger save exec',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    spyOnProperty(window.history, 'length', 'get').and.returnValue(2);
    const currentEntry = { index: 1 };
    spyOnProperty(window as { navigation?: unknown }, 'navigation', 'get').and.returnValue({
      canGoBack: true,
      currentEntry,
      entries: () => [{ sameDocument: false }, currentEntry],
    });
    formComponent.form!.get('text_exec')!.markAsDirty();
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormRedirectRequestedEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_REDIRECT_REQUESTED).subscribe(event => events.push(event));

    try {
      const location = fixture.debugElement.injector.get(Location);
      const changeLocationHrefSpy = spyOn(
        formComponent as unknown as { changeLocationHref(url: string): void },
        'changeLocationHref'
      );
      const locationHistoryGoSpy = spyOn(location, 'historyGo').and.callFake(() => {
        window.setTimeout(() => expectNavigationWarning(formComponent, false), 2000);
      });
      bus.publish(
        createFormDeleteSuccessEvent({
          closeOnDelete: true,
          redirectDelaySeconds: 2,
        })
      );

      fixture.detectChanges();
      await fixture.whenStable();

      expectNavigationWarning(formComponent, true);
      tick(2000);
      tick(2000);

      fixture.detectChanges();
      await fixture.whenStable();

      expect(changeLocationHrefSpy).not.toHaveBeenCalled();
      expect(locationHistoryGoSpy).toHaveBeenCalledWith(-1);
      expect(events.length).toEqual(1);
      expect(events[0].afterDelete).toBeTrue();
      expect(events[0].redirectLocation).toEqual(undefined);
      expect(events[0].redirectDelaySeconds).toEqual(2);
    } finally {
      sub?.unsubscribe();
    }
  }));
  it('should not publish a redirect requested event on save success and closeOnSave is falsy', async () => {
    const formConfig: FormConfigFrame = {
      name: 'save-exec-test',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_exec',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'trigger save exec',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormRedirectRequestedEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_REDIRECT_REQUESTED).subscribe(event => events.push(event));

    try {
      const location = fixture.debugElement.injector.get(Location);
      const changeLocationHrefSpy = spyOn<any>(formComponent, 'changeLocationHref').and.stub();
      const locationHistoryGoSpy = spyOn(location, 'historyGo').and.stub();
      bus.publish(
        createFormSaveSuccessEvent({
          redirectLocation: 'redirect-location/two',
          redirectDelaySeconds: 10,
        })
      );
      fixture.detectChanges();
      await fixture.whenStable();

      expect(changeLocationHrefSpy).not.toHaveBeenCalled();
      expect(locationHistoryGoSpy).not.toHaveBeenCalled();
      expect(events.length).toEqual(0);
    } finally {
      sub?.unsubscribe();
    }
  });
  it('should not publish a redirect requested event on delete success and closeOnDelete is falsy', async () => {
    const formConfig: FormConfigFrame = {
      name: 'save-exec-test',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_exec',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'trigger save exec',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const bus = TestBed.inject(FormComponentEventBus);
    const events: FormRedirectRequestedEvent[] = [];
    const sub = bus.select$(FormComponentEventType.FORM_REDIRECT_REQUESTED).subscribe(event => events.push(event));

    try {
      const location = fixture.debugElement.injector.get(Location);
      const changeLocationHrefSpy = spyOn<any>(formComponent, 'changeLocationHref').and.stub();
      const locationHistoryGoSpy = spyOn(location, 'historyGo').and.stub();
      bus.publish(
        createFormDeleteSuccessEvent({
          closeOnDelete: false,
          redirectDelaySeconds: 2,
        })
      );

      fixture.detectChanges();
      await fixture.whenStable();

      expect(changeLocationHrefSpy).not.toHaveBeenCalled();
      expect(locationHistoryGoSpy).not.toHaveBeenCalled();
      expect(events.length).toEqual(0);
    } finally {
      sub?.unsubscribe();
    }
  });
});

describe('Raw choice entries in the record form', () => {
  it('renders unlabelled options from legacy strings in all three fixed choice controls', async () => {
    await createTestbedModule({
      declarations: { CheckboxInputComponent, DropdownInputComponent, RadioInputComponent },
    });
    const options = ['Yes', 'No'] as unknown as Array<{ label: string; value: string }>;
    const { fixture } = await createFormAndWaitForReady({
      name: 'unlabelled_choices',
      componentDefinitions: [
        {
          name: 'radio',
          component: { class: 'RadioInputComponent', config: { options } },
          model: { class: 'RadioInputModel' },
        },
        {
          name: 'checkbox',
          component: { class: 'CheckboxInputComponent', config: { options } },
          model: { class: 'CheckboxInputModel' },
        },
        {
          name: 'dropdown',
          component: { class: 'DropdownInputComponent', config: { options } },
          model: { class: 'DropdownInputModel' },
        },
      ],
    });
    const page: HTMLElement = fixture.nativeElement;
    const labels = (selector: string) =>
      [...page.querySelectorAll(selector)].map(element => element.textContent?.trim());
    expect(labels('redbox-radio label.form-check-label')).toEqual(['', '']);
    expect(labels('redbox-checkbox label.form-check-label')).toEqual(['', '']);
    expect(labels('redbox-dropdown option').slice(1)).toEqual(['', '']);
  });
});
