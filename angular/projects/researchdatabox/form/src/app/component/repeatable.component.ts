import {
  Component,
  ComponentRef,
  DestroyRef,
  inject,
  ViewChild,
  ViewContainerRef,
  TemplateRef,
  ChangeDetectionStrategy,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormGroup, AbstractControl } from '@angular/forms';
import {
  FormFieldBaseComponent,
  FormFieldModel,
  FormFieldCompMapEntry,
  ModifyOptions,
} from '@researchdatabox/portal-ng-common';
import {
  ContentComponentName,
  LineagePaths,
  FormConfigFrame,
  GroupFieldComponentName,
  isTypeFieldDefinitionName,
  RepeatableComponentName,
  isStaticallyDisabledFormField,
  RepeatableElementLayoutName,
  RepeatableFieldComponentConfig,
  RepeatableFieldComponentDefinitionFrame,
  RepeatableModelName,
  ReusableComponentName,
  SyncSourceEntry,
} from '@researchdatabox/sails-ng-common';
import {
  isEmpty as _isEmpty,
  cloneDeep as _cloneDeep,
  isEqual as _isEqual,
  isUndefined as _isUndefined,
} from 'lodash-es';
import { FormService } from '../form.service';
import { FormBaseWrapperComponent } from './base-wrapper.component';
import { DefaultLayoutComponent } from './default-layout.component';
import {
  createFormDefinitionChangeRequestEvent,
  createFormStatusDirtyRequestEvent,
  FormComponentEventBus,
} from '../form-state';
import { ControlSetValueOptions, CustomSetValueControl } from '../form-state/custom-set-value.control';
import { withWriteOptions } from '../form-state/control-value-notifications';
import { FormComponent } from '../form.component';
import { FieldValueChangedEvent, FormComponentEventType } from '../form-state';

type RepeatableSetValueOptions = ControlSetValueOptions;
type ModelChange = (change: () => void) => void;

class RepeatableFormArray extends FormArray<AbstractControl<unknown>> implements CustomSetValueControl<Array<unknown>> {
  public customValueSetter?: (value: Array<unknown>, options?: RepeatableSetValueOptions) => Promise<void> | void;
  /** onlySelf for the update run by an in-progress collection change, which Angular does not forward. */
  private collectionOnlySelf = false;

  override push(
    control: AbstractControl<unknown> | AbstractControl<unknown>[],
    options: RepeatableSetValueOptions = {}
  ): void {
    this.changeCollection(options, () => super.push(control, options));
  }

  override insert(index: number, control: AbstractControl<unknown>, options: RepeatableSetValueOptions = {}): void {
    this.changeCollection(options, () => super.insert(index, control, options));
  }

  override removeAt(index: number, options: RepeatableSetValueOptions = {}): void {
    this.changeCollection(options, () => super.removeAt(index, options));
  }

  override updateValueAndValidity(options: RepeatableSetValueOptions = {}): void {
    // Consume the flag so updates triggered by subscribers are unaffected.
    const onlySelf = this.collectionOnlySelf;
    this.collectionOnlySelf = false;
    super.updateValueAndValidity(onlySelf ? { ...options, onlySelf } : options);
  }

  private changeCollection(options: RepeatableSetValueOptions, change: () => void): void {
    this.collectionOnlySelf = options.onlySelf === true;
    try {
      change();
    } finally {
      this.collectionOnlySelf = false;
    }
  }

  public async setCustomValue(value: Array<unknown>, options?: RepeatableSetValueOptions): Promise<void> {
    if (options?.isCurrent?.() === false) return;
    if (this.customValueSetter) {
      await this.customValueSetter(value, options);
      return;
    }

    if (value.length !== this.controls.length) {
      throw new Error(
        `RepeatableFormArray.setCustomValue requires ${this.controls.length} values to match the current control count when no customValueSetter is registered, but received ${value.length}.`
      );
    }

    this.setValue(value, options);
  }
}

/**
 * Repeatable Form Field Component
 *
 * The layout-specific section is meant to be minimal.
 *
 *
 */
