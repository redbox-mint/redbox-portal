import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  lookupSource,
  typeaheadCanStoreFreeText,
  typeaheadMinChars,
  typeaheadObjectFields,
  typeaheadStoredLabel,
  vocabularyLookupIssue,
  type LookupProvider,
  type TypeaheadSourceType,
} from '@researchdatabox/sails-ng-common';
import { draftText, isObject, json } from './form-config-draft';
import { FormConfigSpecialisedEdit, patchConfig, wholeNumber } from './form-config-specialised-edit';

const sources = [
  ['static', 'Fixed suggestions', 'Options entered on this field'],
  ['vocabulary', 'Vocabulary search', 'Installed lists such as ANZSRC'],
  ['namedQuery', 'Named query', 'Party records, funding grants or plans'],
  ['external', 'External provider', 'GeoNames Places or Countries'],
  ['service', 'Lookup service', 'DataCite DOI search'],
] as const;

interface SavedField {
  key: string;
  path: string;
}

@Component({
  selector: 'form-config-lookup-edit',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './form-config-lookup-edit.component.html',
  styleUrl: './form-config-specialised-edit.scss',
})
export class FormConfigLookupEdit extends FormConfigSpecialisedEdit {
  readonly sources = sources;
  protected readonly settingLabel = 'lookup settings';
  source?: TypeaheadSourceType;
  sourceId = '';
  labelPath = '';
  valuePath = '';
  storage: 'value' | 'object' | 'mapped' | 'custom' = 'value';
  mapping: SavedField[] = [];
  options: unknown[] = [];
  private optionsEdited = false;
  minimum = '';
  selection = false;
  custom = false;

  protected initialise(): void {
    const config = this.original;
    const source = lookupSource(config);
    this.source = source.type;
    this.sourceId = source.id ?? '';
    this.minimum = String(typeaheadMinChars(config['minChars']));
    this.selection = config['requireSelection'] === true;
    this.options = Array.isArray(config['staticOptions']) ? structuredClone(config['staticOptions']) : [];
    this.custom = config['multiSelect'] === true || !!draftText(config['labelTemplate'] ?? '').trim();
    this.setPaths(true);
    this.resetMapping();
  }

  private resetMapping(): void {
    const config = this.original;
    const mapping = config['optionObjectFields'];
    this.mapping = Object.entries(typeaheadObjectFields(mapping)).map(([key, path]) => ({ key, path }));
    this.storage =
      config['valueMode'] === 'optionObject'
        ? this.mapping.length
          ? 'mapped'
          : 'object'
        : config['valueMode'] === undefined || config['valueMode'] === 'value'
          ? 'value'
          : 'custom';
  }

  get providers(): Array<[string, LookupProvider]> {
    if (!this.source || this.source === 'static') return [];
    if (this.source === 'vocabulary') {
      const descriptors = this.editor.catalog?.lookupProviders?.vocabulary ?? {};
      return (this.editor.catalog?.vocabularies ?? []).map(({ slug, id, name }) => [
        this.sourceId === id ? id : slug,
        descriptors[slug] ?? { name, fields: { label: 'Entry label', value: 'Entry code' } },
      ]);
    }
    return Object.entries(this.editor.catalog?.lookupProviders?.[this.source] ?? {}).sort(([, left], [, right]) =>
      left.name.localeCompare(right.name)
    );
  }

  get provider(): LookupProvider | undefined {
    return this.providers.find(([id]) => id === this.sourceId)?.[1];
  }

  get mappedSource(): boolean {
    return this.source === 'namedQuery' || this.source === 'external';
  }

  get fields(): Array<[string, string]> {
    const fields =
      this.source === 'static' ? { label: 'Option label', value: 'Option code' } : (this.provider?.fields ?? {});
    return Object.entries(fields).filter(
      ([path]) =>
        path !== 'metadata.l_fullName' &&
        (path !== 'metadata.oid' ||
          !Object.hasOwn(fields, 'oid') ||
          this.labelPath === path ||
          this.valuePath === path ||
          this.mapping.some(row => row.path === path))
    );
  }

  readonly hasLabel = ([path]: [string, string]) => path === this.labelPath;
  readonly hasValueMapping = (row: { path: string }) => row.path === 'value';
  get storageFields(): Array<[string, string]> {
    return this.mappedSource ? this.fields : this.fields.filter(([path]) => path === 'value');
  }
  readonly hasStoredField = ([path]: [string, string]) => path === this.valuePath;

