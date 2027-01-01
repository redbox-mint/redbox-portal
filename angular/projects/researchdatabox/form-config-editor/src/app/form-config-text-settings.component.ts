import { Component, inject, type OnChanges, type SimpleChanges } from '@angular/core';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { checkboxTreeStoredCode, checkboxTreeSelectionKeys } from '@researchdatabox/sails-ng-common';
import { VocabTreeService, type VocabTreeApiNode } from '../../../form/src/app/service/vocab-tree.service';
import { isObject, type ChoiceOption } from './form-config-draft';
import { FormConfigSettingsBase } from './form-config-settings-base';
import { FormConfigComponentControls } from './form-config-component-controls.component';
import { translateLabel } from './form-config-labels';
import { translationToken } from './form-config-translation-index';

type TreeChoice = { notation: string; label: string; name: string; genealogy: string[] };
type DefaultChoice = { code: string; label: string; disabled?: boolean; value: string | TreeChoice };

@Component({
  selector: 'form-config-text-settings',
  standalone: true,
  imports: [FormConfigComponentControls],
  templateUrl: './form-config-text-settings.component.html',
})
export class FormConfigTextSettings extends FormConfigSettingsBase implements OnChanges {
  private readonly i18n = inject(TranslationService);
  private readonly vocabulary = inject(VocabTreeService);
  terms?: VocabTreeApiNode[];
  loading = false;
  failed = false;
  private request = 0;
  private lastReference?: string;

  ngOnChanges(changes: SimpleChanges): void {
    if (
      (changes['node'] && changes['node'].previousValue?.definition !== this.definition) ||
      this.reference !== this.lastReference
    ) {
      this.lastReference = this.reference;
      this.terms = undefined;
      this.loading = this.failed = false;
      this.request++;
    }
  }

  get choice() {
    return this.item.settings?.defaultAnswer === 'choice' || this.tree;
  }
  get tree() {
    return this.item.settings?.defaultAnswer === 'tree';
  }
  get boolean() {
    return this.item.componentClass === 'CheckboxInputComponent' && !!this.config.booleanMode;
  }
  get multiple() {
    return this.tree || (this.item.componentClass === 'CheckboxInputComponent' && !!this.config.multipleValues);
  }
  get dropdown() {
    return this.item.componentClass === 'DropdownInputComponent';
  }
  get reference() {
    return this.config.vocabRef;
  }
  get runtimeChoices() {
    return (
      (this.tree && !!this.config['labelTemplate']) ||
      this.definition.expressions?.some(rule =>
        /(?:component|field)\.(?:options|treeData|vocabRef)\b/.test(JSON.stringify(rule))
      )
    );
  }
  get inputType() {
    const type = this.config['type'];
    return typeof type === 'string' && ['email', 'tel', 'number', 'url'].includes(type) ? type : 'text';
  }
  get password() {
    return this.item.componentClass === 'SimpleInputComponent' && this.config['type'] === 'password';
  }

  get rows(): DefaultChoice[] {
    if (this.runtimeChoices || (this.reference && !this.terms)) return [];
    const fixed = this.config[this.tree ? 'treeData' : 'options'];
    const options = this.terms ?? (Array.isArray(fixed) ? (fixed as ChoiceOption[]) : []);
    const max = this.config['maxDepth'];
    const visit = (rows: Array<ChoiceOption | VocabTreeApiNode>, ancestors: string[] = []): DefaultChoice[] =>
      rows.flatMap(row => {
        const code = this.tree ? checkboxTreeStoredCode(row) : String(row.value ?? '');
        const label = translateLabel(String(row.label ?? ''), this.translations, this.i18n) || code;
        const hasChildren = !!row.children?.length || ('hasChildren' in row && row.hasChildren);
        const disabled = row.disabled || (this.tree && this.config['leafOnly'] !== false && hasChildren);
        const children =
          this.tree && typeof max === 'number' && max > 0 && ancestors.length + 1 >= max
            ? []
            : visit(row.children ?? [], [...ancestors, code].filter(Boolean));
        return code
          ? [
              {
                code,
                label,
                disabled,
                value: this.tree
                  ? { notation: code, label, name: label ? code + ' - ' + label : code, genealogy: ancestors }
                  : code,
              },
              ...children,
            ]
          : children;
      });
    return visit(options);
  }

  get legacyAnswer() {
    if (this.answer === undefined) return false;
    if (this.boolean) return typeof this.answer !== 'boolean';
    if (!this.choice) return typeof this.answer !== 'string';
    if (this.reference && !this.terms) return false;
    if (this.multiple && !Array.isArray(this.answer)) return true;
    return (Array.isArray(this.answer) ? this.answer : [this.answer]).some(
      value => !this.rows.some(row => !row.disabled && this.matches(value, row.code))
    );
  }

  get text() {
    return typeof this.answer === 'string' ? this.answer : '';
  }
  get defaultIsTranslationKey() {
    return translationToken.test(this.text);
  }

  async loadTerms(): Promise<void> {
    const reference = this.reference;
    if (!reference) return;
    const request = ++this.request;
    this.loading = true;
    this.failed = false;
    try {
      const max = this.config['maxDepth'];
      const load = async (parent?: string, level = 1): Promise<VocabTreeApiNode[]> => {
        const { data, partial } = await this.vocabulary.getChildren(reference, parent);
        if (partial) throw new Error('Vocabulary is incomplete.');
        if (request !== this.request || (this.tree && typeof max === 'number' && max > 0 && level >= max)) return data;
        const result: VocabTreeApiNode[] = [];
        for (const term of data) {
          const children = term.hasChildren && !term.children?.length ? await load(term.id, level + 1) : term.children;
          result.push({ ...term, children });
        }
        return result;
      };
      const terms = await load();
      if (request === this.request) this.terms = terms;
    } catch {
      if (request === this.request) this.failed = true;
    } finally {
      if (request === this.request) this.loading = false;
    }
  }

  private matches(value: unknown, code: string): boolean {
    return this.tree
      ? checkboxTreeSelectionKeys(isObject(value) ? checkboxTreeStoredCode(value) : value).some(key =>
          checkboxTreeSelectionKeys(code).includes(key)
        )
      : value === code;
  }

  hasSelection(code: string): boolean {
    return Array.isArray(this.answer) && this.answer.some(value => this.matches(value, code));
  }

  choose(code: string): void {
    this.setAnswer(this.rows.find(row => !row.disabled && row.code === code)?.value);
  }

  toggleChoice(row: DefaultChoice, checked: boolean): void {
    const current = Array.isArray(this.answer) ? this.answer : [];
    const remaining = current.filter(item => !this.matches(item, row.code));
    this.setAnswer(checked ? [...remaining, row.value] : remaining);
  }

  editText(input: HTMLInputElement | HTMLTextAreaElement): void {
    if (input.validity.badInput || !input.validity.valid) {
      this.validation.emit({
        key: 'default-answer',
        message: 'Enter a valid ' + this.inputType + ' answer for this input type.',
      });
      return;
    }
    this.setAnswer(input.value);
  }

  setting(key: string, value: unknown): void {
    this.component(key, value);
    if (key === 'type') {
      const input = document.createElement('input');
      input.type = this.inputType;
      input.value = this.text;
      const invalid =
        !this.password && this.text && (!input.validity.valid || (input.type === 'number' && input.value === ''));
      if (invalid)
        this.validation.emit({
          key: 'default-answer',
          message: 'The saved default does not match the selected input type. Replace or clear it.',
        });
      else this.validation.emit({ key: 'default-answer', message: '' });
    }
  }

  stored(value: unknown): string {
    return JSON.stringify(value) ?? '';
  }
}