@Component({
  selector: 'redbox-form-repeatable',
  template: `
    <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
    <div class="rb-form-repeatable">
      <div
        class="rb-form-repeatable__items"
        [class.d-none]="isStatusReady() && hideWhenZeroRows && compDefMapEntries.length === 0"
      >
        <ng-container #repeatableContainer></ng-container>
      </div>
      @if (
        isStatusReady() &&
        isVisible &&
        (getFormComponent.editMode() || !componentDefinition?.config?.readonly) &&
        addButtonShow &&
        !readOnlyRows &&
        canChangeRows &&
        (!hideWhenZeroRows || compDefMapEntries.length > 0)
      ) {
        <button
          type="button"
          class="rb-form-repeatable__add btn btn-success"
          (click)="addItem()"
          [attr.aria-label]="'add-button-label' | i18next"
          [disabled]="rowsDisabled || isReadonly"
        >
          <span class="fa fa-plus-circle" aria-hidden="true"></span>
          <span>{{ 'add-button-label' | i18next }}</span>
        </button>
      }
    </div>
    <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RepeatableComponent extends FormFieldBaseComponent<Array<unknown>> {
  protected override logName = RepeatableComponentName;
  public override model?: RepeatableComponentModel;
  protected addButtonShow = true;
  protected allowZeroRows = false;
  protected hideWhenZeroRows = false;
  protected canSort = false;
  protected readOnlyRows = false;

  protected formService = inject(FormService);
  protected elemInitFieldEntry?: FormFieldCompMapEntry;

  protected compDefMapEntries: Array<RepeatableElementEntry> = [];
  private syncSourcesUpdatePromise: Promise<void> = Promise.resolve();
  private rowReplacement: Promise<void> = Promise.resolve();
  private readonly importedEntries = new WeakSet<RepeatableElementEntry>();
  private readonly rowStructureVersion = signal(0);

  @ViewChild('repeatableContainer', { read: ViewContainerRef, static: true }) repeatableContainer!: ViewContainerRef;
  @ViewChild('removeButtonTemplate', { read: TemplateRef<any>, static: false }) removeButtonTemplate!: TemplateRef<any>;

  private readonly eventBus = inject(FormComponentEventBus);
  private readonly destroyRef = inject(DestroyRef);

  public override get formFieldBaseComponents(): FormFieldBaseComponent<unknown>[] {
    return this.formFieldCompMapEntries.map(c => c.component).filter(c => c !== undefined && c !== null);
  }

  public override get formFieldCompMapEntries(): FormFieldCompMapEntry[] {
    return this.compDefMapEntries?.filter(entry => !entry.staged).map(entry => entry.defEntry) ?? [];
  }

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  protected get rowsDisabled(): boolean {
    this.rowStructureVersion();
    return this.isDisabled || this.model?.fieldConfig.config?.disabled === true;
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    super.setDisabled(disabled, opts);
    this.rowStructureVersion.update(version => version + 1);
  }

  private get rowControlsAligned(): boolean {
    this.rowStructureVersion();
    const controls = this.model?.formControl?.controls;
    return (
      !!controls &&
      controls.length === this.compDefMapEntries.length &&
      this.compDefMapEntries.every((entry, index) => entry.defEntry.model?.formControl === controls[index])
    );
  }

  protected get canChangeRows(): boolean {
    const array = this.model?.formControl;
    return !!array && this.getFormComponent.canEditRepeatable(array, this.readOnlyRows);
  }

  protected override async initData() {
    // Prepare the element template
    const formComponentName = this.formFieldCompMapEntry?.compConfigJson?.name ?? '';

    const componentFormConfig = this.componentDefinition;
    if (
      !isTypeFieldDefinitionName<RepeatableFieldComponentDefinitionFrame>(componentFormConfig, RepeatableComponentName)
    ) {
      throw new Error(`Expected a repeatable component, but got ${JSON.stringify(componentFormConfig)}`);
    }

    const componentConfigFormConfig = componentFormConfig.config;
    this.addButtonShow = _isUndefined(componentConfigFormConfig?.addButtonShow)
      ? true
      : componentConfigFormConfig?.addButtonShow;
    this.allowZeroRows = componentConfigFormConfig?.allowZeroRows ?? false;
    this.hideWhenZeroRows = componentConfigFormConfig?.hideWhenZeroRows ?? false;
    this.canSort = componentConfigFormConfig?.canSort ?? false;
    const elementTemplate = componentConfigFormConfig?.elementTemplate;
    if (!elementTemplate) {
      throw new Error(
        `${this.logName}: elementTemplate is not defined in the component definition for '${formComponentName}'.`
      );
    }

    // Resolve the classes using the FormService
    const newElementFormConfig: FormConfigFrame = {
      name: `form-config-generated-repeatable-${formComponentName}`,
      // Add an empty name to satisfy the FormConfig, the name will be replaced with a generated name.
      componentDefinitions: [{ ...elementTemplate, name: '' }],
      // TODO: Get the default config?
      // defaultComponentConfig: this.getFormComponent.formDefMap?.formConfig?.defaultComponentConfig,
      // Use the current enabledValidationGroups for creating the component.
      // Subsequent updates will use the FormComponent's enabledValidationGroups property.
      enabledValidationGroups: this.getFormComponent.enabledValidationGroups,
      validationGroups: this.getFormComponent.validationGroups,
    };
    const parentLineagePaths = this.formService.buildLineagePaths(this.formFieldCompMapEntry?.lineagePaths, {
      angularComponents: [],
      layout: [],
      dataModel: [],
      formConfig: ['component', 'config', 'elementTemplate'],
    });
    const formComponentsMap = await this.formService.createFormComponentsMap(newElementFormConfig, parentLineagePaths);

    if (_isEmpty(formComponentsMap)) {
      throw new Error(`${this.logName}: No components found in the formComponentsMap for '${formComponentName}'.`);
    }
    if (!this.model) {
      throw new Error(
        `${this.logName}: model is not defined. Cannot initialize the component for '${formComponentName}'.`
      );
    }
    const formControl = this.model.formControl;
    if (formControl instanceof RepeatableFormArray) {
      this.readOnlyRows = isStaticallyDisabledFormField(elementTemplate);
      if (this.readOnlyRows) {
        this.getFormComponent.markRowsReadOnly(formControl, () => this.compDefMapEntries.length);
      }
      formControl.customValueSetter = (value, options) =>
        this.replaceAllElements(Array.isArray(value) ? value : [], options);
    }

    this.elemInitFieldEntry = formComponentsMap.components[0];
    let layoutClass = this.elemInitFieldEntry?.layoutClass;
    if (!layoutClass) {
      // If the layout class is not defined, use the default layout class.
      layoutClass = RepeatableElementLayoutComponent;
    }
    this.elemInitFieldEntry.layoutClass = layoutClass;

    // Loop through the elements of the model and insert into the container
    // Match replacement semantics for legacy null/non-array values. Copy the
    // array so applying the minimum-row default never mutates caller metadata.
    const elemVals = Array.isArray(this.model.initValue) ? [...this.model.initValue] : [];

    // By default a repeatable creates one row. Legacy configs can opt into zero-row behavior.
    if (elemVals.length === 0 && !this.allowZeroRows) {
      await this.appendNewElement(undefined, false);
    }
    for (const [index, elementValue] of elemVals.entries()) {
      await this.appendNewElement(elementValue, false, { emitEvent: false }, index);
    }

    this.setupSyncSourceSubscriptions();
  }

  private setupSyncSourceSubscriptions(): void {
    const syncSources = this.getSyncSources();
    if (syncSources.length === 0) {
      return;
    }

    void this.syncFromCurrentSources(false);

    this.eventBus
      .select$(FormComponentEventType.FIELD_VALUE_CHANGED)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((event: FieldValueChangedEvent) => {
        if (this.isSyncSourceTriggerEvent(event, syncSources)) {
          void this.syncFromCurrentSources(false);
        }
      });
  }

  private getSyncSources(): SyncSourceEntry[] {
    const cfg = this.componentDefinition?.config as RepeatableFieldComponentConfig | undefined;
    return Array.isArray(cfg?.syncSources) ? cfg.syncSources : [];
  }

  private shouldKeepAtLeastOneRow(): boolean {
    return !this.allowZeroRows || this.getSyncSources().length > 0;
  }

  private isSyncSourceTriggerEvent(event: FieldValueChangedEvent, syncSources: SyncSourceEntry[]): boolean {
    const fieldId = event.fieldId || '';
    return syncSources.some(
      source =>
        this.matchesSyncSourcePath(fieldId, source.fieldName) ||
        (!!source.visibilityConditionField && this.matchesSyncSourcePath(fieldId, source.visibilityConditionField))
    );
  }

  private matchesSyncSourcePath(fieldId: string, fieldName: string): boolean {
    const normalizedFieldName = fieldName.replace(/^\/+/, '');
    if (!normalizedFieldName) {
      return false;
    }
    const sourcePath = `/${normalizedFieldName}`;
    return fieldId.endsWith(sourcePath) || fieldId.includes(`${sourcePath}/`);
  }

  private async syncFromCurrentSources(emitEvent: boolean): Promise<void> {
    this.syncSourcesUpdatePromise = this.syncSourcesUpdatePromise
      .catch(() => undefined)
      .then(async () => {
        const syncSources = this.getSyncSources();
        if (syncSources.length === 0) {
          return;
        }

        const currentValue = Array.isArray(this.model?.formControl?.value)
          ? _cloneDeep(this.model?.formControl?.value)
          : [];
        let nextValue = currentValue;

        for (const source of syncSources) {
          if (!this.isActiveSyncSource(source)) {
            continue;
          }
          nextValue = this.upsertSyncedSource(nextValue, this.getNamedFieldValue(source.fieldName), source);
        }

        if (_isEqual(nextValue, currentValue)) {
          return;
        }

        await this.replaceAllElements(nextValue, { emitEvent });
      });

    await this.syncSourcesUpdatePromise;
  }

  private isActiveSyncSource(source: SyncSourceEntry): boolean {
    if (!source.visibilityConditionField) {
      return true;
    }
    const conditionValue = this.getNamedFieldValue(source.visibilityConditionField);
    const allowed = Array.isArray(source.visibilityConditionValues) ? source.visibilityConditionValues : [];
    return typeof conditionValue === 'string' && allowed.includes(conditionValue);
  }

  private getNamedFieldValue(fieldName: string): unknown {
    const rawFormValue = this.getFormComponent.form?.getRawValue?.() as Record<string, unknown> | undefined;
    if (rawFormValue && fieldName in rawFormValue) {
      return rawFormValue[fieldName];
    }
    const pointerSource = this.getFormComponent.getQuerySource()?.jsonPointerSource as
      Record<string, unknown> | undefined;
    return pointerSource?.[fieldName];
  }

  private upsertSyncedSource(existing: unknown[], sourceValue: unknown, syncSource: SyncSourceEntry): unknown[] {
    const sourceValues = Array.isArray(sourceValue) ? sourceValue : [sourceValue];
    return sourceValues.reduce((items, value) => this.upsertSyncedSourceItem(items, value, syncSource), existing);
  }

  private upsertSyncedSourceItem(existing: unknown[], sourceValue: unknown, syncSource: SyncSourceEntry): unknown[] {
    const source =
      typeof sourceValue === 'object' && sourceValue !== null
        ? _cloneDeep(sourceValue as Record<string, unknown>)
        : null;
    if (!source) {
      return existing;
    }

    const template = this.getSyncDefaultTemplate(syncSource);
    const items = existing.map(item => _cloneDeep(item as Record<string, unknown>));
    const syncKey = syncSource.syncKey;
    const syncValue = syncKey ? source[syncKey] : undefined;
    if (syncKey && (_isUndefined(syncValue) || syncValue === null || syncValue === '')) {
      return existing;
    }

    const hasSyncKey = !!syncKey;

    if (hasSyncKey) {
      const existingIndex = items.findIndex(item => item?.[syncKey] === syncValue);
      if (existingIndex >= 0) {
        items[existingIndex] = { ...template, ...items[existingIndex], ...source };
        return items;
      }
    }

    if (items.length === 1 && this.isBlankPlaceholder(items[0], syncSource, source)) {
      return [{ ...template, ...items[0], ...source }];
    }

    return [...items, { ...template, ...source }];
  }

  private isBlankPlaceholder(
    item: Record<string, unknown> | undefined,
    syncSource?: SyncSourceEntry,
    source?: Record<string, unknown> | null
  ): boolean {
    if (!item) {
      return false;
    }

    const blankCheckFields = this.getBlankCheckFields(syncSource, item, source);
    if (blankCheckFields.length === 0) {
      return false;
    }

    return blankCheckFields.every(fieldName => {
      const value = item[fieldName];
      return value === undefined || value === null || value === '';
    });
  }

  private getBlankCheckFields(
    syncSource: SyncSourceEntry | undefined,
    item: Record<string, unknown>,
    source?: Record<string, unknown> | null
  ): string[] {
    const configuredFields = this.normalizeBlankCheckFields(syncSource?.blankCheckFields);
    if (configuredFields.length > 0) {
      return configuredFields;
    }

    const elementTemplate = (this.componentDefinition?.config as RepeatableFieldComponentConfig | undefined)
      ?.elementTemplate;
    return this.inferBlankCheckFields(elementTemplate, item, source);
  }

  private normalizeBlankCheckFields(blankCheckFields: SyncSourceEntry['blankCheckFields']): string[] {
    if (!Array.isArray(blankCheckFields)) {
      return [];
    }

    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const fieldName of blankCheckFields) {
      if (typeof fieldName !== 'string') {
        continue;
      }
      const trimmedFieldName = fieldName.trim();
      if (!trimmedFieldName || seen.has(trimmedFieldName)) {
        continue;
      }
      seen.add(trimmedFieldName);
      normalized.push(trimmedFieldName);
    }
    return normalized;
  }

  private inferBlankCheckFields(
    elementTemplate: RepeatableFieldComponentConfig['elementTemplate'] | undefined,
    item: Record<string, unknown>,
    source?: Record<string, unknown> | null
  ): string[] {
    if (!elementTemplate || typeof elementTemplate !== 'object') {
      return [];
    }

    const inferredFields = new Set<string>();
    const structuralClasses = new Set<string>([
      ContentComponentName,
      GroupFieldComponentName,
      RepeatableComponentName,
      ReusableComponentName,
    ]);

    const visitTemplate = (node: unknown): void => {
      if (!node || typeof node !== 'object') {
        return;
      }

      const templateNode = node as Record<string, unknown>;
      const component = templateNode['component'];
      const componentRecord =
        component && typeof component === 'object' ? (component as Record<string, unknown>) : undefined;
      const componentClass = typeof componentRecord?.['class'] === 'string' ? componentRecord['class'] : undefined;
      const componentConfig = componentRecord?.['config'];
      const componentConfigRecord =
        componentConfig && typeof componentConfig === 'object'
          ? (componentConfig as Record<string, unknown>)
          : undefined;
      const childDefinitions = Array.isArray(componentConfigRecord?.['componentDefinitions'])
        ? (componentConfigRecord['componentDefinitions'] as unknown[])
        : [];

      const name = typeof templateNode['name'] === 'string' ? templateNode['name'].trim() : '';
      if (name && !structuralClasses.has(componentClass ?? '') && childDefinitions.length === 0) {
        inferredFields.add(name);
      }

      const model = templateNode['model'];
      const modelRecord = model && typeof model === 'object' ? (model as Record<string, unknown>) : undefined;
      const modelConfig = modelRecord?.['config'];
      const modelConfigRecord =
        modelConfig && typeof modelConfig === 'object' ? (modelConfig as Record<string, unknown>) : undefined;
      const templateValue = [modelConfigRecord?.['newEntryValue'], modelConfigRecord?.['value']].find(
        value => !!value && typeof value === 'object' && !Array.isArray(value)
      );
      if (templateValue && typeof templateValue === 'object') {
        for (const key of Object.keys(templateValue as Record<string, unknown>)) {
          if (key) {
            inferredFields.add(key);
          }
        }
      }

      for (const childDefinition of childDefinitions) {
        visitTemplate(childDefinition);
      }

      const nestedElementTemplate = componentConfigRecord?.['elementTemplate'];
      if (nestedElementTemplate) {
        visitTemplate(nestedElementTemplate);
      }
    };

    visitTemplate(elementTemplate);

    const candidateFields = Array.from(inferredFields);
    if (candidateFields.length === 0) {
      return [];
    }

    const relevantKeys = new Set<string>([...Object.keys(item), ...(source ? Object.keys(source) : [])]);
    const matchedFields = candidateFields.filter(fieldName => relevantKeys.has(fieldName));
    return matchedFields.length > 0 ? matchedFields : candidateFields;
  }

  private getSyncDefaultTemplate(syncSource: SyncSourceEntry | undefined): Record<string, unknown> {
    const template = syncSource?.defaultTemplate;
    if (!template || typeof template !== 'object' || Array.isArray(template)) {
      return {};
    }
    return _cloneDeep(template as Record<string, unknown>);
  }

  private getElementTemplateDefaultValue(): unknown {
    const elementTemplateModelConfig = (this.componentDefinition?.config as RepeatableFieldComponentConfig | undefined)
      ?.elementTemplate?.model?.config;
    return elementTemplateModelConfig?.newEntryValue ?? elementTemplateModelConfig?.value;
  }

  protected addItem(): void {
    if (!this.hasReadonlyLock) void this.appendNewElement();
  }

  public async appendNewElement(
    value?: any,
    markFormDirty = true,
    options?: RepeatableSetValueOptions,
    initialIndex?: number,
    stagedRows?: RepeatableElementEntry[],
    applyModelChange: ModelChange = change => change()
  ) {
    if (options?.isCurrent?.() === false || (markFormDirty && (this.isReadonly || this.rowsDisabled))) return;
    if (!this.elemInitFieldEntry) {
      throw new Error(`${this.logName}: elemInitFieldEntry is not defined. Cannot append new element.`);
    }
    if (value === undefined) {
      value = this.getElementTemplateDefaultValue();
    }
    const elemEntry = this.createFieldNewMapEntry(this.elemInitFieldEntry, value, options);
    if (stagedRows) {
      elemEntry.staged = true;
      stagedRows.push(elemEntry);
    }
    try {
      await this.createElement(elemEntry, options, applyModelChange);
    } catch (error) {
      if (!stagedRows && this.compDefMapEntries.includes(elemEntry)) {
        this.removeElementFn(elemEntry, { ...options, emitEvent: false, replaceImportedRows: true }, false)();
      }
      throw error;
    }
    const row = elemEntry.defEntry.model?.formControl;
    const array = this.model?.formControl;
    if (initialIndex !== undefined && row && array) {
      this.getFormComponent.rememberLoadedRow(array, row, initialIndex);
    }
    if (markFormDirty && this.shouldEmitComponentEvents(options)) {
      this.requestFormDirty('repeatable.element.appended');
    }
  }

  public replaceAllElements(values?: unknown[], options?: RepeatableSetValueOptions): Promise<void> {
    // Finish staging or cleaning up the previous replacement before the next one reads the rows.
    const replacement = this.rowReplacement.then(() =>
      options?.replaceImportedRows ? this.replaceRows(values, options) : this.replaceRegularRows(values, options)
    );
    this.rowReplacement = replacement.catch(() => undefined);
    return replacement;
  }

  private async replaceRows(values?: unknown[], options?: RepeatableSetValueOptions): Promise<void> {
    const isCurrent = options?.isCurrent;
    if (isCurrent?.() === false) return;
    const nextValues = Array.isArray(values) ? values : [];
    const array = this.model?.formControl;
    if (this.readOnlyRows) return;
    if (array?.length !== this.compDefMapEntries.length) {
      throw new Error('The linked record rows could not be prepared.');
    }

    const remove = this.compDefMapEntries
      .filter(entry => {
        if (options?.onlyImportedRows && !this.importedEntries.has(entry)) return false;
        const row = entry.defEntry.model?.formControl;
        // Keep omitted rows and their source proofs when replacing the editable rows.
        return !(
          array &&
          row &&
          this.getFormComponent.isLoadedRow(array, row) &&
          (this.model?.isRowDisabled(row) || !this.formService.shouldIncludeInFormControlMap(entry.defEntry, true))
        );
      })
      .reverse();
    if (options?.onlyImportedRows && !remove.length) return;
    const needsBlankRow = this.compDefMapEntries.length === remove.length && !nextValues.length && !this.allowZeroRows;
    const stagedRows: RepeatableElementEntry[] = [];
    let complete = false;
    const discardImport = array
      ? this.getFormComponent.importRows(array, () => complete && this.rowControlsAligned)
      : undefined;
    const rowOptions = { ...options, emitEvent: false };
    // Intermediate rows change silently. Only the final change uses the caller's
    // options, so dependants see one complete array that is validated once, and
    // an expression write can attribute the change to itself by those options.
    // Programmatic replacement is not a user deletion, so it does not dirty the form.
    try {
      for (const value of needsBlankRow ? [undefined] : nextValues) {
        if (isCurrent?.() === false) return;
        await this.appendNewElement(value, false, rowOptions, undefined, stagedRows);
      }
      if (isCurrent?.() === false) return;
      if (stagedRows) {
        if (stagedRows.some(entry => !entry.layoutInstance || !entry.defEntry.model?.formControl)) {
          throw new Error('The linked record rows could not be applied.');
        }
        const commitOptions = { ...options, emitEvent: false };
        for (const entry of remove) {
          if (this.compDefMapEntries.includes(entry)) this.removeElementFn(entry, commitOptions, false)();
        }
        for (const entry of stagedRows) {
          this.insertRowControl(entry, commitOptions);
          entry.staged = false;
          if (!needsBlankRow) this.importedEntries.add(entry);
          entry.wrapperRef?.location.nativeElement.removeAttribute('inert');
        }
      }
      complete = true;
      this.rebuildLineagePaths(options);
      if (array) withWriteOptions(options, () => array.updateValueAndValidity(options));
    } finally {
      if (!complete && stagedRows) {
        const cleanupOptions = { ...options, replaceImportedRows: true } as const;
        for (const entry of stagedRows.reverse()) {
          if (this.compDefMapEntries.includes(entry)) this.removeElementFn(entry, cleanupOptions, false)();
        }
        discardImport?.();
      }
    }
  }

  private async replaceRegularRows(values?: unknown[], options?: RepeatableSetValueOptions): Promise<void> {
    if (options?.isCurrent?.() === false) return;
    const nextValues = Array.isArray(values) ? values : [];
    const control = this.model?.formControl;

    // Keep the rendered rows when only their values change. Rebuilding them
    // during an expression update destroys the control that raised the event,
    // and overlapping evaluations can then try to remove that control again.
    if (
      control instanceof FormArray &&
      this.compDefMapEntries.length === nextValues.length &&
      control.length === nextValues.length &&
      nextValues.every((value, index) => this.hasSameValueShape(control.at(index).getRawValue(), value))
    ) {
      control.setValue(nextValues, options);
      return;
    }

    const appendValues = nextValues.length === 0 && !this.allowZeroRows ? [undefined] : nextValues;
    const removeCount = this.compDefMapEntries.length;
    if (removeCount + appendValues.length === 0) {
      return;
    }
    const array = this.model?.formControl;
    if (array) this.getFormComponent.forgetLoadedRows(array);
    // Intermediate rows change silently. Only the final change uses the caller's
    // options, so dependants see one complete array that is validated once, and
    // an expression write can attribute the change to itself by those options.
    // Programmatic replacement is not a user deletion, so it does not dirty the form.
    const rowOptions: RepeatableSetValueOptions = { ...options, emitEvent: false };
    let finalChangeApplied = false;
    const applyFinalChange: ModelChange = change => {
      finalChangeApplied = true;
      change();
    };

    try {
      for (let removed = 1; removed <= removeCount; removed++) {
        const lastEntry = this.compDefMapEntries[this.compDefMapEntries.length - 1];
        const isFinal = removed === removeCount && appendValues.length === 0;
        const removeElement = this.removeElementFn(lastEntry, isFinal ? options : rowOptions, false);
        if (isFinal) {
          applyFinalChange(removeElement);
        } else {
          removeElement();
        }
      }
      for (const [index, value] of appendValues.entries()) {
        if (options?.isCurrent?.() === false) return;
        const isFinal = index === appendValues.length - 1;
        await this.appendNewElement(
          value,
          false,
          isFinal ? options : rowOptions,
          undefined,
          undefined,
          isFinal ? applyFinalChange : undefined
        );
      }
    } finally {
      if (!finalChangeApplied && options?.isCurrent?.() !== false) {
        // The final row change failed or was skipped; still publish the resulting state.
        this.rebuildLineagePaths(options);
        this.model?.formControl?.updateValueAndValidity(options);
      }
    }
  }

  private hasSameValueShape(current: unknown, next: unknown): boolean {
    if (Array.isArray(current) || Array.isArray(next)) {
      return (
        Array.isArray(current) &&
        Array.isArray(next) &&
        current.length === next.length &&
        current.every((value, index) => this.hasSameValueShape(value, next[index]))
      );
    }
    if (current !== null && next !== null && typeof current === 'object' && typeof next === 'object') {
      const currentFields = Object.keys(current);
      const nextFields = Object.keys(next);
      return (
        currentFields.length === nextFields.length &&
        currentFields.every(
          field =>
            Object.prototype.hasOwnProperty.call(next, field) &&
            this.hasSameValueShape(
              (current as Record<string, unknown>)[field],
              (next as Record<string, unknown>)[field]
            )
        )
      );
    }
    return (current === null && next === null) || (typeof current !== 'object' && typeof next !== 'object');
  }

  protected rebuildLineagePaths(options?: RepeatableSetValueOptions) {
    this.rowStructureVersion.update(version => version + 1);
    const label = this.formFieldCompMapEntry?.compConfigJson.layout?.config?.label || this.label;
    const translatedLabel = label && this.formService.translate(label);
    for (let index = 0; index < this.compDefMapEntries.length; index++) {
      const indexStr = index.toString();
      const lineagePath = this.formService.buildLineagePaths(this.formFieldCompMapEntry?.lineagePaths, {
        angularComponents: [indexStr],
        layout: [indexStr],
        dataModel: [indexStr],
        formConfig: ['component', 'config', 'elementTemplate'],
      });
      this.rebuildElementLineagePaths(this.compDefMapEntries[index].defEntry, lineagePath);
      if (translatedLabel)
        this.compDefMapEntries[index].defEntry.repeatableItemLabel = translatedLabel + ' ' + (index + 1);
    }
    this.publishDefinitionChange(options);
  }

  private rebuildElementLineagePaths(entry: FormFieldCompMapEntry, paths: LineagePaths): void {
    const previous = entry.lineagePaths;
    entry.lineagePaths = paths;
    // Existing nested fields survive row removal/reordering. Move their paths
    // with the row so newly appended rows cannot share their sibling scope.
    for (const child of entry.component?.formFieldCompMapEntries ?? []) {
      if (!child.lineagePaths || !previous) continue;
      const childPaths = this.formService.buildLineagePaths(paths, {
        angularComponents: child.lineagePaths.angularComponents.slice(previous.angularComponents.length),
        layout: child.lineagePaths.layout.slice(previous.layout.length),
        dataModel: child.lineagePaths.dataModel.slice(previous.dataModel.length),
        formConfig: child.lineagePaths.formConfig.slice(previous.formConfig.length),
      });
      this.rebuildElementLineagePaths(child, childPaths);
    }
  }

  protected publishDefinitionChange(options?: RepeatableSetValueOptions) {
    if (!this.shouldEmitComponentEvents(options)) {
      return;
    }
    // Every time the lineage paths are rebuilt, the form definition has essentially changed. Sending an event to notify listeners.
    this.eventBus.publish(
      createFormDefinitionChangeRequestEvent({
        sourceId: this.formFieldConfigName() || undefined,
      })
    );
  }

  protected createFieldNewMapEntry(
    templateEntry: FormFieldCompMapEntry,
    value: any,
    options?: RepeatableSetValueOptions
  ): RepeatableElementEntry {
    const localUniqueId = RepeatableFieldComponentConfig.getLocalUID();
    const compConfigJson = _cloneDeep(templateEntry.compConfigJson);

    const elemEntry: FormFieldCompMapEntry = {
      modelClass: templateEntry.modelClass,
      layoutClass: templateEntry.layoutClass,
      componentClass: templateEntry.componentClass,
      compConfigJson,
      expressions: compConfigJson?.expressions,
      viewMode: templateEntry.viewMode,
    };

    // The component and layout names are set from the repeatable component name or a default name,
    // with localUniqueId appended to ensure uniqueness.
    const baseName = this.formFieldConfigName('repeatable');

    if (elemEntry.compConfigJson) {
      elemEntry.compConfigJson.name = `${baseName}-${localUniqueId}`;
      if (elemEntry.compConfigJson.component?.class === ContentComponentName && !_isUndefined(value)) {
        elemEntry.compConfigJson.component.config = {
          ...(elemEntry.compConfigJson.component.config ?? {}),
          content: value,
        } as typeof elemEntry.compConfigJson.component.config;
      }
    }
    if (elemEntry.compConfigJson?.layout) {
      elemEntry.compConfigJson.layout.name = `${baseName}-layout-${localUniqueId}`;
    }

    // Create new form field.
    const model = this.formService.createFormFieldModelInstance(
      elemEntry,
      this.getFormComponent.enabledValidationGroups,
      this.getFormComponent.validationGroups
    );
    if (model !== null) {
      if (!_isUndefined(value)) {
        model.initValue = value;
        if (model.formControl && !('controls' in model.formControl)) {
          model.formControl.setValue(value as never, options);
        }
      }
      elemEntry.model = model;
    }

    // Note that the repeatable elementTemplate does not have a 'name' property.
    // This means that the array elements do not have to have a 'top-level key', like most other components.
    // This is done to enable the array to be strings or numbers (using e.g. input component), as well as objects (using e.g. group component).
    return {
      defEntry: elemEntry,
      wrapperRef: null,
      localUniqueId: localUniqueId,
      value: value,
    };
  }

  protected async createElement(
    elemEntry: RepeatableElementEntry,
    options?: RepeatableSetValueOptions,
    applyModelChange: ModelChange = change => change()
  ) {
    const elemFieldEntry = elemEntry.defEntry;
    this.inheritReadonly([elemFieldEntry]);
    // Pushing early so rebuilding the lineage paths will be accurate
    this.compDefMapEntries.push(elemEntry);
    this.updateCanRemoveFlags();
    // The element needs its lineage paths to initialise, but the definition change is published
    // afterwards so the query source includes the element's nested components.
    this.rebuildLineagePaths({ ...options, emitEvent: false });
    // Create a new component for the repeatable element
    const wrapperRef = this.repeatableContainer.createComponent(FormBaseWrapperComponent<unknown>);
    elemEntry.wrapperRef = wrapperRef;
    if (elemEntry.staged) wrapperRef.location.nativeElement.setAttribute('inert', '');
    // TODO: how to know when to apply defaultComponentConfig or not?
    // componentRef.instance.defaultComponentConfig = this.newElementFormConfig?.defaultComponentConfig;
    const compInstance = await wrapperRef.instance.initWrapperComponent(elemFieldEntry);
    if (options?.isCurrent?.() === false && !elemEntry.staged) {
      wrapperRef.destroy();
      const index = this.compDefMapEntries.indexOf(elemEntry);
      if (index !== -1) this.compDefMapEntries.splice(index, 1);
      this.updateCanRemoveFlags();
      this.rebuildLineagePaths({ ...options, emitEvent: false });
      return;
    }
    if (!elemEntry.staged) this.publishDefinitionChange(options);
    const layoutInstance = elemFieldEntry.layout as RepeatableElementLayoutComponent<Array<unknown>> | undefined;
    if (!layoutInstance) {
      this.loggerService.warn(`${this.logName}: repeatable element layout was not initialised for`, elemFieldEntry);
      return wrapperRef;
    }
    // Rows locked at runtime disable the control, not the config, so include read-only state.
    layoutInstance.parentDisabled = () => this.rowsDisabled || this.isReadonly || !this.rowControlsAligned;
    layoutInstance.canChangeRows = () => this.canChangeRows;
    layoutInstance.removeFn = this.removeElementFn(elemEntry);
    layoutInstance.moveUpFn = this.moveElementFn(elemEntry, -1);
    layoutInstance.moveDownFn = this.moveElementFn(elemEntry, 1);
    layoutInstance.canRemove =
      !this.componentDefinition?.config?.readonly &&
      (this.shouldKeepAtLeastOneRow() ? this.compDefMapEntries.length > 1 : this.compDefMapEntries.length > 0);
    elemEntry.layoutInstance = layoutInstance;
    this.updateCanSortFlags();
    // Imported rows stay outside the form until the replacement commits.
    if (elemEntry.staged) return wrapperRef;
    if (this.model?.formControl && compInstance?.model) {
      applyModelChange(() => this.insertRowControl(elemEntry, options));
    } else {
      this.loggerService.warn(
        `${this.logName}: model or formControl is not defined, not adding the element's form control to the 'this.formControl'. If any data is missing, this is why.`
      );
    }
    return wrapperRef;
  }

  private insertRowControl(entry: RepeatableElementEntry, options?: RepeatableSetValueOptions): void {
    const model = this.model;
    const array = model?.formControl;
    if (!model || !array) return;
    // Initialization can finish out of order. Insert before the next row already in the array.
    const displayIndex = this.compDefMapEntries.lastIndexOf(entry);
    const following = this.compDefMapEntries.slice(displayIndex + 1).find(candidate => {
      const control = candidate.defEntry.model?.formControl;
      return control && array.controls.includes(control);
    });
    const control = following?.defEntry.model?.formControl;
    model.addElement(entry.defEntry.model, options, control ? array.controls.indexOf(control) : array.length);
    this.rowStructureVersion.update(version => version + 1);
  }

  public removeElementFn(elemEntry: RepeatableElementEntry, options?: RepeatableSetValueOptions, markFormDirty = true) {
    const that = this;
    return function () {
      if (markFormDirty && (that.isReadonly || that.isDisabled)) return;
      that.loggerService.debug(`${that.logName}: removeElement called: `, elemEntry.localUniqueId);
      that.loggerService.debug(
        `${that.logName}: removeElement called, matching elemEntry:`,
        that.compDefMapEntries.find(i => i === elemEntry)
      );
      const defIdx = that.compDefMapEntries.findIndex(entry => entry.localUniqueId === elemEntry.localUniqueId);
      if (defIdx === -1) {
        that.loggerService.warn(
          `${that.logName}: removeElement called, but no tracked element found with localUniqueId. Falling back to model removal.`,
          elemEntry.localUniqueId
        );
        try {
          elemEntry.wrapperRef?.destroy();
          that.model?.removeElement(elemEntry.defEntry?.model, options);
          if (markFormDirty && that.shouldEmitComponentEvents(options)) {
            that.requestFormDirty('repeatable.element.removed');
          }
          that.updateCanRemoveFlags();
          that.updateCanSortFlags();
          that.rebuildLineagePaths(options);
        } catch (error) {
          that.loggerService.warn(`${that.logName}: fallback removeElement failed`, error);
        }
        return;
      }
      that.compDefMapEntries.splice(defIdx, 1);
      const row = elemEntry.defEntry.model?.formControl;
      elemEntry.wrapperRef?.destroy();
      if (!options?.replaceImportedRows || (row && that.model?.formControl?.controls.includes(row))) {
        that.model?.removeElement(elemEntry.defEntry.model, options);
      }
      if (markFormDirty && that.shouldEmitComponentEvents(options)) {
        that.requestFormDirty('repeatable.element.removed');
      }
      that.updateCanRemoveFlags();
      that.updateCanSortFlags();
      that.rebuildLineagePaths(options);
    };
  }

  public moveElementFn(elemEntry: RepeatableElementEntry, delta: -1 | 1, options?: RepeatableSetValueOptions) {
    const that = this;
    return function () {
      if (!that.canSort || that.rowsDisabled || that.isReadonly || !that.rowControlsAligned) {
        return;
      }
      const fromIndex = that.compDefMapEntries.findIndex(entry => entry.localUniqueId === elemEntry.localUniqueId);
      const toIndex = fromIndex + delta;
      if (fromIndex === -1 || toIndex < 0 || toIndex >= that.compDefMapEntries.length) {
        return;
      }

      that.compDefMapEntries.splice(fromIndex, 1);
      that.compDefMapEntries.splice(toIndex, 0, elemEntry);
      if (elemEntry.wrapperRef) {
        that.repeatableContainer.move(elemEntry.wrapperRef.hostView, toIndex);
      }
      that.model?.moveElement(fromIndex, toIndex, options);
      if (that.shouldEmitComponentEvents(options)) {
        that.requestFormDirty('repeatable.element.moved');
      }
      that.updateCanSortFlags();
      that.rebuildLineagePaths(options);
    };
  }

  protected shouldEmitComponentEvents(options?: RepeatableSetValueOptions): boolean {
    return options?.emitEvent !== false;
  }

  protected requestFormDirty(reason: string) {
    this.eventBus.publish(
      createFormStatusDirtyRequestEvent({
        fieldId: this.formFieldConfigName() || undefined,
        sourceId: this.formFieldConfigName() || undefined,
        reason,
      })
    );
  }

  protected updateCanRemoveFlags() {
    const canRemove =
      !this.componentDefinition?.config?.readonly &&
      (this.shouldKeepAtLeastOneRow() ? this.compDefMapEntries.length > 1 : this.compDefMapEntries.length > 0);
    for (const entry of this.compDefMapEntries) {
      if (entry.layoutInstance) {
        entry.layoutInstance.canRemove = canRemove;
      }
    }
  }

  protected updateCanSortFlags() {
    for (const [index, entry] of this.compDefMapEntries.entries()) {
      if (entry.layoutInstance) {
        entry.layoutInstance.canSort = this.canSort && !this.componentDefinition?.config?.readonly;
        entry.layoutInstance.canMoveUp = this.canSort && index > 0;
        entry.layoutInstance.canMoveDown = this.canSort && index < this.compDefMapEntries.length - 1;
      }
    }
  }
}