  showViewTemplate(opener: HTMLButtonElement): void {
    if (this.issueFinding) this.editor.openFormValue(this.issueFinding.pointer, opener);
  }

  focusStorage(): void {
    this.editor.focusElement(this.controlId + '-answer', { location: true });
  }

  get answerChoice(): string {
    return this.storage === 'value' ? 'field:' + this.valuePath : this.storage;
  }

  chooseAnswer(choice: string): void {
    if (choice.startsWith('field:')) {
      this.valuePath = choice.slice('field:'.length);
      this.changeStorage('value');
    } else {
      this.changeStorage(choice as FormConfigLookupEdit['storage']);
    }
  }

  get answerExample(): string {
    const value = this.exampleValue(this.valuePath);
    if (this.storage === 'mapped') {
      const example = this.mapping
        .filter(row => row.key.trim())
        .map(row => row.key + ' = “' + this.exampleValue(row.path) + '”');
      return example.length
        ? 'For example, ReDBox saves ' + example.join(', ') + (example.length > 1 ? ' together.' : '.')
        : 'Give the fields you want to save a name.';
    }
    return this.storage === 'object'
      ? 'Example saved answer: label “' +
          this.exampleValue(this.labelPath) +
          '”, value “' +
          value +
          '”, source type “' +
          this.exampleValue('sourceType') +
          '”.'
      : 'For example, ReDBox saves “' + value + '” as text.';
  }

  resultLabel(path: string): string {
    return this.fields.find(([key]) => path === key)?.[1] ?? path;
  }

  private exampleValue(path: string): string {
    const field = path.split('.').at(-1);
    if (path === 'sourceType') return this.sources.find(entry => entry[0] === this.source)?.[1] ?? 'Lookup';
    if (field === 'publisher') return 'Example Publisher';
    if (field === 'publicationYear') return '2025';
    if (field === 'email') return 'alex@example.org';
    if (field === 'orcid') return '0000-0002-1825-0097';
    if (field === 'oid') return 'record-123';
    if (field === 'lastSaveDate' || field === 'dateCreated') return '2025-04-17';
    if (this.source === 'static')
      return (
        this.options.map(option => this.optionText(option, path === 'label' ? 'label' : 'value')).find(Boolean) ||
        (path === 'label' ? 'Option A' : 'option-a')
      );
    if (this.source === 'vocabulary')
      return (
        this.provider?.vocabularySearch?.example?.[path === 'label' ? 'label' : 'value'] ??
        (path === 'label' ? 'Entry label' : 'Entry code')
      );
    if (this.source === 'service')
      return path === 'label'
        ? 'Example dataset citation'
        : field === 'url' || this.provider?.fields['value'] === 'URL'
          ? 'https://doi.org/10.1234/example'
          : '10.1234/example';
    if (this.source === 'external') return this.sourceId === 'geonamesCountries' ? 'Australia' : 'Newcastle';
    return this.sourceId === 'party'
      ? 'Alex Morgan'
      : this.sourceId === 'rdmp'
        ? 'Example research plan'
        : 'Example University';
  }

  get searchGuidance(): string | undefined {
    const minimum = wholeNumber(this.minimum, 0);
    if (minimum === undefined || (!this.selection && this.canType)) return undefined;
    if (
      this.source === 'static' &&
      !this.options.some(
        option =>
          isObject(option) &&
          option['disabled'] !== true &&
          !!this.optionText(option, 'label').trim() &&
          (this.storage !== 'value' || !!this.optionText(option, 'value').trim())
      )
    )
      return 'People cannot choose a suggestion. Add a choice with a label and code or allow free text.';
    if (this.source === 'vocabulary') return vocabularyLookupIssue(this.provider?.vocabularySearch, minimum);
    return undefined;
  }

  knownField(path: string): boolean {
    return this.objectFields.some(([field]) => field === path);
  }

  get objectFields(): Array<[string, string]> {
    const fields = new Map([
      ['label', 'Suggestion label'],
      ['value', 'Value from ' + this.resultLabel(this.valuePath)],
      ['sourceType', 'Source type'],
      ...this.fields.filter(([key]) => !['label', 'value', 'sourceType'].includes(key)),
    ]);
    return [...fields];
  }

