import { SaveButtonComponent } from './save-button.component';
import { SimpleInputComponent } from './simple-input.component';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Store } from '@ngrx/store';
import * as FormActions from '../form-state/state/form.actions';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { createFormStatusDirtyRequestEvent, FormComponentEventBus } from '../form-state/events';
import { RecordActionResult, TranslationService } from '@researchdatabox/portal-ng-common';

let formConfig: FormConfigFrame;

describe('SaveButtonComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: {
        SimpleInputComponent: SimpleInputComponent,
        SaveButtonComponent: SaveButtonComponent,
      },
    });
    formConfig = {
      name: 'testing',
      debugValue: true,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      enabledValidationGroups: ['none'],
      componentDefinitions: [
        {
          name: 'text_1_event',
          model: {
            class: 'SimpleInputModel',
            config: {
              value: 'hello world default!',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
        },
        {
          name: 'save_button',
          component: {
            class: 'SaveButtonComponent',
            config: {
              label: '@save-button-default',
              labelSaving: '@save-button-saving',
              operation: 'submit-for-review',
              targetStep: 'next_step',
              forceSave: true,
            },
          },
        },
      ],
    };
  });

  for (const { value, disableWhenPristine, oid, description } of [
    { value: '', description: 'the default workflow button with an invalid field' },
    { value: 'ready', description: 'the default workflow button with a valid field' },
    { value: 'ready', disableWhenPristine: true, oid: '', description: 'a new record that requires edits' },
    { value: 'ready', disableWhenPristine: true, oid: 'saved-draft', description: 'a saved draft that requires edits' },
  ]) {
    it(`uses the initial validity and dirtiness for ${description}`, async () => {
      const initSave = SaveButtonComponent.prototype.initComponent;
      const initField = SimpleInputComponent.prototype.initComponent;
      let renderedSave!: SaveButtonComponent;
      let saveInitialized!: () => void;
      let releaseField!: () => void;
      const saveReady = new Promise<void>(resolve => {
        saveInitialized = resolve;
      });
      const fieldReady = new Promise<void>(resolve => {
        releaseField = resolve;
      });
      spyOn(SaveButtonComponent.prototype, 'initComponent').and.callFake(async function (
        this: SaveButtonComponent,
        entry
      ) {
        await initSave.call(this, entry);
        renderedSave = this;
        saveInitialized();
      });
      spyOn(SimpleInputComponent.prototype, 'initComponent').and.callFake(async function (
        this: SimpleInputComponent,
        entry
      ) {
        await fieldReady;
        await initField.call(this, entry);
      });
      const creating = createFormAndWaitForReady(
        {
          name: 'save-before-fields',
          enabledValidationGroups: ['all'],
          componentDefinitions: [
            {
              name: 'save',
              component: { class: 'SaveButtonComponent', config: { targetStep: 'next', disableWhenPristine } },
            },
            {
              name: 'answer',
              model: {
                class: 'SimpleInputModel',
                config: {
                  value,
                  validators: [{ class: 'required' }],
                },
              },
              component: { class: 'SimpleInputComponent' },
            },
          ],
        },
        oid === undefined ? { editMode: true } : { editMode: true, oid }
      );
      await saveReady;
      // A workflow button can render before the FormGroup exists.
      expect(renderedSave.disabled()).toBe(disableWhenPristine === true);
      releaseField();
      const { fixture, formComponent } = await creating;
      const valid = value !== '';
      const initiallyDisabled = !valid || disableWhenPristine === true;
      const save = formComponent.componentDefArr[0].component as SaveButtonComponent;
      const saveForm = spyOn(formComponent, 'saveForm').and.resolveTo();
      const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
      const saveRequests = () => publish.calls.allArgs().filter(([event]) => event.type === 'form.save.requested');
      const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
      expect(formComponent.form!.valid).toBe(valid);
      expect(formComponent.form!.pristine).toBeTrue();
      expect(save.disabled()).toBe(initiallyDisabled);
      expect(button.disabled).toBe(initiallyDisabled);
      await save.save();
      await fixture.whenStable();
      expect(saveRequests()).toHaveSize(initiallyDisabled ? 0 : 1);
      if (initiallyDisabled) expect(saveForm).not.toHaveBeenCalled();

      if (disableWhenPristine) {
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        input.value = 'edited';
        input.dispatchEvent(new Event('input'));
        await fixture.whenStable();

        expect(formComponent.form!.dirty).toBeTrue();
        expect(save.disabled()).toBeFalse();
        expect(button.disabled).toBeFalse();
        await save.save();
        await fixture.whenStable();
        expect(saveRequests()).toHaveSize(1);
      }
    });
  }

  for (const missingField of ['title', 'contributor_ci', undefined] as const) {
    const description = missingField
      ? `reveals a missing ${missingField} without creating a pristine draft`
      : 're-saves an existing pristine draft';
    it(description, async () => {
      const oid = missingField ? '' : 'saved-draft';
      const draftFields = {
        title: { value: 'Draft title', message: 'Enter a title' },
        contributor_ci: { value: 'Alice Staffer', message: 'Choose a CI' },
      };
      const config: FormConfigFrame = {
        name: 'forced-pristine-draft',
        enabledValidationGroups: ['all'],
        validationGroups: {
          all: { description: '', initialMembership: 'all' },
          'draft-minimum': { description: '', initialMembership: 'none' },
        },
        componentDefinitions: [
          ...Object.entries(draftFields).map(([name, { value, message }]) => ({
            name,
            component: { class: 'SimpleInputComponent' as const },
            layout: { class: 'DefaultLayout' as const },
            model: {
              class: 'SimpleInputModel' as const,
              config: {
                value: name === missingField ? '' : value,
                validators: [{ class: 'required', message, groups: { include: ['draft-minimum'] } }],
              },
            },
          })),
          {
            name: 'required_later',
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: { value: '', validators: [{ class: 'required' }] } },
          },
          {
            name: 'save_draft',
            component: {
              class: 'SaveButtonComponent',
              config: {
                disableWhenPristine: false,
                forceSave: true,
                enabledValidationGroups: ['draft-minimum'],
              },
            },
          },
        ],
      };

      const { fixture, formComponent } = await createFormAndWaitForReady(config, { editMode: true, oid });
      const root: HTMLElement = fixture.nativeElement;
      const button = root.querySelector<HTMLButtonElement>('.rb-form-save-button button')!;
      const form = formComponent.form!;
      const value = form.getRawValue();
      const create = spyOn(formComponent.recordService, 'create');
      const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
        RecordActionResult.fromResponse({
          success: true,
          outcome: 'saved',
          message: '',
          oid,
        })
      );

      expect(form.pristine).toBeTrue();
      expect(form.invalid).toBeTrue();
      expect(button.disabled).toBeFalse();
      expect(formComponent.getValidationErrors(true)).toEqual([]);
      button.click();
      await fixture.whenStable();

      expect(create).not.toHaveBeenCalled();
      const errors = formComponent.getValidationErrors(true);
      if (missingField) {
        expect(update).not.toHaveBeenCalled();
        expect(formComponent.trimmedParams.oid()).toBe('');
        expect(errors.map(entry => entry.lineagePaths.dataModel)).toEqual([[missingField]]);
        expect(root.querySelector('.rb-form-field-error-summary')?.textContent).toContain(
          draftFields[missingField].message
        );
      } else {
        expect(update).toHaveBeenCalledOnceWith(oid, value, '', undefined, {});
        expect(errors).toEqual([]);
      }
      expect(form.getRawValue()).toEqual(value);
    });
  }

  it('requires a local edit when the form includes related-record display data', async () => {
    const config: FormConfigFrame = {
      ...formConfig,
      relatedRecords: {
        displayTargets: [{ metadataPointer: '/title', relationId: 'activity' }],
        relations: [{ relationId: 'activity', referenceTokens: ['reference'] }],
        sources: [],
      },
      componentDefinitions: [
        formConfig.componentDefinitions[0],
        {
          name: 'reference',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: { value: 'activity-oid' } },
        },
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: { value: 'Related title' } },
        },
        {
          name: 'submit',
          component: {
            class: 'SaveButtonComponent',
            config: {
              disableWhenPristine: true,
              targetStep: 'submitted',
            },
          },
        },
      ],
    };
    const { formComponent } = await createFormAndWaitForReady(config, { editMode: true });
    const form = formComponent.form!;
    const save = formComponent.getComponentDefByName('submit')!.component as SaveButtonComponent;
    form.get('title')!.markAsDirty();

    expect(form.dirty).toBeTrue();
    expect(save.disabled()).toBeTrue();

    TestBed.inject(FormComponentEventBus).publish(createFormStatusDirtyRequestEvent({ fieldId: 'text_1_event' }));
    expect(save.disabled()).toBeFalse();
  });

  it('ignores Save and transition in a draft preview', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    Object.defineProperty(formComponent, 'previewMode', { value: true });
    const notice = spyOn(formComponent, 'showPreviewActionNotice').and.callThrough();
    const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish');
    const button = fixture.nativeElement.querySelector('redbox-form-save-button button') as HTMLButtonElement;
    expect(button).toBeTruthy();
    button.focus();
    button.click();
    await fixture.whenStable();
    expect(publish).not.toHaveBeenCalled();
    expect(formComponent.previewActionNotice()).toBe('form-preview-validation-action-blocked');
    expect(notice).toHaveBeenCalledOnceWith(button, true);
    expect(document.activeElement).toBe(button);
  });

  for (const scenario of ['server action', 'local form', 'server field']) {
    it(`permits a different save after an action rejection, but keeps ${scenario} validation scoped`, async () => {
      const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });
      const form = formComponent.form!;
      form.markAsDirty();
      if (scenario === 'server field') {
        form.get('text_1_event')!.setErrors({ 'server#0': { message: 'Invalid field' } });
      } else {
        form.setErrors(
          scenario === 'server action' ? { 'server#0': { message: 'Only the CI can activate' } } : { required: true }
        );
      }
      formComponent.broadcastFormStatus(false);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('button').disabled).toBe(scenario !== 'server action');
    });
  }

  it('keeps save disabled after an action rejection when a nested control makes its parent group invalid', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const form = formComponent.form!;
    const nestedGroup = new FormGroup({
      requiredField: new FormControl('', Validators.required),
    });
    form.addControl('nested', nestedGroup);
    form.markAsDirty();
    form.setErrors({ 'server#0': { message: 'Only the CI can activate' } });

    formComponent.broadcastFormStatus(false);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(nestedGroup.controls.requiredField.hasError('required')).toBeTrue();
    expect(nestedGroup.errors).toBeNull();
    expect(nestedGroup.valid).toBeFalse();
    expect(formComponent.canRetryFormLevelServerErrors()).toBeFalse();
    expect(fixture.nativeElement.querySelector('button').disabled).toBeTrue();
  });

  it('lets a draft action apply its own validation groups before checking required answers', async () => {
    const draftConfig: FormConfigFrame = {
      name: 'incomplete-draft',
      enabledValidationGroups: ['all'],
      validationGroups: {
        all: { description: '', initialMembership: 'all' },
        none: { description: '', initialMembership: 'none' },
      },
      componentDefinitions: [
        { name: 'title', model: { class: 'SimpleInputModel' }, component: { class: 'SimpleInputComponent' } },
        {
          name: 'requiredLater',
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required', groups: { exclude: ['none'] } }] },
          },
          component: { class: 'SimpleInputComponent' },
        },
        {
          name: 'save',
          component: { class: 'SaveButtonComponent', config: { forceSave: true, enabledValidationGroups: ['none'] } },
        },
        {
          name: 'submit',
          component: {
            class: 'SaveButtonComponent',
            config: { targetStep: 'submitted', enabledValidationGroups: ['all'] },
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(draftConfig, { editMode: true, oid: '' });
    const control = formComponent.form!.get('title')!;
    control.setValue('Draft title');
    control.markAsDirty();
    formComponent.form!.markAsDirty();
    formComponent.broadcastFormStatus();
    fixture.detectChanges();
    const draft = formComponent.componentDefArr[2].component as SaveButtonComponent;
    const submit = formComponent.componentDefArr[3].component as SaveButtonComponent;
    expect(formComponent.form!.valid).toBeFalse();
    expect(draft.disabled()).toBeFalse();
    expect(submit.disabled()).toBeTrue();
    const create = spyOn(formComponent.recordService, 'create').and.resolveTo({
      wasPersisted: () => true,
      isComplete: () => true,
      outcome: 'saved',
      metadata: { title: 'Draft title', requiredLater: null },
    } as any);
    await draft.save();
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(formComponent.form!.valid).toBeFalse();
    expect(submit.disabled()).toBeTrue();
    // The save-event adapter deliberately throttles repeated clicks for 250ms.
    await new Promise<void>(resolve => setTimeout(resolve, 300));
    await submit.save();
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(formComponent.form!.valid).toBeFalse();
    draft.setDisabled(true);
    expect(draft.disabled()).toBeTrue();
    fixture.destroy();
  });

  for (const [reason, block] of [
    ['pending validation', () => TestBed.inject(Store).dispatch(FormActions.formValidationPending())],
    ['a save in progress', () => TestBed.inject(Store).dispatch(FormActions.submitForm({ force: false }))],
  ] as const) {
    it(`allows invalid saves when configured, while respecting pristine state and ${reason}`, async () => {
      const config: FormConfigFrame = {
        name: 'clickable-invalid-actions',
        componentDefinitions: [
          {
            name: 'title',
            component: { class: 'SimpleInputComponent' },
            model: {
              class: 'SimpleInputModel',
              config: { value: '', validators: [{ class: 'required' }] },
            },
          },
          { name: 'save', component: { class: 'SaveButtonComponent', config: { disableWhenInvalid: false } } },
          {
            name: 'transition',
            component: {
              class: 'SaveButtonComponent',
              config: {
                disableWhenInvalid: false,
                targetStep: 'submitted',
              },
            },
          },
        ],
      };
      const { fixture, formComponent } = await createFormAndWaitForReady(config, { editMode: true });
      const save = formComponent.componentDefArr[1].component as SaveButtonComponent;
      const transition = formComponent.componentDefArr[2].component as SaveButtonComponent;
      const form = formComponent.form!;
      expect(form.invalid).toBeTrue();
      expect(save.disabled()).toBeTrue();
      expect(transition.disabled()).toBeFalse();

      form.markAsDirty();
      expect(save.disabled()).toBeFalse();
      expect(transition.disabled()).toBeFalse();

      // Hold the Saving state while testing its effect on an invalid form.
      spyOn(formComponent, 'saveForm').and.resolveTo();
      block();
      await fixture.whenStable();
      expect(save.disabled()).toBeTrue();
      expect(transition.disabled()).toBeTrue();
    });
  }

  it('should create SaveButtonComponent', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const component = fixture.nativeElement.querySelector('redbox-form-save-button');
    expect(component).toBeTruthy();
  });

  it('should disable save button when form status is VALIDATION_PENDING', async () => {
    const translationService = TestBed.inject(TranslationService) as any;
    translationService.translationMap['@save-button-default'] = 'Save';
    translationService.translationMap['@save-button-saving'] = 'Saving';

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const store = TestBed.inject(Store);
    // Dispatch validation pending action instead of direct mutation
    store.dispatch(FormActions.formValidationPending());
    fixture.detectChanges();
    await fixture.whenStable();
    TestBed.tick();
    const saveButton = fixture.nativeElement.querySelector('button');
    expect(saveButton.disabled).toBeTrue();

    expect(saveButton.textContent).toEqual('Save');
  });

  it('should disable save button when form status is SAVING', async () => {
    const translationService = TestBed.inject(TranslationService) as any;
    translationService.translationMap['@save-button-default'] = 'Save';
    translationService.translationMap['@save-button-saving'] = 'Saving';

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });

    // TODO: how to get a protected / private property?
    const saveButtonComponent = fixture.componentInstance.componentDefArr[1].component as any;
    const currentLabelSpy = spyOn(saveButtonComponent, 'currentLabel').and.callThrough();
    const translateSpy = spyOn(saveButtonComponent, 'translate').and.callThrough();

    const store = TestBed.inject(Store);
    // Make the form dirty so saveForm doesn't immediately reject
    const textField = fixture.nativeElement.querySelector('input');
    textField.value = 'new value';
    textField.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    // Dispatch submit action to trigger SAVING status
    store.dispatch(FormActions.submitForm({ force: false }));
    fixture.detectChanges();
    await fixture.whenStable();

    TestBed.tick();
    const saveButton = fixture.nativeElement.querySelector('button');
    expect(saveButton.disabled).toBeTrue();

    fixture.detectChanges();
    await fixture.whenStable();

    // console.log(JSON.stringify({
    //   translateSpy: translateSpy.calls.all().map(i => i.args),
    //   currentLabelSpy: currentLabelSpy.calls.all().map(i => i.args)
    // }));

    expect(translateSpy).toHaveBeenCalled();
    expect(currentLabelSpy).toHaveBeenCalled();

    // TODO: the effect doesn't seem to trigger - how to test the change from Save to Saving?
    // expect(saveButton.textContent).toEqual("Saving");
  });

  it('should enable save button when form status is READY and valid/dirty', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });
    // Status should already be READY after form loads successfully
    // Simulate valid and dirty
    const textField = fixture.nativeElement.querySelector('input');
    textField.value = 'new value';
    textField.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    const saveButton = fixture.nativeElement.querySelector('button');
    expect(saveButton.disabled).toBeFalse();

    expect(saveButton.textContent).toEqual('@save-button-default');
  });

  it('keeps Save disabled after a committed change requires the current form', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { oid: 'oid-123', editMode: true });
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const save = fixture.nativeElement.querySelector('redbox-form-save-button button') as HTMLButtonElement;
    input.value = 'To save';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(save.disabled).toBeFalse();
    spyOn<any>(formComponent, 'reloadWindow');
    const update = spyOn(formComponent.recordService, 'update').and.resolveTo(
      RecordActionResult.fromResponse({
        meta: { oid: 'oid-123', outcome: 'saved', concurrency: { formReloadRequired: true } },
      })
    );

    await formComponent.saveForm({ force: true });
    input.value = 'Edited while the page is still open';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(save.disabled).toBeTrue();
    save.click();
    await fixture.whenStable();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('should not publish save requested when disabled', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const store = TestBed.inject(Store);
    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$('form.save.requested').subscribe(e => events.push(e));
    try {
      // Set status to VALIDATION_PENDING to disable button
      store.dispatch(FormActions.formValidationPending());
      fixture.detectChanges();
      await fixture.whenStable();
      TestBed.tick();
      const saveButton = fixture.nativeElement.querySelector('button');
      saveButton.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(events.length).toBe(0);
    } finally {
      sub.unsubscribe();
    }
  });

  it('respects configured disabled even for forced workflow saves after a mode switch', async () => {
    const config = formConfig.componentDefinitions?.[1]?.component?.config;
    if (!config) throw new Error('Missing Save config');
    config.disabled = true;
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: false });
    const save = formComponent.componentDefArr[1].component as SaveButtonComponent;
    const saveForm = spyOn(formComponent, 'saveForm');
    const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
    formComponent.editMode.set(true);
    fixture.detectChanges();
    expect(save.disabled()).toBeTrue();
    expect((fixture.nativeElement.querySelector('button') as HTMLButtonElement).disabled).toBeTrue();
    await save.save();
    await fixture.whenStable();
    expect(publish.calls.allArgs().filter(([event]) => event.type === 'form.save.requested')).toEqual([]);
    expect(saveForm).not.toHaveBeenCalled();
  });

  it('reacts to configured disabled changes without a validation event', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const save = formComponent.componentDefArr[1].component as SaveButtonComponent;
    const saveForm = spyOn(formComponent, 'saveForm');
    const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
    expect(save.disabled()).toBeFalse();
    save.setProperty('disabled', true);
    fixture.detectChanges();
    expect(save.disabled()).toBeTrue();
    expect((fixture.nativeElement.querySelector('button') as HTMLButtonElement).disabled).toBeTrue();
    await save.save();
    await fixture.whenStable();
    expect(publish.calls.allArgs().filter(([event]) => event.type === 'form.save.requested')).toEqual([]);
    expect(saveForm).not.toHaveBeenCalled();
    save.setProperty('disabled', false);
    fixture.detectChanges();
    expect(save.disabled()).toBeFalse();
    expect((fixture.nativeElement.querySelector('button') as HTMLButtonElement).disabled).toBeFalse();
  });

  it('clicking save button should publish form.save.requested with config options', async () => {
    const saveButtonConfig = formConfig.componentDefinitions?.[1]?.component?.config as Record<string, unknown>;
    saveButtonConfig['closeOnSave'] = true;
    saveButtonConfig['redirectLocation'] = 'redirect-location/one';
    saveButtonConfig['redirectDelaySeconds'] = 2;

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$('form.save.requested').subscribe(e => events.push(e));
    try {
      // Simulate a change in the text field to make form dirty
      const textField = fixture.nativeElement.querySelector('input');
      textField.value = 'new value';
      textField.dispatchEvent(new Event('input'));

      await fixture.whenStable();

      // Simulate the save button click
      const saveButton = fixture.nativeElement.querySelector('button');
      saveButton.click();

      await fixture.whenStable();
      // Assert the event payload
      expect(events.length).toBe(1);
      expect(events[0].type).toBe('form.save.requested');
      expect(events[0].force).toBe(true);
      expect(events[0].operation).toBe('submit-for-review');
      expect(events[0].targetStep).toBe('next_step');
      expect(events[0].closeOnSave).toBe(true);
      expect(events[0].redirectLocation).toBe('redirect-location/one');
      expect(events[0].redirectDelaySeconds).toBe(2);
      expect(events[0].enabledValidationGroups).toEqual(['none']);
      // name configured for the component in formConfig
      expect(events[0].sourceId).toBe('save_button');
    } finally {
      sub.unsubscribe();
    }
  });

  it('clicking save button should not publish when the form is unchanged', async () => {
    const saveButtonConfig = formConfig.componentDefinitions?.[1]?.component?.config as Record<string, unknown>;
    delete saveButtonConfig['targetStep'];
    delete saveButtonConfig['forceSave'];

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$('form.save.requested').subscribe(e => events.push(e));
    try {
      // Simulate the save button click without changing inputs (pristine)
      const saveButton = fixture.nativeElement.querySelector('button');
      saveButton.click();
      fixture.detectChanges();
      await fixture.whenStable();
      // Assert that no event was published
      expect(events.length).toBe(0);
    } finally {
      sub.unsubscribe();
    }
  });

  it('clicking target step save button should publish when the form is unchanged', async () => {
    const saveButtonConfig = formConfig.componentDefinitions?.[1]?.component?.config as Record<string, unknown>;
    delete saveButtonConfig['forceSave'];

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$('form.save.requested').subscribe(e => events.push(e));
    try {
      fixture.detectChanges();
      await fixture.whenStable();

      const saveButton = fixture.nativeElement.querySelector('button');
      expect(saveButton.disabled).toBeFalse();

      saveButton.click();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(events.length).toBe(1);
      expect(events[0].force).toBe(true);
      expect(events[0].operation).toBe('submit-for-review');
      expect(events[0].targetStep).toBe('next_step');
      expect(events[0].enabledValidationGroups).toEqual(['none']);
    } finally {
      sub.unsubscribe();
    }
  });

  it('keeps save buttons without an operation compatible', async () => {
    const saveButtonConfig = formConfig.componentDefinitions?.[1]?.component?.config as Record<string, unknown>;
    delete saveButtonConfig['operation'];

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$('form.save.requested').subscribe(event => events.push(event));
    try {
      const saveButton = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
      saveButton.click();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(events.length).toBe(1);
      expect(events[0].operation).toBeUndefined();
      expect(events[0].enabledValidationGroups).toEqual(['none']);
    } finally {
      sub.unsubscribe();
    }
  });

  it('should disable standard save button on initial load when the form is pristine', async () => {
    const saveButtonConfig = formConfig.componentDefinitions?.[1]?.component?.config as Record<string, unknown>;
    delete saveButtonConfig['targetStep'];
    delete saveButtonConfig['forceSave'];

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    fixture.detectChanges();
    await fixture.whenStable();

    const saveButton = fixture.nativeElement.querySelector('button');
    expect(saveButton.disabled).toBeTrue();
  });

  it('should render save button wrapper class used by action row', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true });
    const wrapper = fixture.nativeElement.querySelector('.rb-form-save-button');
    expect(wrapper).toBeTruthy();
  });
});