export class RepeatableComponentModel extends FormFieldModel<Array<unknown>> {
  protected override logName = RepeatableModelName;
  public override formControl?: RepeatableFormArray;
  private disabledBeforeParent = new WeakSet<AbstractControl>();
  private readonly rowModels = new WeakMap<AbstractControl, FormFieldModel<unknown>>();

  private *rowControls(controls: AbstractControl[]): Iterable<AbstractControl> {
    for (const control of controls) {
      yield control;
      if (control instanceof FormArray || control instanceof FormGroup) {
        yield* this.rowControls(Object.values(control.controls));
      }
    }
  }

  private rememberDisabled(controls: AbstractControl[]): void {
    for (const control of this.rowControls(controls)) {
      if (control.disabled) this.disabledBeforeParent.add(control);
    }
  }

  private remainsDisabled(control: AbstractControl): boolean {
    return (
      this.rowModels.get(control)?.fieldConfig.config?.disabled === true ||
      (control.disabled && this.disabledBeforeParent.has(control))
    );
  }

  public isRowDisabled(row: AbstractControl): boolean {
    return this.fieldConfig.config?.disabled ? this.remainsDisabled(row) : row.disabled;
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    const config = (this.fieldConfig.config ??= {});
    const array = this.formControl;
    // A layout can disable the control without changing the model configuration.
    if (disabled === (config.disabled === true) && disabled === (array?.disabled ?? false)) return;
    config.disabled = disabled;
    if (!array) return;

    if (disabled) {
      this.rememberDisabled(array.controls);
      array.disable(opts);
      return;
    }

    const descendants = Array.from(this.rowControls(array.controls));
    const toRestore = descendants.filter(control => this.remainsDisabled(control));
    this.disabledBeforeParent = new WeakSet();
    array.enable({ ...opts, onlySelf: true, emitEvent: false });
    for (const control of toRestore) {
      if (control.enabled) control.disable({ emitEvent: false });
    }
    // Display controls such as typeahead subscribe to their own model status.
    // Publish the final enabled state after restoring independently disabled rows.
    if (opts?.emitEvent !== false) {
      for (const control of descendants) {
        if (control.enabled) control.updateValueAndValidity({ onlySelf: true });
      }
    }
    array.updateValueAndValidity(opts);
  }