  changeSource(source: TypeaheadSourceType): void {
    this.source = source;
    const original = lookupSource(this.original);
    this.sourceId = original.type === source ? (original.id ?? '') : '';
    this.setPaths(original.type === source);
    if (original.type === source) this.resetMapping();
    this.issue = '';
  }

  changeProvider(id: string): void {
    this.sourceId = id;
    const original = lookupSource(this.original);
    this.setPaths(original.type === this.source && original.id === id);
    this.issue = '';
  }

  private setPaths(saved: boolean): void {
    if (!this.mappedSource) {
      this.labelPath = 'label';
      this.valuePath = 'value';
      return;
    }
    const defaults = ['metadata.fullName', 'title', 'metadata.name'];
    const first = defaults.find(path => this.fields.some(([value]) => path === value)) ?? this.fields[0]?.[0] ?? '';
    this.labelPath = saved ? this.savedPath('labelField', 'label') : first;
    this.valuePath = saved ? this.savedPath('valueField', 'value') : first;
  }

  private savedPath(key: string, fallback: string): string {
    const value = this.original[key];
    return typeof value === 'string' ? value.trim() || fallback : fallback;
  }

  get canType(): boolean {
    return this.storage !== 'mapped' || typeaheadCanStoreFreeText('optionObject', this.runtimeLabel, this.fieldMapping);
  }

  private get runtimeLabel(): string {
    return this.mappedSource ? this.labelPath : this.savedPath('labelField', 'label');
  }

  private get fieldMapping(): Record<string, string> {
    return Object.fromEntries(this.mapping.filter(row => row.key.trim()).map(row => [row.key.trim(), row.path]));
  }

  get typedNote(): string {
    const note = 'Leaving the field discards unlisted text and restores any previously selected suggestion.';
    if (!this.canType) return 'This mapping stores result fields without a text label. ' + note;
    return this.selection
      ? 'Only a suggestion is stored. ' + note
      : 'If people leave the field without choosing a suggestion, ReDBox stores the text they typed.';
  }

  optionText(option: unknown, key: 'value' | 'label'): string {
    return isObject(option) ? draftText(option[key] ?? '') : '';
  }

  editOption(index: number, key: 'value' | 'label', value: string): void {
    const row = this.options[index];
    this.options[index] = { ...(isObject(row) ? row : {}), [key]: value };
    this.optionsEdited = true;
    this.issue = '';
  }

  addOption(): void {
    this.options.push({ label: '', value: '' });
    this.optionsEdited = true;
    this.editor.focusElement(this.controlId + '-option-' + (this.options.length - 1), { defer: true, location: true });
  }

  removeOption(index: number): void {
    this.options.splice(index, 1);
    this.optionsEdited = true;
    this.issue = '';
  }

  changeStorage(storage: FormConfigLookupEdit['storage']): void {
    this.storage = storage;
    if (storage === 'mapped' && !this.mapping.length) this.mapping = [{ key: 'label', path: 'label' }];
    this.issue = '';
  }

