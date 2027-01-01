import { TestBed } from '@angular/core/testing';
import { CancelButtonComponent } from './cancel-button.component';
import { SimpleInputComponent } from './simple-input.component';
import { createFormAndWaitForReady, createTestbedModule, DynamicAssetOptions } from '../helpers.spec';
import {
  CancelButtonComponentName,
  CancelButtonFieldComponentDefinitionFrame,
  FormConfigFrame,
  isTypeFieldDefinitionName,
} from '@researchdatabox/sails-ng-common';
import { FormComponentEventBus, FormComponentEventType, FormStateFacade } from '../form-state';
import { Location } from '@angular/common';
import { Store } from '@ngrx/store';
import { submitFormStarted } from '../form-state/state/form.actions';

let formConfig: FormConfigFrame;

describe('CancelButtonComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: {
        SimpleInputComponent,
        CancelButtonComponent,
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
          name: 'cancel_button',
          component: {
            class: 'CancelButtonComponent',
            config: {
              label: 'Cancel',
              confirmationMessage: 'Are you sure?',
              confirmationTitle: 'Confirm',
              cancelButtonMessage: 'No',
              confirmButtonMessage: 'Yes',
            },
          },
        },
      ],
    };
  });

  it('should create CancelButtonComponent', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const component = fixture.nativeElement.querySelector('redbox-form-cancel-button');
    expect(component).toBeTruthy();
  });

  it('should show confirmation dialog only when dirty', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const button = fixture.nativeElement.querySelector('button.btn.btn-warning') as HTMLButtonElement;
    expect(button).toBeTruthy();

    button.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.modal')).toBeNull();

    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = 'new value';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();

    button.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.modal')).toBeTruthy();
  });

  it('should disable cancel when form is saving', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    TestBed.inject(Store).dispatch(submitFormStarted());
    fixture.detectChanges();

    const button = fixture.nativeElement.querySelector('button.btn.btn-warning') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
  });

  it('should publish form.redirect.requested event', async () => {
    const redirectLocationTemplate = '/@branding/@portal/dashboard/dataPublication/template/@oid';
    const redirectLocationProvided = '/@branding/@portal/dashboard/dataPublication/provided/@oid';
    const redirectLocationResolved = '/brand-1/portal-1/dashboard/dataPublication/provided/oid-123';
    const dynamicAssetOptions: DynamicAssetOptions = {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp/oid-123',
          callable: (keyString, _key, context) => {
            if (keyString === 'componentDefinitions__1__component__config__redirectLocation') {
              return redirectLocationProvided;
            }
            throw new Error(`Unknown key: ${keyString}`);
          },
        },
      ],
    };
    const formConfigRedirect = structuredClone(formConfig);
    const cancelButtonComp = formConfigRedirect.componentDefinitions[1].component;
    if (
      !isTypeFieldDefinitionName<CancelButtonFieldComponentDefinitionFrame>(cancelButtonComp, CancelButtonComponentName)
    ) {
      throw new Error(`Expected ${CancelButtonComponentName}, got ${JSON.stringify(cancelButtonComp)}`);
    }
    if (cancelButtonComp.config) {
      cancelButtonComp.config.redirectLocation = redirectLocationTemplate;
      cancelButtonComp.config.redirectDelaySeconds = 2;
    }

    const { fixture, formComponent } = await createFormAndWaitForReady(
      formConfigRedirect,
      { oid: 'oid-123', editMode: true } as any,
      undefined,
      dynamicAssetOptions
    );
    if (formComponent.formDefMap) {
      if (!formComponent.formDefMap.formConfigMeta) {
        formComponent.formDefMap.formConfigMeta = {};
      }
      if (!formComponent.formDefMap.formConfigMeta['contextVariables']) {
        formComponent.formDefMap.formConfigMeta['contextVariables'] = {};
      }
      const contextVariables = formComponent.formDefMap.formConfigMeta['contextVariables'] as Record<string, unknown>;
      contextVariables['@branding'] = 'brand-1';
      contextVariables['@portal'] = 'portal-1';
    }

    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$(FormComponentEventType.FORM_REDIRECT_REQUESTED).subscribe(e => events.push(e));

    try {
      const location = fixture.debugElement.injector.get(Location);
      const changeLocationHrefSpy = spyOn<any>(formComponent, 'changeLocationHref').and.stub();
      const locationHistoryGoSpy = spyOn(location, 'historyGo').and.stub();

      const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
      button.click();
      await fixture.whenStable();

      expect(changeLocationHrefSpy).toHaveBeenCalledWith(redirectLocationResolved);
      expect(locationHistoryGoSpy).not.toHaveBeenCalled();
      expect(events.length).toEqual(1);
      expect(events[0].historyDelta).toEqual(undefined);
      expect(events[0].redirectLocation).toBe(redirectLocationResolved);
      expect(events[0].redirectDelaySeconds).toEqual(2);
      expect(events[0].sourceId).toBe('cancel_button');
    } finally {
      sub.unsubscribe();
    }
  });

  it('should use configured redirect instead of browser history when template rendering returns blank', async () => {
    const redirectLocationTemplate = '/@branding/@portal/dashboard/dataRecord';
    const redirectLocationResolved = '/brand-1/portal-1/dashboard/dataRecord';
    const dynamicAssetOptions: DynamicAssetOptions = {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp/oid-123',
          callable: keyString => {
            if (keyString === 'componentDefinitions__1__component__config__redirectLocation') {
              return '';
            }
            throw new Error(`Unknown key: ${keyString}`);
          },
        },
      ],
    };
    const formConfigRedirect = structuredClone(formConfig);
    const cancelButtonComp = formConfigRedirect.componentDefinitions[1].component;
    if (
      !isTypeFieldDefinitionName<CancelButtonFieldComponentDefinitionFrame>(cancelButtonComp, CancelButtonComponentName)
    ) {
      throw new Error(`Expected ${CancelButtonComponentName}, got ${JSON.stringify(cancelButtonComp)}`);
    }
    if (cancelButtonComp.config) {
      cancelButtonComp.config.redirectLocation = redirectLocationTemplate;
      cancelButtonComp.config.redirectDelaySeconds = 0;
    }

    const { fixture, formComponent } = await createFormAndWaitForReady(
      formConfigRedirect,
      { oid: 'oid-123', editMode: true } as any,
      undefined,
      dynamicAssetOptions
    );
    if (formComponent.formDefMap) {
      if (!formComponent.formDefMap.formConfigMeta) {
        formComponent.formDefMap.formConfigMeta = {};
      }
      if (!formComponent.formDefMap.formConfigMeta['contextVariables']) {
        formComponent.formDefMap.formConfigMeta['contextVariables'] = {};
      }
      const contextVariables = formComponent.formDefMap.formConfigMeta['contextVariables'] as Record<string, unknown>;
      contextVariables['@branding'] = 'brand-1';
      contextVariables['@portal'] = 'portal-1';
    }

    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$(FormComponentEventType.FORM_REDIRECT_REQUESTED).subscribe(e => events.push(e));

    try {
      const location = fixture.debugElement.injector.get(Location);
      const changeLocationHrefSpy = spyOn<any>(formComponent, 'changeLocationHref').and.stub();
      const locationHistoryGoSpy = spyOn(location, 'historyGo').and.stub();

      const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
      button.click();
      await fixture.whenStable();

      expect(changeLocationHrefSpy).toHaveBeenCalledWith(redirectLocationResolved);
      expect(locationHistoryGoSpy).not.toHaveBeenCalled();
      expect(events.length).toEqual(1);
      expect(events[0].historyDelta).toEqual(undefined);
      expect(events[0].redirectLocation).toBe(redirectLocationResolved);
    } finally {
      sub.unsubscribe();
    }
  });
});