  protected override postCreateGetInitValue(): Array<unknown> | undefined {
    // Store the init value. Use an empty array if the value is not set.
    return this.fieldConfig.config?.value ?? [];
  }

  protected override postCreateGetFormControl(): RepeatableFormArray {
    // not setting value yet, this will be done in the component for lazy init
    const modelElems: AbstractControl[] = [];
    const formControl = new RepeatableFormArray(modelElems);
    return formControl;
  }

  public addElement(targetModel?: FormFieldModel<unknown>, options?: RepeatableSetValueOptions, index?: number) {
    const control = targetModel?.getFormControl();
    if (this.formControl && control && targetModel) {
      this.rowModels.set(control, targetModel);
      if (this.fieldConfig.config?.disabled) {
        this.rememberDisabled([control]);
        withWriteOptions(options, () => control.disable({ emitEvent: false, onlySelf: true }));
      }
      if (index === undefined || index === this.formControl.length) {
        this.formControl.push(control, options);
      } else {
        this.formControl.insert(index, control, options);
      }
    } else {
      throw new Error(`${this.logName}: formControl or targetModel are not valid. Cannot add element.`);
    }
  }

  public removeElement(targetModel?: FormFieldModel<unknown>, options?: RepeatableSetValueOptions): void {
    if (this.formControl && this.formControl instanceof FormArray) {
      const modelIdx = this.formControl?.controls.findIndex(
        (control: unknown) => control === targetModel?.getFormControl()
      );
      if (modelIdx === -1 || modelIdx === undefined) {
        throw new Error(`${this.logName}: model not found in formControl.`);
      }
      this.formControl.removeAt(modelIdx, options);
    } else {
      throw new Error(`${this.logName}: formControl is not a FormArray. Cannot remove element.`);
    }
  }

