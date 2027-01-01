import {
  Component,
  DoCheck,
  ViewChild,
  DestroyRef,
  inject,
  Input,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormResetEvent } from '@angular/forms';
import {
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  HandlebarsTemplateService,
  ModifyOptions,
} from '@researchdatabox/portal-ng-common';
import {
  typeaheadCanStoreFreeText,
  typeaheadLabelMapping,
  typeaheadObjectFields,
  typeaheadMinChars,
  typeaheadMaxResults,
  normalizeStaticTypeaheadOption,
  typeaheadSelectedObject,
  typeaheadStoredField,
  typeaheadValueMapping,
  DynamicScriptResponse,
  handlebarsTemplate,
  HistoricalVocabMode,
  NamedQueryLookupResult,
  TypeaheadInputComponentName,
  TypeaheadInputDefaultNoResultsMessageKey,
  TypeaheadInputFieldComponentConfig,
  TypeaheadInputModelOptionValue,
  TypeaheadInputModelName,
  TypeaheadInputModelValueType,
  TypeaheadOption,
  TypeaheadSourceType,
  TypeaheadValueMode,
} from '@researchdatabox/sails-ng-common';
import { TypeaheadDirective, TypeaheadMatch } from 'ngx-bootstrap/typeahead';
import { defer, from, Observable } from 'rxjs';
import { set, toPath } from 'lodash-es';
import { FormComponent } from '../form.component';
import { TypeaheadDataService, TypeaheadLookupError } from '../service/typeahead-data.service';
import { FormService } from '../form.service';

type TypeaheadStatus = 'idle' | 'loading' | 'no-results' | 'error' | 'misconfigured';

export class TypeaheadInputModel extends FormFieldModel<TypeaheadInputModelValueType> {
  protected override logName = TypeaheadInputModelName;
}

