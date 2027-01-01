import { Component, inject, Injector, ViewChild, ViewContainerRef, ChangeDetectionStrategy } from '@angular/core';
import { AbstractControl, FormGroup } from '@angular/forms';
import { FormFieldBaseComponent, FormFieldCompMapEntry, FormFieldModel } from '@researchdatabox/portal-ng-common';
import {
  FormConfigFrame,
  GroupFieldModelValueType,
  GroupFieldModelName,
  GroupFieldComponentName,
  isStaticallyDisabledFormField,
  isTypeFieldDefinitionName,
  isTypeWithComponentDefinitions,
  GroupFieldComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';
import { FormComponentsMap, FormService } from '../form.service';
import { FormComponent } from '../form.component';
import { get as _get, isEmpty as _isEmpty, isUndefined as _isUndefined } from 'lodash-es';
import { FormBaseWrapperComponent } from './base-wrapper.component';
import { syncComponentDisplayFromModel } from '../form-state/custom-display-sync.control';
import { setControlValue } from '../form-state/custom-set-value.control';

export type GroupFormControlValueType = { [key: string]: AbstractControl<GroupFieldModelValueType> };
export type GroupFormControlType = FormGroup<GroupFormControlValueType>;

/**
 * The model for the Group Component.
 */
export class GroupFieldModel extends FormFieldModel<GroupFieldModelValueType> {
  protected override logName = GroupFieldModelName;
  public override formControl?: GroupFormControlType;

  protected override postCreateGetInitValue(): GroupFieldModelValueType {
    return this.fieldConfig.config?.value ?? {};
  }

  protected override postCreateGetFormControl(): GroupFormControlType {
    // Create the empty FormGroup here, not in the component.
    // This is different from FormComponent, which has no model.
    // Creating the FormGroup here allows encapsulating the FormGroup & children in the same way as other components.
    // in the same way as other components.
    const modelElems: GroupFormControlValueType = {};
    const formControl = new FormGroup(modelElems);
    return formControl;
  }

  public addItem(name: string, targetModel?: FormFieldModel<unknown>) {
    const control = targetModel?.getFormControl();
    this.addControl(name, control);
  }

  public addControl(name: string, control?: AbstractControl<unknown>, emitEvent = true) {
    if (this.formControl && name && control) {
      if (this.fieldConfig.config?.disabled && control.enabled) {
        control.disable();
      }
      this.formControl.addControl(name, control, { emitEvent });
    } else {
      throw new Error(`${this.logName}: formControl or name or targetModel are not valid. Cannot add item.`);
    }
  }
}

@Component({
  selector: 'redbox-groupfield',
  template: `
    <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
    <div class="rb-form-group" [class.is-invalid]="showInvalidState">
      <ng-container #componentContainer />
    </div>
    <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      .rb-form-group.is-invalid {
        outline: 1px solid var(--bs-form-invalid-border-color, #dc3545);
      }
    `,
  ],
  standalone: false,
})
export class GroupFieldComponent extends FormFieldBaseComponent<GroupFieldModelValueType> {
  protected override logName: string = GroupFieldComponentName;
  public override model?: GroupFieldModel;

  private formService = inject(FormService);
  protected formComponentsMap?: FormComponentsMap;

  @ViewChild('componentContainer', { read: ViewContainerRef, static: true })
  private componentContainer!: ViewContainerRef;

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  public override get formFieldBaseComponents(): FormFieldBaseComponent<unknown>[] {
    return this.formFieldCompMapEntries.map(c => c.component).filter(c => c !== undefined && c !== null);
  }

  public override get formFieldCompMapEntries(): FormFieldCompMapEntry[] {
    return this.formComponentsMap?.components ?? [];
  }