  public moveElement(fromIndex: number, toIndex: number, options?: RepeatableSetValueOptions): void {
    if (this.formControl && this.formControl instanceof FormArray) {
      const control = this.formControl.at(fromIndex);
      if (!control) {
        throw new Error(`${this.logName}: model not found in formControl.`);
      }
      this.formControl.removeAt(fromIndex, { ...options, emitEvent: false });
      this.formControl.insert(toIndex, control, { ...options, emitEvent: false });
      this.formControl.updateValueAndValidity(options);
    } else {
      throw new Error(`${this.logName}: formControl is not a FormArray. Cannot move element.`);
    }
  }
}

/**
 * Used to store the information about a repeatable element in the form, including its model, component, and layout, and other information needed to add or remove it from the form dynamically.
 */
export interface RepeatableElementEntry {
  staged?: boolean;
  defEntry: FormFieldCompMapEntry;
  wrapperRef: ComponentRef<FormBaseWrapperComponent<unknown>> | null | undefined;
  /**
   * A convenience for accessing 'defEntry.layout' as the 'RepeatableElementLayoutComponent' type.
   */
  layoutInstance?: RepeatableElementLayoutComponent<unknown>;
  // The unique ID of the repeatable element, used to identify it in the form. This is not meant to be persisted in the database, but rather to be used for dynamic operations in the form.
  localUniqueId?: string;
  // The value of the element. Unfortunately, in the group compoment, the structure of the data model is not known until after the component is initialised, so we store the value here to set afterwards.
  value: unknown;
}

