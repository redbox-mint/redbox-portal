import { Component, Input, inject, ChangeDetectionStrategy } from '@angular/core';
import {
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  ModifyOptions,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import {
  PublishDataLocationModelValueType,
  PublishDataLocationSelectorComponentName,
  PublishDataLocationSelectorFieldComponentConfig,
  PublishDataLocationSelectorFieldComponentConfigOutline,
  PublishDataLocationSelectorModelName,
  PublishDataLocationSelectionCriterion,
  PublishDataLocationValueType,
} from '@researchdatabox/sails-ng-common';
import { FormComponent } from '../form.component';

type SelectionSummaryParams = { selected: number; total: number };

export class PublishDataLocationSelectorModel extends FormFieldModel<PublishDataLocationModelValueType> {
  protected override logName = PublishDataLocationSelectorModelName;
}

@Component({
  selector: 'redbox-publish-data-location-selector',
  templateUrl: './publish-data-location-selector.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class PublishDataLocationSelectorComponent extends FormFieldBaseComponent<PublishDataLocationModelValueType> {
  protected override logName = PublishDataLocationSelectorComponentName;

  @Input() public override model?: PublishDataLocationSelectorModel;

  public editNotesButtonText = '@form-data-location-edit';
  public editNotesTitle = '@form-data-location-edit-title';
  public cancelEditNotesButtonText = '@cancel-button';
  public applyEditNotesButtonText = '@form-data-location-apply';
  public editNotesCssClasses = 'form-control';
  public typeHeader = '@form-data-location-type';
  public locationHeader = '@form-file-upload-location';
  public notesHeader = '@form-file-upload-notes';
  public iscHeader = '@form-data-location-isc';
  public iscEnabled = false;
  public notesEnabled = true;
  public metadataOnlyTitle = '@form-publish-data-location-no-selection-title';
  public metadataOnlyBody = '@form-publish-data-location-no-selection-body';
  public noLocationsAvailableTitle = '@form-publish-data-location-none-title';
  public noLocationsAvailableBody = '';
  public selectionSummaryTemplate = '@form-publish-data-location-selection-summary';
  public publicCheck = 'public';
  public selectionCriteria: PublishDataLocationSelectionCriterion[] = [{ isc: 'public', type: 'attachment' }];
  public dataTypeLookup: Record<string, string> = {
    url: '@form-data-location-type-url',
    physical: '@form-data-location-type-physical',
    file: '@form-data-location-type-file',
    attachment: '@form-data-location-type-attachment',
  };
  public editingNotesIndex = -1;
  public editingNotesValue = '';

  private readonly translationService = inject(TranslationService);

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    const cfg =
      (this.componentDefinition?.config as PublishDataLocationSelectorFieldComponentConfigOutline) ??
      new PublishDataLocationSelectorFieldComponentConfig();
    const cfgRecord = cfg as PublishDataLocationSelectorFieldComponentConfigOutline & Record<string, unknown>;
    this.editNotesButtonText = String(cfg.editNotesButtonText ?? '@form-data-location-edit');
    this.editNotesTitle = String(cfg.editNotesTitle ?? '@form-data-location-edit-title');
    this.cancelEditNotesButtonText = String(cfg.cancelEditNotesButtonText ?? '@cancel-button');
    this.applyEditNotesButtonText = String(cfg.applyEditNotesButtonText ?? '@form-data-location-apply');
    this.editNotesCssClasses = String(cfg.editNotesCssClasses ?? 'form-control');
    this.typeHeader = String(cfg.typeHeader ?? '@form-data-location-type');
    this.locationHeader = String(cfg.locationHeader ?? '@form-file-upload-location');
    this.notesHeader = String(cfg.notesHeader ?? '@form-file-upload-notes');
    this.iscHeader = String(cfg.iscHeader ?? '@form-data-location-isc');
    this.iscEnabled = cfg.iscEnabled === true;
    this.notesEnabled = cfg.notesEnabled !== false;
    this.metadataOnlyTitle = String(cfg.metadataOnlyTitle ?? '@form-publish-data-location-no-selection-title');
    this.metadataOnlyBody = String(cfg.metadataOnlyBody ?? '@form-publish-data-location-no-selection-body');
    this.noLocationsAvailableTitle = String(cfg.noLocationsAvailableTitle ?? '@form-publish-data-location-none-title');
    this.noLocationsAvailableBody = String(cfg.noLocationsAvailableBody ?? '');
    this.selectionSummaryTemplate = String(
      cfg.selectionSummaryTemplate ?? '@form-publish-data-location-selection-summary'
    );
    this.publicCheck = String(cfg.publicCheck ?? 'public');
    this.selectionCriteria =
      Array.isArray(cfg.selectionCriteria) && cfg.selectionCriteria.length > 0
        ? cfg.selectionCriteria.map(criterion =>
            Object.fromEntries(Object.entries(criterion ?? {}).map(([key, value]) => [String(key), String(value)]))
          )
        : [{ isc: 'public', type: 'attachment' }];
    this.dataTypeLookup =
      cfgRecord['dataTypeLookup'] && typeof cfgRecord['dataTypeLookup'] === 'object'
        ? { ...this.dataTypeLookup, ...(cfgRecord['dataTypeLookup'] as Record<string, string>) }
        : this.dataTypeLookup;
  }

  public get dataLocations(): PublishDataLocationValueType[] {
    return this.normalizeDataLocations(this.formControl.value ?? this.model?.getValue());
  }

  public get selectedCount(): number {
    return this.dataLocations.filter(dataLocation => dataLocation.selected === true).length;
  }

  public get totalCount(): number {
    return this.dataLocations.length;
  }

  public get hasNoLocations(): boolean {
    return this.totalCount === 0;
  }

  public get hasAnySelection(): boolean {
    return this.selectedCount > 0;
  }

  public selectAllLocations(checked: boolean): void {
    if (this.isDisabled || this.isReadonly) {
      return;
    }
    const updated = this.dataLocations.map(dataLocation => {
      if (this.iscEnabled) {
        return this.canBeSelected(dataLocation) ? { ...dataLocation, selected: checked } : dataLocation;
      }
      return { ...dataLocation, selected: checked };
    });
    this.updateValue(updated);
  }

  public toggleLocationSelection(index: number, checked: boolean): void {
    if (this.isDisabled || this.isReadonly) {
      return;
    }
    const current = this.dataLocations[index];
    if (!current || !this.canBeSelected(current)) {
      return;
    }
    const updated = [...this.dataLocations];
    updated[index] = { ...current, selected: checked };
    this.updateValue(updated);
  }

  public canBeSelected(dataLocation: PublishDataLocationValueType): boolean {
    if (!this.iscEnabled) {
      return true;
    }
    const locationRecord = dataLocation as unknown as Record<string, unknown>;
    return this.selectionCriteria.some(criterion =>
      Object.entries(criterion).every(([key, value]) => String(locationRecord[key] ?? '') === value)
    );
  }

  public shouldShowMetadataOnlyBanner(): boolean {
    return this.totalCount > 0 && !this.hasAnySelection;
  }

  public shouldShowEmptyBanner(): boolean {
    return this.totalCount === 0;
  }

  public getSelectionSummary(): string {
    const translated = String(
      this.translationService.t(this.selectionSummaryTemplate, this.getSelectionSummaryParams())
    );
    if (translated === this.selectionSummaryTemplate || translated.trim() === '') {
      return this.selectionSummaryTemplate
        .replaceAll('{{selected}}', String(this.selectedCount))
        .replaceAll('{{total}}', String(this.totalCount));
    }
    return translated;
  }

  private getSelectionSummaryParams(): SelectionSummaryParams {
    return {
      selected: this.selectedCount,
      total: this.totalCount,
    };
  }

  public prepareForCreate(): string | undefined {
    const editedLocation = this.dataLocations[this.editingNotesIndex];
    if (
      editedLocation &&
      this.optionalString(this.editingNotesValue) !== this.optionalString(editedLocation.notes ?? '')
    ) {
      return 'Use Apply or Cancel to finish editing the data location notes before creating the record.';
    }
    return undefined;
  }

  public startEditNotes(index: number): void {
    const item = this.dataLocations[index];
    if (!item) {
      return;
    }
    this.editingNotesIndex = index;
    this.editingNotesValue = String(item.notes ?? '');
  }

  public cancelEditNotes(): void {
    this.editingNotesIndex = -1;
    this.editingNotesValue = '';
  }

  public applyEditNotes(): void {
    if (this.editingNotesIndex < 0) {
      return;
    }
    const current = this.dataLocations[this.editingNotesIndex];
    if (!current) {
      this.cancelEditNotes();
      return;
    }
    const updated = [...this.dataLocations];
    updated[this.editingNotesIndex] = {
      ...current,
      notes: this.optionalString(this.editingNotesValue),
    };
    this.updateValue(updated);
    this.cancelEditNotes();
  }

  public getLocationTypeLabel(item: PublishDataLocationValueType): string {
    const label = this.dataTypeLookup[String(item?.type ?? '')] ?? String(item?.type ?? '');
    return String(this.translationService.t(label));
  }

  public getLocationDisplayText(item: PublishDataLocationValueType): string {
    if (item.type === 'attachment') {
      return String(item.name ?? item.fileId ?? item.location ?? '');
    }
    return String(item.location ?? '');
  }

  public getLocationHref(item: PublishDataLocationValueType): string {
    if (item.type === 'url') {
      return String(item.location ?? '');
    }
    if (item.type === 'attachment') {
      const location = String(item.location ?? '').trim();
      if (!location) {
        return '';
      }
      if (/^https?:\/\//i.test(location)) {
        return location;
      }
      const base = String(this.getFormComponent.recordService.brandingAndPortalUrl ?? '').trim();
      if (base) {
        return `${base}${location.startsWith('/') ? '' : '/'}${location}`;
      }
      return `${window.location.origin}${location.startsWith('/') ? '' : '/'}${location}`;
    }
    return '';
  }

  public isLinkLocation(item: PublishDataLocationValueType): boolean {
    if (item.type === 'attachment') {
      return !item.pending;
    }
    return item.type === 'url';
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    super.setDisabled(disabled, opts);
    this.formFieldCompMapEntries.forEach(entry =>
      entry.component?.setDisabled(disabled, { emitEvent: false, onlySelf: true })
    );
  }

  private updateValue(nextValue: PublishDataLocationValueType[]): void {
    this.formControl.setValue(nextValue);
    this.formControl.markAsDirty();
    this.formControl.markAsTouched();
  }

  private optionalString(value: string): string | undefined {
    const trimmed = String(value ?? '').trim();
    return trimmed ? trimmed : undefined;
  }

  private normalizeDataLocations(value: unknown): PublishDataLocationValueType[] {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map(item => {
        const typedItem = item as unknown as PublishDataLocationValueType;
        return {
          ...typedItem,
          selected: item['selected'] === true,
        };
      });
  }
}