@Component({
  selector: 'redbox-typeahead-input',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <input
        type="text"
        class="form-control"
        [attr.aria-labelledby]="layoutLabelId"
        [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
        [attr.aria-required]="isRequired ? 'true' : null"
        [attr.aria-invalid]="!isValid ? 'true' : null"
        [formControl]="displayControl"
        [class.is-valid]="showValidState"
        [class.is-invalid]="showInvalidState"
        [placeholder]="placeholder | i18next"
        [title]="tooltip | i18next"
        [readonly]="isReadonly || readOnlyAfterSelectLocked"
        [attr.role]="'combobox'"
        [attr.aria-autocomplete]="'list'"
        [attr.aria-busy]="searchState === 'loading'"
        [attr.aria-describedby]="
          layoutErrorDescription ? statusElementId + ' ' + layoutErrorDescription : statusElementId
        "
        [typeahead]="suggestions$"
        [typeaheadAsync]="true"
        [typeaheadMinLength]="minChars"
        [typeaheadWaitMs]="debounceMs"
        [typeaheadOptionsLimit]="displayLimit"
        [typeaheadOptionField]="'label'"
        [typeaheadSingleWords]="false"
        [dropup]="false"
        [adaptivePosition]="true"
        [typeaheadScrollable]="true"
        (typeaheadOnShown)="onDropdownShown()"
        (typeaheadOnHidden)="onDropdownHidden()"
        (typeaheadOnPreview)="onHighlight($event)"
        (typeaheadOnSelect)="onSelect($event)"
        (blur)="onBlur()"
      />
      <div class="small mt-1 text-muted" [id]="statusElementId" aria-live="polite">
        @if (usesPreviewLookup) {
          {{ 'form-preview-sample-results' | i18next }}
        }
        @if (searchState === 'loading') {
          {{ '@form-typeahead-searching' | i18next }}
        }
        @if (searchState === 'no-results') {
          {{ noResultsMessageKey | i18next }}
        }
        @if (searchState === 'error') {
          {{ statusMessage || '@form-typeahead-lookup-failed' | i18next }}
        }
        @if (searchState === 'idle' && hasNextPage) {
          {{ '@form-typeahead-refine-search' | i18next }}
        }
        @if (searchState === 'misconfigured') {
          @if (statusMessage === '@form-typeahead-no-lookup-service') {
            {{
              statusMessage
                | i18next: { defaultValue: 'Suggestions are unavailable because this field has no lookup service.' }
            }}
          } @else {
            {{ statusMessage || '@form-typeahead-misconfigured' | i18next }}
          }
        }
      </div>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  styles: [
    `
      ::ng-deep typeahead-container.dropdown-menu {
        display: block !important;
        z-index: 5000;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TypeaheadInputComponent extends FormFieldBaseComponent<TypeaheadInputModelValueType> implements DoCheck {
  protected override logName = TypeaheadInputComponentName;

  public tooltip = '';
  public placeholder = '';
  @ViewChild(TypeaheadDirective) private typeahead?: TypeaheadDirective;

  public minChars = 2;
  public debounceMs = 250;
  public maxResults = 25;
  public allowFreeText = true;
  private readonly searchStateValue = signal<TypeaheadStatus>('idle');
  public get searchState(): TypeaheadStatus {
    return this.searchStateValue();
  }
  public set searchState(value: TypeaheadStatus) {
    this.searchStateValue.set(value);
  }
  public hasNextPage = false;
  public statusMessage = '';
  public statusElementId = 'typeahead-status';
  public noResultsMessageKey: string = TypeaheadInputDefaultNoResultsMessageKey;
  public isOpen = false;
  public readOnlyAfterSelectLocked = false;

  protected sourceType: TypeaheadSourceType = 'static';
  private queryId = '';
  private serviceId = '';
  private vocabRef = '';
  private provider = '';
  private resultArrayProperty = '';
  private labelField = 'label';
  private valueField = 'value';
  private valueMode: TypeaheadValueMode = 'value';
  private storeFreeTextAsString = false;
  private optionObjectFields: Record<string, string> = {};
  private storedOptionObjectFields = new Set<string>();
  private cacheResults = true;
  private historicalVocabMode: HistoricalVocabMode = 'hide';
  private hasHistoricalOrUnknownModelValue = false;
  private staticOptions: TypeaheadOption[] = [];
  private cache = new Map<string, TypeaheadOption[]>();
  // Promise-backed lookups continue after input changes, blur, or selection.
  // Incrementing this identifier prevents late results from restoring stale feedback.
  private lookupRequestId = 0;
  private programmaticDisplayUpdate = false;
  private lastConfirmedDisplayValue = '';
  private modelSubscriptionInitialised = false;
  private modelDisabledSubscriptionInitialised = false;
  private modelWriteInProgress = false;
  private lastSyncedModelValue: TypeaheadInputModelValueType | undefined;
  private labelTemplate = '';
  private labelTemplatePath: (string | number)[] = [];
  private compiledItems?: DynamicScriptResponse;
  private readonly destroyRef = inject(DestroyRef);
  private readonly handlebarsTemplateService = inject(HandlebarsTemplateService);
  protected readonly formService = inject(FormService);
  private readonly typeaheadDataService = inject(TypeaheadDataService);

  public readonly displayControl = new FormControl<string>('');
  // undefined means hydration, not an interaction. null is an explicit clear,
  // including a clear before the producer's first render or after manual autofill.
  public readonly selectedItem = signal<TypeaheadOption | null | undefined>(undefined, { equal: () => false });
  public readonly suggestions$: Observable<TypeaheadOption[]> = defer(() =>
    from(this.lookup(String(this.displayControl.value ?? '')))
  );

  @Input() public override model?: TypeaheadInputModel;

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    this.statusElementId = `${this.name ?? 'typeahead'}-status`;

    const cfg =
      (this.componentDefinition?.config as TypeaheadInputFieldComponentConfig) ??
      new TypeaheadInputFieldComponentConfig();
    this.tooltip = this.getStringProperty('tooltip');
    this.placeholder = String(cfg.placeholder ?? '');
    this.noResultsMessageKey =
      String(cfg.noResultsMessageKey ?? TypeaheadInputDefaultNoResultsMessageKey).trim() ||
      TypeaheadInputDefaultNoResultsMessageKey;
    this.sourceType = cfg.sourceType ?? 'static';
    this.queryId = String(cfg.queryId ?? '').trim();
    this.serviceId = String(cfg.serviceId ?? '').trim();
    this.vocabRef = String(cfg.vocabRef ?? '').trim();
    this.provider = String(cfg.provider ?? '').trim();
    this.resultArrayProperty = String(cfg.resultArrayProperty ?? '').trim();
    this.labelField = String(cfg.labelField ?? 'label').trim() || 'label';
    this.labelTemplate = String(cfg.labelTemplate ?? '').trim();
    this.labelTemplatePath = [
      ...(this.formFieldCompMapEntry?.lineagePaths?.formConfig ?? []),
      'component',
      'config',
      'labelTemplate',
    ];
    this.compiledItems = undefined;
    this.valueField = String(cfg.valueField ?? 'value').trim() || 'value';
    // optionObjectFields is meaningful only for valueMode: 'optionObject'; it
    // maps persisted field names to paths on the selected option/raw lookup row.
    this.optionObjectFields = typeaheadObjectFields(cfg.optionObjectFields);
    this.storedOptionObjectFields = new Set([
      ...Object.keys(this.optionObjectFields),
      ...Object.keys(cfg.optionObjectPropertyTypes ?? {}),
    ]);
    this.minChars = typeaheadMinChars(cfg.minChars);
    this.debounceMs = Number.isInteger(cfg.debounceMs) && (cfg.debounceMs ?? 0) >= 0 ? Number(cfg.debounceMs) : 250;
    this.maxResults = typeaheadMaxResults(cfg.maxResults);
    this.graphqlLookup = false;
    this.valueMode = cfg.valueMode === 'optionObject' ? 'optionObject' : 'value';
    this.storeFreeTextAsString = cfg.freeTextValueMode === 'string';
    this.allowFreeText =
      cfg.requireSelection !== true &&
      (this.storeFreeTextAsString ||
        typeaheadCanStoreFreeText(this.valueMode, this.labelField, this.optionObjectFields));
    this.cacheResults = cfg.cacheResults ?? (this.sourceType !== 'namedQuery' && this.sourceType !== 'service');
    this.historicalVocabMode = cfg.historicalVocabMode === 'disable' ? 'disable' : 'hide';
    this.hasHistoricalOrUnknownModelValue = false;
    this.readOnlyAfterSelectLocked = Boolean(cfg.readOnlyAfterSelect) && Boolean(this.model?.getValue());
    this.staticOptions = Array.isArray(cfg.staticOptions) ? cfg.staticOptions : [];

    this.applyInitialDisplayFromModel();
    this.bindModelValueSync();
    this.bindModelDisabledSync();
    this.displayControl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(value => {
      if (this.programmaticDisplayUpdate || this.isDisabled || this.isReadonly || this.readOnlyAfterSelectLocked) {
        return;
      }
      const text = String(value ?? '');
      // Selection-only typing is provisional until a match is chosen or the
      // input is cleared. Preserve the confirmed item's sibling values when an
      // unmatched edit is discarded on blur.
      if (!text.trim() || (this.allowFreeText && this.selectedItem() != null)) {
        this.selectedItem.set(null);
      }
      this.onInputTextChanged(text);
    });
  }

  protected override async initData(): Promise<void> {
    if (!this.validateConfiguration()) {
      return;
    }
    await this.prepareLabelTemplate();
  }

  public ngDoCheck(): void {
    // Silent record writes do not emit valueChanges. Reconcile before rendering,
    // including non-empty displays left over from a previous selection.
    if (this.model && !Object.is(this.model.getValue(), this.lastSyncedModelValue)) {
      void this.syncDisplayFromModel();
    }
    if (this.model) {
      this.syncDisplayControlDisabled();
    }
  }

  public onSelect(event: TypeaheadMatch): void {
    if (this.isDisabled || this.isReadonly) {
      return;
    }
    const selected = (event?.item ?? null) as TypeaheadOption | null;
    if (!selected || selected.disabled === true) {
      return;
    }
    this.lookupRequestId += 1;
    this.hasNextPage = false;
    this.isOpen = false;
    this.searchState = 'idle';
    this.statusMessage = '';
    const config = this.componentDefinition?.config as TypeaheadInputFieldComponentConfig;
    this.setDisplayValue(this.valueMode === 'value' && config?.displayValueOnSelect ? selected.value : selected.label);
    this.selectedItem.set(selected);
    this.setModelFromOption(selected);
    if (this.formControl.value == null || this.formControl.value === '') {
      this.selectedItem.set(null);
      this.setDisplayValue('');
      return;
    }
    if (this.readOnlyAfterSelectLocked || config?.readOnlyAfterSelect) {
      this.readOnlyAfterSelectLocked = true;
    }
  }

  public onBlur(): void {
    if (this.isDisabled || this.isReadonly) {
      return;
    }
    // Lookup feedback belongs to the active interaction. Clear it as focus leaves,
    // while retaining configuration errors that the form author needs to see.
    this.lookupRequestId += 1;
    this.hasNextPage = false;
    this.isOpen = false;
    if (this.searchState !== 'misconfigured') {
      this.searchState = 'idle';
      this.statusMessage = '';
    }
    const text = String(this.displayControl.value ?? '').trim();
    // Input changes already handle explicit clears. A stored value can display
    // as empty even when the user has made no edit.
    if (!text || text === this.lastConfirmedDisplayValue.trim()) {
      this.formControl.markAsTouched();
      return;
    }
    if (!this.allowFreeText) {
      this.setDisplayValue(this.lastConfirmedDisplayValue);
      this.formControl.markAsTouched();
      return;
    }
    this.setModelFromFreeText(text);
    this.lastConfirmedDisplayValue = text;
  }

  public override get isDisabled(): boolean {
    return super.isDisabled || this.model?.isDisabled || false;
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    super.setDisabled(disabled, opts);

    try {
      // Mirroring model state is not user input. Enabling an empty display control
      // otherwise emits a value change and marks the model dirty during hydration.
      if (!disabled && this.displayControl?.disabled) {
        this.displayControl?.enable({ ...opts, emitEvent: false });
      } else if (disabled && this.displayControl?.enabled) {
        this.displayControl?.disable({ ...opts, emitEvent: false });
      }
    } catch (error) {
      this.loggerService.error(
        `Could not set typeahead disabled state with value ${disabled} and opts ${JSON.stringify(opts)}.`,
        error
      );
    }
  }

  private onInputTextChanged(text: string): void {
    if (this.isDisabled || this.isReadonly || this.readOnlyAfterSelectLocked) {
      return;
    }
    this.lookupRequestId += 1;
    this.hasNextPage = false;
    this.isOpen = text.length >= this.minChars;
    if (!text.trim()) {
      if (this.searchState !== 'misconfigured') {
        this.searchState = 'idle';
        this.statusMessage = '';
      }
      this.isOpen = false;
      this.setModelValue(null);
      return;
    }
    if (text.length < this.minChars) {
      if (this.searchState !== 'misconfigured') {
        this.searchState = 'idle';
        this.statusMessage = '';
      }
      this.isOpen = false;
    }
  }

  public onHighlight(match: TypeaheadMatch | undefined): void {
    const typeahead = this.typeahead;
    // The first highlight fires before ngx-bootstrap connects its active-option listener.
    if (match && typeahead) typeahead.activeDescendant ??= typeahead.popupId + '-0';
  }

  public onDropdownShown(): void {
    this.isOpen = true;
  }

  public onDropdownHidden(): void {
    this.isOpen = false;
  }

  private graphqlLookup = false;

  public get displayLimit(): number {
    return this.graphqlLookup ? Math.min(this.maxResults, 25) : this.maxResults;
  }

  private validateConfiguration(): boolean {
    this.hasNextPage = false;
    if (
      this.sourceType === 'namedQuery' &&
      (this.componentDefinition?.config as TypeaheadInputFieldComponentConfig)?.lookupDiagnostics?.length
    ) {
      this.searchState = 'misconfigured';
      this.statusMessage = '@form-typeahead-incompatible-query';
      return false;
    }
    if (this.sourceType === 'vocabulary' && !this.vocabRef) {
      this.searchState = 'misconfigured';
      this.statusMessage = '@form-typeahead-missing-vocab-ref';
      return false;
    }
    if (this.sourceType === 'namedQuery' && !this.queryId) {
      this.searchState = 'misconfigured';
      this.statusMessage = '@form-typeahead-missing-query-id';
      return false;
    }
    if (this.sourceType === 'service' && !this.serviceId) {
      this.searchState = 'misconfigured';
      this.statusMessage = '@form-typeahead-no-lookup-service';
      return false;
    }
    if (this.sourceType === 'external' && !this.provider) {
      this.searchState = 'misconfigured';
      this.statusMessage = '@form-typeahead-missing-provider';
      return false;
    }
    if (this.sourceType === 'static' && this.staticOptions.length === 0) {
      this.searchState = 'misconfigured';
      this.statusMessage = '@form-typeahead-missing-static-options';
      return false;
    }
    this.searchState = 'idle';
    this.statusMessage = '';
    return true;
  }

  private async lookup(
    term: string,
    includeHistoricalValues = this.shouldIncludeHistoricalValues()
  ): Promise<TypeaheadOption[]> {
    const requestId = ++this.lookupRequestId;
    if (this.usesPreviewLookup) {
      this.searchState = 'idle';
      return this.previewLookupOptions().slice(0, this.maxResults);
    }
    if (!this.validateConfiguration()) {
      return [];
    }
    const trimmedTerm = term.trim();
    if ((this.sourceType === 'namedQuery' && !trimmedTerm) || trimmedTerm.length < this.minChars) {
      return [];
    }
    const cacheKey = `${this.sourceType}:${includeHistoricalValues ? 'historical' : 'current'}:${trimmedTerm}`;
    if (this.cacheResults && this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey) ?? [];
      this.searchState = cached.length > 0 ? 'idle' : 'no-results';
      return cached;
    }

    this.searchState = 'loading';
    this.statusMessage = '';
    try {
      let options: TypeaheadOption[] = [];
      let result: NamedQueryLookupResult<TypeaheadOption> | undefined;
      if (this.sourceType === 'static') {
        options = await this.typeaheadDataService.searchStatic(trimmedTerm, this.staticOptions, this.maxResults);
      } else if (this.sourceType === 'vocabulary') {
        options = await this.typeaheadDataService.searchVocabularyEntries(
          this.vocabRef,
          trimmedTerm,
          this.maxResults,
          0,
          includeHistoricalValues
        );
      } else if (this.sourceType === 'external') {
        options = await this.typeaheadDataService.searchExternal(
          this.provider,
          trimmedTerm,
          this.resultArrayProperty,
          this.labelField,
          this.valueField
        );
      } else if (this.sourceType === 'service') {
        options = await this.typeaheadDataService.searchService(this.serviceId, trimmedTerm, 0, this.maxResults);
      } else {
        result = await this.typeaheadDataService.searchNamedQueryLookup(
          this.queryId,
          trimmedTerm,
          0,
          this.maxResults,
          this.labelField,
          this.valueField
        );
      }
      if (requestId !== this.lookupRequestId) return [];
      this.graphqlLookup = result?.source === 'graphql';
      options = result?.options ?? options;
      options = this.filterHistoricalOptions(options);
      options = this.applyTemplateLabels(options);

      // Options, status and continuation all belong to this current interaction.
      this.searchState = options.length > 0 ? 'idle' : 'no-results';
      this.hasNextPage = result?.pagination?.hasNextPage === true;
      // GraphQL results are reauthorized on every search, including configs with caching enabled.
      if (this.cacheResults && result?.source !== 'graphql') this.cache.set(cacheKey, options);
      return options;
    } catch (error) {
      this.loggerService.warn(`${this.logName}: typeahead lookup failed`, error);
      if (requestId === this.lookupRequestId) {
        const misconfigured = error instanceof TypeaheadLookupError && error.misconfigured;
        this.searchState = misconfigured ? 'misconfigured' : 'error';
        this.statusMessage = misconfigured ? '@form-typeahead-incompatible-query' : '@form-typeahead-unable-to-fetch';
      }
      return [];
    }
  }

  protected get usesPreviewLookup(): boolean {
    return this.formService.isDraftPreview && this.sourceType !== 'static';
  }

  private previewLookupOptions(): TypeaheadOption[] {
    return [1, 2].map(number => {
      const label = this.formService.translate('form-preview-option-' + number);
      const sampleField = (field: string): string | number | undefined => {
        switch (toPath(field).at(-1)) {
          case 'publisher':
            return 'Example Publisher';
          case 'publicationYear':
            return 2025;
          case 'doi':
            return '10.1234/example-' + number;
          case 'email':
            return 'sample' + number + '@example.org';
          case 'orcid':
            return '0000-0002-1825-0097';
          case 'url':
            return 'https://example.org/item/' + number;
          case 'resourceType':
            return 'Dataset';
          case 'oid':
            return 'sample-record-' + number;
          default:
            return undefined;
        }
      };
      const value =
        this.sourceType === 'vocabulary'
          ? 'SAMPLE-' + number
          : this.sourceType === 'service' && this.serviceId === 'dataciteDois'
            ? '10.1234/example-' + number
            : (this.sourceType === 'external' || this.sourceType === 'namedQuery') &&
                this.valueField === this.labelField
              ? label
              : String(sampleField(this.valueField) ?? 'preview-option-' + number);
      const raw: Record<string, unknown> = {};
      for (const field of Object.values(this.optionObjectFields)) {
        if (['label', 'value', 'sourceType'].includes(field)) continue;
        const path = toPath(field);
        if (
          !path.length ||
          path.length > 12 ||
          path.some(
            part =>
              !part ||
              ['__proto__', 'constructor', 'prototype'].includes(part) ||
              (/^\d+$/.test(part) && Number(part) > 10)
          )
        )
          continue;
        const sample =
          field === this.labelField ? label : field === this.valueField ? value : (sampleField(field) ?? label);
        set(raw, path, sample);
      }
      return { label, value, sourceType: this.sourceType, raw };
    });
  }

  private applyInitialDisplayFromModel(): void {
    const value = this.model?.getValue();
    this.lastSyncedModelValue = value;
    if (this.valueMode === 'optionObject' && this.isOptionObjectValue(value)) {
      this.setHistoricalLookupState(this.isStoredHistoricalVocabularyValue(value));
      this.setDisplayValue(this.getOptionObjectLabel(value));
      return;
    }
    if (typeof value === 'string') {
      this.setHistoricalLookupState(this.sourceType === 'vocabulary' && value.trim().length > 0);
      const previewOption =
        this.usesPreviewLookup && this.previewLookupOptions().find(option => option.value === value);
      const label = this.sourceType === 'static' && value.trim() && this.fixedChoiceLabel(value);
      this.setDisplayValue(previewOption ? previewOption.label : label || value);
      return;
    }
    this.setHistoricalLookupState(false);
    this.setDisplayValue('');
  }

  private fixedChoiceLabel(value: string): string | undefined {
    const selected = this.selectedItem();
    if (selected?.value === value) return selected.label;
    const configured = this.staticOptions.find(option => String(option?.value ?? '') === value);
    return configured && this.applyTemplateLabels([normalizeStaticTypeaheadOption(configured)])[0].label;
  }

  private bindModelValueSync(): void {
    if (this.modelSubscriptionInitialised || !this.formControl) {
      return;
    }
    this.modelSubscriptionInitialised = true;
    // Silent record replacements still invoke model-to-view callbacks.
    this.formControl.registerOnChange(() => {
      if (!this.destroyRef.destroyed && !this.modelWriteInProgress) void this.syncDisplayFromModel();
    });
    this.formControl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(value => {
      if (!this.modelWriteInProgress && !Object.is(value, this.lastSyncedModelValue)) {
        void this.syncDisplayFromModel();
      }
    });
    this.formControl.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if (event instanceof FormResetEvent) {
        void this.syncDisplayFromModel();
      }
    });
  }

  /**
   * Keep the display control's disabled state in step with the model control.
   *
   * setDisabled() only runs when something explicitly toggles this component, but the
   * model control can also be disabled by its parent: a repeatable row added while a
   * `field.disabled` gate is applied inherits the disabled state from the parent form
   * array after this component has initialised. Without this sync the model control is
   * disabled while the search input stays editable, letting a user type into a gated field.
   */
  private bindModelDisabledSync(): void {
    if (this.modelDisabledSubscriptionInitialised || !this.formControl) {
      return;
    }
    this.modelDisabledSubscriptionInitialised = true;
    this.syncDisplayControlDisabled();
    this.formControl.statusChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.syncDisplayControlDisabled();
    });
  }

  private syncDisplayControlDisabled(): void {
    const shouldDisable = this.isDisabled;
    if (shouldDisable === this.displayControl.disabled) {
      return;
    }
    if (shouldDisable) {
      this.displayControl.disable({ emitEvent: false, onlySelf: true });
    } else {
      this.displayControl.enable({ emitEvent: false, onlySelf: true });
    }
  }

  public async syncDisplayFromModel(): Promise<void> {
    // Invalidate pending autofill without publishing a clear for loaded data.
    this.selectedItem.set(undefined);
    this.lookupRequestId += 1;
    this.hasNextPage = false;
    this.applyInitialDisplayFromModel();
    const value = this.model?.getValue();
    this.setHistoricalLookupState(this.isHistoricalOrUnknownModelValue(value));
    this.readOnlyAfterSelectLocked =
      Boolean((this.componentDefinition?.config as TypeaheadInputFieldComponentConfig)?.readOnlyAfterSelect) &&
      Boolean(value);
    this.requestRender();
  }

  private setModelFromOption(option: TypeaheadOption): void {
    this.setHistoricalLookupState(this.isHistoricalOption(option));
    if (this.valueMode === 'optionObject') {
      const value = this.buildOptionObjectValue(option);
      this.setModelValue(Object.keys(value).length ? value : null);
      return;
    }
    this.setModelValue(option.value);
  }

  private setModelFromFreeText(text: string): void {
    this.setHistoricalLookupState(this.sourceType === 'vocabulary');
    if (this.valueMode === 'optionObject' && !this.storeFreeTextAsString) {
      const freeTextValue: TypeaheadInputModelOptionValue = {
        label: text,
        value: text,
        sourceType: 'freeText',
      };
      this.setModelValue(this.hasOptionObjectFields() ? this.buildConfiguredFreeTextValue(text) : freeTextValue);
      return;
    }
    this.setModelValue(text);
  }

  private setDisplayValue(value: string): void {
    this.programmaticDisplayUpdate = true;
    this.displayControl.setValue(value, { emitEvent: false });
    this.programmaticDisplayUpdate = false;
    this.lastConfirmedDisplayValue = value;
  }

  private setModelValue(value: TypeaheadInputModelValueType): void {
    if (value === null || value === undefined || value === '') {
      this.setHistoricalLookupState(false);
      this.lastConfirmedDisplayValue = '';
    }
    this.modelWriteInProgress = true;
    try {
      this.model?.setValue(value);
      this.lastSyncedModelValue = this.model?.getValue();
    } finally {
      this.modelWriteInProgress = false;
    }
    this.formControl.markAsDirty();
    this.formControl.markAsTouched();
  }

  private async prepareLabelTemplate(): Promise<void> {
    if (!this.labelTemplate) {
      return;
    }
    try {
      await this.handlebarsTemplateService.prepareTemplates(this.labelTemplate);
      this.compiledItems = await this.getFormComponent.getRecordCompiledItems();
    } catch (error) {
      this.loggerService.warn(
        `${this.logName}: Unable to load compiled suggestion label template, using default labels.`,
        error
      );
      this.compiledItems = undefined;
    }
  }

  private applyTemplateLabels(options: TypeaheadOption[]): TypeaheadOption[] {
    if (!this.labelTemplate || !this.compiledItems || this.labelTemplatePath.length === 0) {
      return options;
    }
    return options.map(option => {
      const label = this.renderOptionLabel(option);
      return { ...option, label };
    });
  }

  private filterHistoricalOptions(options: TypeaheadOption[]): TypeaheadOption[] {
    if (this.sourceType !== 'vocabulary') {
      return options;
    }
    const selectedValues = this.selectedValuesFromModel();
    return options.flatMap(option => {
      if (!this.isHistoricalOption(option)) {
        return [option];
      }
      if (this.historicalVocabMode === 'disable') {
        return [{ ...option, disabled: true }];
      }
      if (selectedValues.has(String(option.value ?? ''))) {
        return [option];
      }
      return [];
    });
  }

  private selectedValuesFromModel(): Set<string> {
    const values = new Set<string>();
    const value = this.model?.getValue();
    if (value === null || value === undefined) {
      return values;
    }
    if (this.isOptionObjectValue(value)) {
      values.add(this.getOptionObjectValue(value));
      return values;
    }
    values.add(String(value));
    return values;
  }

  private isHistoricalOption(option: TypeaheadOption): boolean {
    if (option.historical === true) {
      return true;
    }
    const raw = option.raw as { historical?: unknown } | null | undefined;
    return raw?.historical === true;
  }

  private shouldIncludeHistoricalValues(): boolean {
    return (
      this.sourceType === 'vocabulary' &&
      (this.historicalVocabMode === 'disable' || this.hasHistoricalOrUnknownModelValue)
    );
  }

  private setHistoricalLookupState(required: boolean): void {
    this.hasHistoricalOrUnknownModelValue = this.sourceType === 'vocabulary' && required;
  }

  private renderOptionLabel(option: TypeaheadOption): string {
    try {
      const context = {
        option,
        result: option.raw ?? option,
        raw: option.raw ?? option,
        label: option.label,
        value: option.value,
        sourceType: option.sourceType,
      };
      const extra = { libraries: { handlebars: handlebarsTemplate } };
      const rendered = this.compiledItems?.evaluate(this.labelTemplatePath, context, extra);
      const output = String(rendered ?? '').trim();
      return output || option.label;
    } catch (error) {
      this.loggerService.warn(`${this.logName}: Failed to evaluate typeahead label template.`, error);
      return option.label;
    }
  }

  private isOptionObjectValue(
    value: TypeaheadInputModelValueType | undefined
  ): value is TypeaheadInputModelOptionValue {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    if (typeof value['label'] === 'string' && typeof value['value'] === 'string') {
      return true;
    }
    return Object.keys(value).some(fieldName => this.storedOptionObjectFields.has(fieldName));
  }

  private hasOptionObjectFields(): boolean {
    return Object.keys(this.optionObjectFields).length > 0;
  }

  /**
   * Default optionObject mode keeps the historic label/value/sourceType object.
   * Configured fields project selected raw result paths into a domain-specific object,
   * so lookup-backed forms can persist fields such as dc_title and grant_number.
   */
  private buildOptionObjectValue(option: TypeaheadOption): TypeaheadInputModelOptionValue {
    const storedValue = typeaheadSelectedObject(option, this.optionObjectFields);
    this.preserveVocabularyState(option, storedValue);
    return storedValue;
  }

  private preserveVocabularyState(option: TypeaheadOption, storedValue: TypeaheadInputModelOptionValue): void {
    if (this.sourceType !== 'vocabulary') {
      return;
    }
    storedValue['sourceType'] ??= option.sourceType;
    if (this.isHistoricalOption(option)) {
      storedValue['historical'] = true;
    }
  }

  /**
   * Free text has no raw result, so only the display label can be safely populated
   * while preserving the configured object shape.
   */
  private buildConfiguredFreeTextValue(text: string): TypeaheadInputModelOptionValue {
    return Object.keys(this.optionObjectFields).reduce<TypeaheadInputModelOptionValue>((storedValue, fieldName) => {
      const sourcePath = this.optionObjectFields[fieldName];
      if (this.isConfiguredLabelField(fieldName, sourcePath)) {
        storedValue[fieldName] = text;
      }
      return storedValue;
    }, {});
  }

  private isHistoricalOrUnknownModelValue(value: TypeaheadInputModelValueType | undefined): boolean {
    if (this.sourceType !== 'vocabulary') {
      return false;
    }
    if (this.isOptionObjectValue(value)) {
      return this.isStoredHistoricalVocabularyValue(value);
    }
    return typeof value === 'string' && value.trim().length > 0;
  }

  private isStoredHistoricalVocabularyValue(value: Record<string, unknown>): boolean {
    return value['sourceType'] === 'historical' || value['historical'] === true;
  }

  // Display helpers accept both legacy label/value objects and configured objects.
  private getOptionObjectLabel(value: Record<string, unknown>): string {
    const candidates = [
      value['label'],
      typeaheadStoredField(value, this.optionObjectFields, this.labelField, typeaheadLabelMapping),
      value[this.labelField],
      typeaheadStoredField(value, this.optionObjectFields, this.valueField, typeaheadValueMapping),
      value[this.valueField],
      value['value'],
    ];
    return candidates.map(candidate => String(candidate ?? '')).find(Boolean) ?? '';
  }

  private getOptionObjectValue(value: Record<string, unknown>): string {
    return String(
      value['value'] ??
        typeaheadStoredField(value, this.optionObjectFields, this.valueField, typeaheadValueMapping) ??
        value[this.valueField] ??
        typeaheadStoredField(value, this.optionObjectFields, this.labelField, typeaheadLabelMapping) ??
        value[this.labelField] ??
        value['label'] ??
        ''
    );
  }

  private isConfiguredLabelField(fieldName: string, sourcePath: string): boolean {
    return typeaheadLabelMapping(this.labelField, fieldName, sourcePath);
  }
}