@Component({
  selector: 'redbox-form-repeatable-component-layout',
  template: `
    <div class="rb-form-repeatable-item" [class.rb-form-repeatable-item--inline-fields]="isInlineLayout">
      <div class="rb-form-repeatable-item__content">
        <ng-container #componentContainer></ng-container>
      </div>
      @if (isVisible && canChangeRows() && (canRemove || (canSort && (canMoveUp || canMoveDown)))) {
        <div class="rb-form-repeatable-item__actions">
          @if (canSort && (canMoveUp || canMoveDown)) {
            <div class="rb-form-repeatable-item__sort btn-group-vertical">
              <button
                type="button"
                class="rb-form-repeatable-item__move-up btn btn-outline-secondary"
                (click)="clickedMoveUp()"
                [attr.aria-label]="'move-up-button-label' | i18next"
                [attr.title]="'move-up-button-label' | i18next"
                [disabled]="actionsDisabled || !canMoveUp"
              >
                <span class="fa fa-arrow-up" aria-hidden="true"></span>
              </button>
              <button
                type="button"
                class="rb-form-repeatable-item__move-down btn btn-outline-secondary"
                (click)="clickedMoveDown()"
                [attr.aria-label]="'move-down-button-label' | i18next"
                [attr.title]="'move-down-button-label' | i18next"
                [disabled]="actionsDisabled || !canMoveDown"
              >
                <span class="fa fa-arrow-down" aria-hidden="true"></span>
              </button>
            </div>
          }
          @if (canRemove) {
            <button
              type="button"
              class="rb-form-repeatable-item__remove btn btn-danger"
              (click)="clickedRemove()"
              [attr.aria-label]="'remove-button-label' | i18next"
              [attr.title]="'remove-button-label' | i18next"
              [disabled]="actionsDisabled"
            >
              <span class="fa fa-minus-circle" aria-hidden="true"></span>
            </button>
          }
        </div>
      }
    </div>
    <ng-template #afterComponentTemplate>
      @if (isVisible && formComponent.editMode()) {
        <redbox-field-error-summary
          [errors]="visibleValidationErrors ?? []"
          [fieldName]="componentName"
          [errorId]="layoutErrorId"
        ></redbox-field-error-summary>
      }
    </ng-template>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RepeatableElementLayoutComponent<ValueType> extends DefaultLayoutComponent<ValueType> {
  protected override logName = RepeatableElementLayoutName;
  public canChangeRows = () => true;
  public parentDisabled = () => false;
  public removeFn?: () => void;
  public moveUpFn?: () => void;
  public moveDownFn?: () => void;
  private readonly canRemoveState = signal(false);
  public get canRemove(): boolean {
    return this.canRemoveState();
  }
  public set canRemove(value: boolean) {
    this.canRemoveState.set(value);
  }
  private readonly canSortState = signal(false);
  public get canSort(): boolean {
    return this.canSortState();
  }
  public set canSort(value: boolean) {
    this.canSortState.set(value);
  }
  private readonly canMoveUpState = signal(false);
  public get canMoveUp(): boolean {
    return this.canMoveUpState();
  }
  public set canMoveUp(value: boolean) {
    this.canMoveUpState.set(value);
  }
  private readonly canMoveDownState = signal(false);
  public get canMoveDown(): boolean {
    return this.canMoveDownState();
  }
  public set canMoveDown(value: boolean) {
    this.canMoveDownState.set(value);
  }

  protected get actionsDisabled(): boolean {
    return this.isDisabled || this.parentDisabled();
  }

  protected get isInlineLayout(): boolean {
    const hostCssClasses = this.formFieldCompMapEntry?.compConfigJson?.component?.config?.hostCssClasses;
    if (typeof hostCssClasses !== 'string') {
      return false;
    }
    const hostCssClassList = hostCssClasses.split(/\s+/);
    return (
      hostCssClassList.includes('rb-form-contributor-inline') || hostCssClassList.includes('rb-form-inline-fields')
    );
  }

  protected clickedRemove() {
    if (this.actionsDisabled || !this.canChangeRows()) return;
    this.removeFn?.call(this);
  }

  protected clickedMoveUp() {
    if (this.actionsDisabled || !this.canChangeRows()) return;
    this.moveUpFn?.call(this);
  }

  protected clickedMoveDown() {
    if (this.actionsDisabled || !this.canChangeRows()) return;
    this.moveDownFn?.call(this);
  }
}
