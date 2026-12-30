import { Component, Input, OnChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Node } from './form-config-draft';
import {
  canKeepHiddenNumber,
  pairEdit,
  repeatableModeIssue,
  splitModePair,
  standardView,
  unlinkModeIssue,
  viewDisplays,
  viewRemovalSettings,
  type ViewDisplay,
} from './form-config-mode-pair';
import { FormConfigReviewedEdit } from './form-config-reviewed-edit';

@Component({
  selector: 'form-config-mode-pair',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './form-config-mode-pair.component.html',
  styleUrl: './form-config-specialised-edit.scss',
})
export class FormConfigModePair extends FormConfigReviewedEdit implements OnChanges {
  @Input({ required: true }) node!: Node;
  get displays(): [ViewDisplay, string][] {
    const options = Object.entries(viewDisplays).map(([key, display]): [ViewDisplay, string] => [
      key as ViewDisplay,
      display.label,
    ]);
    if (canKeepHiddenNumber(this.node.definition)) options.push(['hidden-number', 'Hidden number for PDF history']);
    return options;
  }
  display: ViewDisplay = 'text';
  after: 'edit' | 'standard' = 'edit';
  cancelled = false;

  ngOnChanges(): void {
    this.after = this.pair ? 'edit' : 'standard';
    this.display = 'text';
    this.cancelled = false;
    this.begin();
  }

  get pair() {
    const versions = this.editor.inspectionVersions(this.node);
    const edit = versions.find(item => item.mode === 'edit')?.node;
    const view = versions.find(item => item.mode === 'view')?.node;
    return edit && view ? { edit, view } : undefined;
  }

  get customView(): boolean {
    return (
      this.editor.visibilityMode(this.node.definition, this.node) === 'all' &&
      this.node.definition.overrides?.formModeClasses?.view !== undefined
    );
  }
  get canSplit(): boolean {
    const mode = this.editor.visibilityMode(this.node.definition, this.node);
    return !this.modeOverride && (mode === 'all' || mode === 'edit');
  }

  inspectView(event: Event): void {
    const view = this.pair?.view ?? this.node;
    const pointer =
      view.definition.overrides?.formModeClasses?.view !== undefined
        ? view.pointer + '/overrides/formModeClasses/view'
        : view.pointer;
    this.editor.openFormValue(pointer, event.currentTarget as HTMLButtonElement);
  }
  get repeatableIssue(): string | undefined {
    const pair = this.pair;
    return (
      repeatableModeIssue(this.node) ||
      (pair &&
        (repeatableModeIssue(pair.edit) || repeatableModeIssue(pair.view) || unlinkModeIssue(pair.edit, pair.view)))
    );
  }
  get modeOverride(): boolean {
    return this.node.definition.overrides?.formModeClasses?.edit !== undefined;
  }
  get standardIssue(): string {
    const pair = this.pair;
    const result = standardView(pair?.edit ?? this.node, pair?.view);
    return typeof result === 'string' ? result : '';
  }

  get splitIssue(): string {
    const result = splitModePair(this.node, this.display);
    return typeof result === 'string' ? result : '';
  }

  get removal(): string[] {
    const pair = this.pair;
    return viewRemovalSettings(pair?.view.definition ?? this.node.definition, !!pair);
  }

  get unlinkChoice(): string {
    return this.after === 'edit' ? 'Keep Edit only' : 'Return to standard View';
  }

  get unlinkConsequence(): string {
    return this.after === 'edit'
      ? 'People viewing the record will no longer see this field. Editors keep the field and its saved answer.'
      : 'People viewing the record will see the standard display. Editors keep the field and its saved answer.';
  }

  cancel(): void {
    this.resetReview();
    this.cancelled = true;
    this.editor.focusElement(this.controlId + '-unlink', { defer: true, location: true });
  }

  reviewSplit(): Promise<void> {
    const result = splitModePair(this.node, this.display);
    const project = (definition: Node['definition']) => this.editor.accessSummary({ ...this.node, definition });
    return this.check(
      typeof result === 'string'
        ? result
        : pairEdit(this.editor.configuration, this.node, result.edit, {
            insert: result.view,
            label: node => this.editor.arrangementLabel(node),
            sharedFields: this.editor.sharedFields,
            control: this.controlId,
            message: 'Split the field into Edit and View.',
            summary: [
              'Edit keeps the current field, its Rules and its field validators.',
              this.display === 'hidden-number'
                ? 'View keeps the number hidden and available to PDF history. The field’s validators run in Edit only.'
                : 'View shows the same stored answer as ' +
                  viewDisplays[this.display].label.toLowerCase() +
                  '. View keeps the field’s applicable visibility Rules.',
              'Both versions keep the same answer path and role restrictions.',
              'Edit. ' + project(result.edit),
              ...(this.display === 'hidden-number' ? [] : ['View. ' + project(result.view)]),
            ],
          })
    );
  }

  reviewUnlink(): Promise<void> {
    const pair = this.pair;
    const edit = pair?.edit ?? this.node;
    const next = this.after === 'standard' || !pair ? standardView(edit, pair?.view) : edit.definition;
    return this.check(
      typeof next === 'string'
        ? next
        : pairEdit(this.editor.configuration, edit, next, {
            view: pair?.view,
            label: node => this.editor.arrangementLabel(node),
            sharedFields: this.editor.sharedFields,
            control: this.controlId,
            message: 'Unlinked the separate View display.',
            summary: [this.unlinkConsequence],
          })
    );
  }

  protected afterApply(): void {}
}
