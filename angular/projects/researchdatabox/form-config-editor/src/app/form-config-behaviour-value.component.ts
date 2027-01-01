import { Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ruleValueKind, type RuleValueKind } from '@researchdatabox/sails-ng-common';
import type { Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigRuleChoices } from './form-config-rule-choices';
import {
  readLiteral,
  readMapping,
  writeMapping,
  type AnswerValue,
  type ValueMode,
} from './form-config-behaviour-pipeline';

type Editor = Pick<FormConfigEditorComponent, 'catalog' | 'choiceOptions' | 'choiceLabel' | 'choiceStoredCode'>;

@Component({
  selector: 'form-config-behaviour-value',
  standalone: true,
  imports: [FormsModule, NgTemplateOutlet],
  templateUrl: './form-config-behaviour-value.component.html',
  styleUrl: './form-config-behaviour-value.component.scss',
})
export class FormConfigBehaviourValue {
  @Input({ required: true }) editor!: Editor;
  @Input({ required: true }) controlId!: string;
  @Input() field?: Node;
  @Input() fieldLabel = '';
  @Input() source?: Node;
  @Input() formula?: string;
  @Input() invalid = false;
  @Input() formulaInvalid = false;
  @Input() announce = false;
  @Input() pipelineKind?: RuleValueKind;
  @Output() formulaChange = new EventEmitter<string | undefined>();
  @Output() mappingConverted = new EventEmitter<void>();
  private readonly choices = inject(FormConfigRuleChoices);

  get kind(): RuleValueKind | undefined {
    return ruleValueKind(this.field?.definition);
  }
  get mode(): ValueMode {
    if (this.formula === undefined) return 'pipeline';
    if (readLiteral(this.formula) !== undefined) return 'literal';
    return readMapping(this.formula) ? 'mapping' : 'formula';
  }
  get inputType(): string {
    switch (this.kind) {
      case 'number':
        return 'number';
      case 'date':
        return 'date';
      default:
        return 'text';
    }
  }
  get defaultValue(): AnswerValue {
    switch (this.kind) {
      case 'boolean':
        return false;
      case 'number':
        return 0;
      case 'code-list':
        return [];
      default:
        return '';
    }
  }
  get answer(): AnswerValue | undefined {
    return readLiteral(this.formula);
  }
  get mapping() {
    return readMapping(this.formula);
  }
  get sourceKind() {
    return ruleValueKind(this.source?.definition);
  }

  get canMap(): boolean {
    return (
      !!this.source &&
      this.sourceKind !== 'tree' &&
      this.pipelineKind === this.sourceKind &&
      this.sourceChoices.length > 0
    );
  }
  get sourceChoices() {
    return this.choices.choices(this.source?.definition, this.editor).filter(choice => !choice.disabled);
  }
  get literalAllowed(): boolean {
    return !!this.kind && this.kind !== 'tree';
  }
  get canPass(): boolean {
    return !this.pipelineKind || this.kind === this.pipelineKind;
  }

  options(value?: AnswerValue) {
    const options = this.choices.choices(
      this.field?.definition,
      this.editor,
      typeof value === 'string' && value !== '' ? value : undefined
    );
    if (!Array.isArray(value)) return options;
    const retired = value.filter(code => !options.some(option => option.code === code));
    return [...options, ...retired.map(code => ({ code, label: code + ' (previously authored)', disabled: true }))];
  }

  choiceName(code: string | boolean | number): string {
    return (
      this.choices.choices(this.source?.definition, this.editor, code).find(choice => choice.code === code)?.label ??
      String(code) + ' (previously authored)'
    );
  }

  changeMode(mode: ValueMode): void {
    if (mode === 'pipeline') this.formulaChange.emit(undefined);
    if (mode === 'literal') this.changeLiteral(this.defaultValue);
    if (mode === 'formula') this.formulaChange.emit('value');
    if (mode === 'mapping' && this.canMap)
      this.formulaChange.emit(
        writeMapping({
          entries: this.sourceChoices.map(({ code }) => ({ code, value: this.defaultValue })),
          fallback: this.defaultValue,
          ...(this.sourceKind === 'code-list' && { multiple: true }),
        })
      );
  }

  useCheckedChoices(): void {
    const mapping = this.mapping;
    if (mapping && this.canMap && this.sourceKind === 'code-list') {
      this.formulaChange.emit(writeMapping({ ...mapping, multiple: true }));
      this.mappingConverted.emit();
    }
  }

  changeLiteral(answer: AnswerValue): void {
    this.formulaChange.emit(JSON.stringify(answer));
  }

  inputValue(value: string): AnswerValue {
    return this.kind === 'number' && value !== '' ? Number(value) : value;
  }

  changeMapping(index: number, value: AnswerValue): void {
    const mapping = this.mapping;
    if (!mapping) return;
    if (index < 0) mapping.fallback = value;
    else mapping.entries[index].value = value;
    this.formulaChange.emit(writeMapping(mapping));
  }
}