  protected override async initData() {
    await this.untilViewIsInitialised();

    // Build a form config to store the info needed to build the components.
    const formConfig = this.getFormComponent.formDefMap?.formConfig;
    const formComponentName = this.formFieldCompMapEntry?.compConfigJson?.name ?? '';

    const componentFormConfig = this.formFieldCompMapEntry?.compConfigJson?.component;
    if (!isTypeFieldDefinitionName<GroupFieldComponentDefinitionFrame>(componentFormConfig, GroupFieldComponentName)) {
      throw new Error(`Expected a group component, but got ${JSON.stringify(componentFormConfig)}`);
    }

    const componentConfigFormConfig = componentFormConfig.config;
    if (
      !isTypeWithComponentDefinitions(componentConfigFormConfig) ||
      componentConfigFormConfig.componentDefinitions?.length < 1
    ) {
      throw new Error(
        `Expected a group component config with at least one componentDefinition, but got ${JSON.stringify(componentConfigFormConfig)}`
      );
    }

    const componentDefinitions = componentConfigFormConfig.componentDefinitions;
    const elementFormConfig: FormConfigFrame = {
      name: `form-config-generated-group-${formComponentName}`,
      // Store the child component definitions.
      componentDefinitions: componentDefinitions,
      // Get the default config.
      defaultComponentConfig: formConfig?.defaultComponentConfig,
      // Use the current enabledValidationGroups for creating the component.
      // Subsequent updates will use the FormComponent's enabledValidationGroups property.
      enabledValidationGroups: this.getFormComponent.enabledValidationGroups,
      validationGroups: this.getFormComponent.validationGroups,
    };

    // Construct the components.
    const parentLineagePaths = this.formService.buildLineagePaths(this.formFieldCompMapEntry?.lineagePaths, {
      angularComponents: [],
      layout: [],
      dataModel: [],
      formConfig: ['component', 'config', 'componentDefinitions'],
    });
    this.formComponentsMap = await this.formService.createFormComponentsMap(elementFormConfig, parentLineagePaths);
    const currentPaths = this.formFieldCompMapEntry?.lineagePaths;
    if (currentPaths && currentPaths.angularComponentsJsonPointer !== parentLineagePaths.angularComponentsJsonPointer) {
      this.formService.rebaseFieldPaths(this.formFieldCompMapEntries, parentLineagePaths, currentPaths);
    }
    this.inheritReadonly(this.formComponentsMap.components);

    if (_isEmpty(this.formComponentsMap)) {
      throw new Error(`${this.logName}: No components found in the formComponentsMap.`);
    }
    if (!this.model) {
      throw new Error(`${this.logName}: model is not defined. Cannot initialize the component.`);
    }

    // Create the form group fields from the form components map.
    const elemVals = this.model.initValue ?? {};
    const formGroupMap = this.formService.groupComponentsByName(this.formComponentsMap);
    for (const key of Object.keys(formGroupMap.completeGroupMap ?? {})) {
      // Create the wrapper component.
      const wrapperRef = this.componentContainer.createComponent(FormBaseWrapperComponent<unknown>);
      wrapperRef.instance.defaultComponentConfig = elementFormConfig?.defaultComponentConfig;
      const elemFieldEntry = formGroupMap.completeGroupMap?.[key];
      // Related view controls are disabled for presentation, but their models
      // still carry reference identities and populated display values.
      const relatedViewControl =
        !this.getFormComponent.editMode() &&
        elemFieldEntry?.compConfigJson?.component?.config?.relatedViewPreserved === true;
      const includeInFormControlMap =
        relatedViewControl || (elemFieldEntry && !isStaticallyDisabledFormField(elemFieldEntry.compConfigJson));
      const elemVal = elemVals?.[key];
      const childModel = elemFieldEntry?.model;
      if (includeInFormControlMap && childModel && !_isUndefined(elemVal)) {
        // Seed before wrapper initialization binds change producers. Besides
        // avoiding detached-row events, this gives each producer the saved
        // value as its baseline (so a later clear to null is still a change).
        childModel.initValue = elemVal;
        if (childModel.formControl && !('controls' in childModel.formControl)) {
          childModel.setValue(elemVal as never, { emitEvent: false });
        }
      }
      const compInstance = await wrapperRef.instance.initWrapperComponent(elemFieldEntry);

      const hasModel = this.model?.formControl && compInstance?.model;
      if (hasModel && includeInFormControlMap) {
        this.model.addItem(key, compInstance.model);
        await syncComponentDisplayFromModel(compInstance);
      } else if (this.model?.formControl && includeInFormControlMap && compInstance && elemFieldEntry?.formControlMap) {
        // Model-less containers (for example reusable form boundaries) expose
        // their descendant controls through formControlMap. Keep those controls
        // inside this group so child edits participate in group values, dirty
        // state, change events, and serialization just like direct children.
        for (const [childName, control] of Object.entries(elemFieldEntry.formControlMap)) {
          const childValue = elemVals?.[childName];
          if (control && !_isUndefined(childValue)) {
            // Parent group values are already present during component setup.
            // Apply them silently before registering the control so hydration
            // updates the display without looking like a user edit.
            // Repeatable controls need their registered setter to rebuild rows
            // before applying a saved value with a different row count.
            await setControlValue(control, childValue, { emitEvent: false });
          }
          if (control && this.model.formControl.get(childName) === null) {
            this.model.addControl(childName, control, false);
          }
        }
        await syncComponentDisplayFromModel(compInstance);
      } else {
        this.loggerService.debug(
          `${this.logName}: component for '${key}' does not have a model or formControl, skipping addItem.`
        );
      }

      // Set the reference to the wrapper component.
      // TODO: is this needed? See how other components with nested components do this?
      if (elemFieldEntry) {
        elemFieldEntry.componentRef = wrapperRef;
      }
    }
  }
}