  protected proposed() {
    const config = { ...this.original };
    const original = lookupSource(config);
    if (this.custom) return 'Review the display template or custom selection settings in Advanced.';
    if (!this.source) return 'Choose a source type.';
    if (this.storage === 'custom') return 'Choose how ReDBox should store the answer.';
    if (this.source !== 'static') {
      if (!this.provider || this.provider.available === false) return 'Choose an available lookup source.';
      if (!this.fields.length || (this.source === 'external' && !this.provider.resultPath))
        return 'This source has no declared result fields. Use Advanced for its saved settings or choose another source.';
      const { key } = lookupSource({ sourceType: this.source });
      if (key && (original.type !== this.source || this.sourceId !== original.id)) config[key] = this.sourceId;
    }
    if (original.type !== this.source) config['sourceType'] = this.source;
    if (this.mappedSource) {
      if (
        !this.fields.some(([path]) => path === this.labelPath) ||
        !this.fields.some(([path]) => path === this.valuePath)
      )
        return 'Choose known fields for the suggestion label and stored value.';
      if (
        original.type !== this.source ||
        original.id !== this.sourceId ||
        this.savedPath('labelField', 'label') !== this.labelPath
      )
        config['labelField'] = this.labelPath;
      if (
        original.type !== this.source ||
        original.id !== this.sourceId ||
        this.savedPath('valueField', 'value') !== this.valuePath
      )
        config['valueField'] = this.valuePath;
      if (this.source === 'external') {
        const resultPath = this.provider?.resultPath;
        const previousPath = this.savedPath('resultArrayProperty', '');
        if (
          original.type === this.source &&
          original.id === this.sourceId &&
          previousPath &&
          previousPath !== resultPath
        )
          return 'This lookup has a custom result list path. Review it in Advanced or choose another provider.';
        if (previousPath !== resultPath) config['resultArrayProperty'] = resultPath;
      }
    }

    const number = wholeNumber(this.minimum, 0);
    if (number === undefined) return 'Enter a whole number of characters, from 0 upwards.';
    if (number !== typeaheadMinChars(this.original['minChars'])) config['minChars'] = number;
    if (this.selection !== (this.original['requireSelection'] === true)) config['requireSelection'] = this.selection;

    const mode = this.storage === 'value' ? 'value' : 'optionObject';
    if (mode !== (this.original['valueMode'] ?? 'value')) config['valueMode'] = mode;
    if (this.storage === 'mapped') {
      const mapping = this.fieldMapping;
      if (
        !this.mapping.length ||
        Object.keys(mapping).length !== this.mapping.length ||
        this.mapping.some(
          ({ key, path }) =>
            !key.trim() ||
            ['__proto__', 'prototype', 'constructor'].includes(key.trim()) ||
            !this.objectFields.some(([field]) => field === path)
        )
      )
        return 'Give each saved field a unique name and choose one of the available result fields.';
      const examples = Object.fromEntries(Object.keys(mapping).map(key => [key, 'example']));
      if (!typeaheadStoredLabel(examples, mapping, this.runtimeLabel, this.valuePath))
        return 'Include the suggestion label or selected value so the saved answer can be displayed.';
      if (json(mapping) !== json(typeaheadObjectFields(this.original['optionObjectFields'])))
        config['optionObjectFields'] = mapping;
    } else if (
      this.storage === 'object' &&
      Object.keys(typeaheadObjectFields(this.original['optionObjectFields'])).length
    ) {
      patchConfig(config, 'optionObjectFields', undefined);
    }

    if (
      this.source === 'static' &&
      this.optionsEdited &&
      json(this.options) !== json(this.original['staticOptions'] ?? [])
    ) {
      const invalid = this.options.findIndex(
        option => !this.optionText(option, 'label').trim() || !this.optionText(option, 'value').trim()
      );
      if (invalid >= 0) {
        const control = this.optionText(this.options[invalid], 'label').trim() ? 'option-value-' : 'option-';
        this.editor.focusElement(this.controlId + '-' + control + invalid, { defer: true, location: true });
        return 'Enter a label and stored code for every fixed suggestion.';
      }
      config['staticOptions'] = this.options;
    }
    const source = this.provider?.name ?? 'Fixed suggestions';
    return {
      config,
      summary: [
        source + ' after ' + number + (number === 1 ? ' character.' : ' characters.'),
        'Show ' + this.resultLabel(this.labelPath) + '.',
        this.storage === 'value'
          ? 'Store ' + this.resultLabel(this.valuePath) + '.'
          : this.storage === 'object'
            ? 'Store the suggestion label, ' + this.resultLabel(this.valuePath) + ' as the value, and the source type.'
            : 'Store ' +
              this.mapping
                .map(
                  row =>
                    row.key +
                    ' from ' +
                    (row.path === 'value'
                      ? this.resultLabel(this.valuePath)
                      : this.objectFields.find(([path]) => path === row.path)?.[1])
                )
                .join(', ') +
              '.',
        ...(this.storage === 'value' ? [] : [this.answerExample]),
        ...(this.source === 'static'
          ? [this.options.length + (this.options.length === 1 ? ' fixed suggestion.' : ' fixed suggestions.')]
          : []),
        this.typedNote,
        ...(this.searchGuidance ? [this.searchGuidance] : []),
        ...((this.selection || !this.canType) && this.source !== 'static' && this.source !== 'vocabulary'
          ? ['This source searches live results. Check that the minimum lets people find a suggestion.']
          : []),
      ],
    };
  }
}
