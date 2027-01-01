import { Component, EventEmitter, Input, OnInit, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { formValidatorTemplateNames, type FormValidatorTemplate } from '@researchdatabox/sails-ng-common';
import { isObject, json } from './form-config-draft';
import {
  checkFields,
  draftValidator,
  editableFormValidator,
  operationScope,
  type FormCheckField,
} from './form-config-form-validator-edit';
import { FormConfigReviewedEdit } from './form-config-reviewed-edit';
import { FormConfigTranslationPicker } from './form-config-translation-picker.component';

const defaultMessages: Record<FormValidatorTemplate, string> = {
  'date-order': 'Enter an end date after the start date.',
  'presence-any': 'Enter at least one of the selected answers.',
  'presence-all': 'Enter all of the selected answers.',
};

@Component({
  selector: 'form-config-validator-edit',
  standalone: true,
  imports: [FormsModule, FormConfigTranslationPicker],
  templateUrl: './form-config-validator-edit.component.html',
  styleUrl: './form-config-specialised-edit.scss',
})
export class FormConfigValidatorEdit extends FormConfigReviewedEdit implements OnInit {
  get hasRepeatables(): boolean {
    return this.editor.allNodes.some(node => node.definition.component.class === 'RepeatableComponent');
  }
  @Input() index?: number;
  @Output() readonly closed = new EventEmitter<void>();
  kind: FormValidatorTemplate = 'date-order';
  choices: FormCheckField[] = [];
  selections = ['', ''];
  target = '';
  message = defaultMessages[this.kind];
  operation = '';
  readonly templates = Object.entries(formValidatorTemplateNames);
  private previous?: Record<string, unknown>;

  ngOnInit(): void {
    this.begin();
    const validators = this.editor.draft?.validators;
    const previous = this.index === undefined || !Array.isArray(validators) ? undefined : validators[this.index];
    const template = editableFormValidator(previous);
    if (template && isObject(previous)) {
      this.previous = previous;
      this.kind = template.kind;
      this.selections = template.paths.map(path => JSON.stringify(path));
      this.message = typeof previous['message'] === 'string' ? previous['message'] : defaultMessages[this.kind];
      const target = previous['targetField'];
      this.target = isObject(target) ? JSON.stringify(target['dataModel']) : '';
      this.operation = '@current';
    }
    this.choices = checkFields(this.editor, this.kind);
    this.editor.focusElement(this.controlId + '-kind', { defer: true, location: true });
  }

  get selected(): FormCheckField[] {
    return this.selections.flatMap(key => this.choices.find(choice => this.key(choice) === key) ?? []);
  }

  hasChoice(key: string): boolean {
    return this.choices.some(choice => this.key(choice) === key);
  }

  get targets(): FormCheckField[] {
    return this.selected.filter(choice => choice.link);
  }
  get scopeIssue(): string {
    if (this.operation === '@current') return '';
    const scope = operationScope(this.editor, this.operation);
    return typeof scope === 'string' ? scope : '';
  }

  get editing(): boolean {
    return this.index !== undefined;
  }
  key(choice: FormCheckField): string {
    return JSON.stringify(choice.path);
  }

  optionLabel(label: string): string {
    return label.length > 80 ? label.slice(0, 77).trimEnd() + '…' : label;
  }

  changeKind(kind: FormValidatorTemplate): void {
    const wasDate = this.kind === 'date-order';
    if (this.message === defaultMessages[this.kind]) this.message = defaultMessages[kind];
    this.kind = kind;
    if ((kind === 'date-order') !== wasDate) {
      this.choices = checkFields(this.editor, kind);
      this.selections = ['', ''];
      this.target = '';
    }
  }

  choose(index: number, value: string): void {
    this.selections[index] = value;
    if (this.target && !this.targets.some(field => this.key(field) === this.target)) this.target = '';
  }

  addSelection(): void {
    this.selections.push('');
    this.editor.focusElement(this.controlId + '-field-' + (this.selections.length - 1), {
      defer: true,
      location: true,
    });
  }

  removeSelection(index: number): void {
    this.selections.splice(index, 1);
    if (this.target && !this.targets.some(field => this.key(field) === this.target)) this.target = '';
    this.editor.focusElement(this.controlId + '-field-' + Math.min(index, this.selections.length - 1), {
      defer: true,
      location: true,
    });
  }

  reviewSettings(): Promise<void> {
    const fields = this.selected;
    if (fields.length !== this.selections.length || new Set(this.selections).size !== fields.length)
      return this.check('Choose a different compatible field for each answer.');
    if (!this.message.trim()) return this.check('Enter a message or choose a translation for this check.');
    const target = this.targets.find(field => this.key(field) === this.target);
    if (this.target && !target)
      return this.check('Choose an available field link or send the message to the form summary.');
    const scope = this.operation === '@current' ? undefined : { groups: operationScope(this.editor, this.operation) };
    if (typeof scope?.groups === 'string') return this.check(scope.groups);
    const rule = draftValidator(
      this.kind,
      fields,
      this.message,
      target,
      this.previous,
      scope && { groups: scope.groups }
    );
    if (this.previous && json(rule) === json(this.previous)) return this.check('There are no changes to review.');
    const names = fields.map(field => field.label);
    const checked =
      this.kind === 'date-order'
        ? names[1] + ' must be later than ' + names[0] + '.'
        : (this.kind === 'presence-all' ? 'Require all of ' : 'Require at least one of ') +
          new Intl.ListFormat('en').format(names) +
          '.';
    return this.reviewDraft(rule, [
      checked,
      target
        ? 'Show the error in the summary with a link to ' + target.label + '.'
        : 'Show the error in the form summary.',
      'Message: ' + this.editor.translate(this.message),
      this.operation === '@current'
        ? 'Keep this check’s current validation groups.'
        : this.operation
          ? 'Blocks ' +
            this.editor.operationCaption(this.operation) +
            ' among the configured save operations. Default validation also runs this check.'
          : 'Runs with the default validation groups and in save operations that include them.',
    ]);
  }

  reviewRemoval(): Promise<void> {
    return this.reviewDraft(undefined, [
      'Remove this check. The other form and field validators keep their current order and settings.',
    ]);
  }

  private reviewDraft(rule: Record<string, unknown> | undefined, summary: string[]): Promise<void> {
    const draft = this.editor.draft;
    const configuration = this.editor.configuration;
    if (!draft || !isObject(configuration) || (draft.validators != null && !Array.isArray(draft.validators)))
      return this.check('Open Advanced to repair the form’s validator list first.');
    const before = draft.validators;
    const validators: unknown[] = Array.isArray(before) ? [...before] : [];
    const index = this.index ?? validators.length;
    const insert = this.index === undefined;
    if (this.index !== undefined && (validators[index] !== this.previous || !this.previous))
      return this.check('This check changed. Close the editor and reopen it.');
    validators.splice(index, this.index === undefined ? 0 : 1, ...(rule ? [rule] : []));
    return this.check({
      candidate: { ...configuration, validators },
      summary,
      previousPointer(pointer) {
        const match = /^\/validators\/(\d+)(.*)$/.exec(pointer);
        if (!match) return pointer;
        const position = Number(match[1]);
        if (position === index && insert) return;
        return !rule && position >= index ? '/validators/' + (position + 1) + match[2] : pointer;
      },
      edit: {
        kind: 'form validator change',
        undoControl: 'fc-form-validators',
        quietSelection: true,
        message: rule
          ? this.editing
            ? 'Updated the form validator.'
            : 'Added the form validator.'
          : 'Removed the form validator.',
        undoMessage: 'Restored the previous form validators.',
        apply() {
          draft.validators = validators;
          return () => {
            if (before === undefined) delete draft.validators;
            else draft.validators = before;
          };
        },
      },
    });
  }

  cancel(): void {
    this.closed.emit();
    this.editor.focusElement(this.editing ? 'fc-form-validator-edit-' + this.index : 'fc-form-validator-add', {
      defer: true,
      location: true,
    });
  }

  protected afterApply(): void {
    this.editor.focusElement('fc-form-validators');
    this.closed.emit();
  }
}
