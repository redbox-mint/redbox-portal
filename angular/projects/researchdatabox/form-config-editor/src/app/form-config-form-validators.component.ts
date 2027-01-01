import { afterNextRender, ChangeDetectionStrategy, Component, inject, Injector, Input, OnChanges } from '@angular/core';
import {
  formValidatorHeading,
  inspectFormValidator,
  resolveValidatorField,
  validatorAnswerMatches,
  validatorTargetIssue,
  validatorTargetMatches,
  validatorTargetPaths,
} from '@researchdatabox/sails-ng-common';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { isObject } from './form-config-draft';
import { selectJsonValue } from './form-config-json-location';
import { FormConfigInspectionRaw } from './form-config-inspection-raw.component';
import { FormConfigValidatorEdit } from './form-config-validator-edit.component';
import { editableFormValidator } from './form-config-form-validator-edit';
import { validatorFields } from './form-config-validator-target';

@Component({
  selector: 'form-config-form-validators',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormConfigInspectionRaw, FormConfigValidatorEdit],
  templateUrl: './form-config-form-validators.component.html',
  styleUrl: './form-config-specialised-inspection.component.scss',
})
export class FormConfigFormValidators implements OnChanges {
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  @Input() validators: unknown;
  @Input() location?: { pointer: string };
  editing?: number | 'new';
  readonly editable = editableFormValidator;
  private readonly injector = inject(Injector);

  ngOnChanges(): void {
    const location = this.location;
    if (location)
      afterNextRender(
        () => {
          if (this.location !== location || this.editor.tab !== 'validation') return;
          const [, , index, ...tail] = location.pointer.split('/');
          const id = index === undefined ? 'fc-form-validators-json' : 'fc-form-validator-json-' + index;
          this.editor.focusElement(id, {
            location: true,
            fallback: 'fc-form-validators',
            onFocus: element => {
              selectJsonValue(element as HTMLTextAreaElement, tail.length ? '/' + tail.join('/') : '');
            },
          });
        },
        { injector: this.injector }
      );
  }

  get isList(): boolean {
    return Array.isArray(this.validators);
  }

  get list() {
    if (!Array.isArray(this.validators)) return [];
    const fields = [...validatorFields(this.editor.allNodes, this.editor.sharedFields)];
    const label = ({ node, labels }: (typeof fields)[number]) =>
      [this.editor.arrangementLabel(node), ...labels.map(text => this.editor.translate(text))].join(' / ');
    const counts = new Map<string, number>();
    const entries = this.validators.map((rule: unknown, index) => {
      const details = inspectFormValidator(rule);
      const sharedAnswers: string[] = [];
      const fieldLabels = details.fields.map(path => {
        const field = resolveValidatorField(rule, path, candidate =>
          fields.find(
            field => field.answer && field.paths.dataModel && validatorAnswerMatches(candidate, field.paths.dataModel)
          )
        );
        if (field && this.editor.inspectionVersions(field.node).length) sharedAnswers.push(label(field));
        return field ? label(field) : 'Missing field';
      });
      const target = isObject(rule) ? rule['targetField'] : undefined;
      const destination =
        target === undefined
          ? 'Form summary'
          : validatorTargetIssue(target)
            ? 'Invalid setting (see Advanced)'
            : undefined;
      const paths = validatorTargetPaths(target);
      const field = destination ? undefined : fields.find(field => validatorTargetMatches(paths, field.paths));
      const heading = fieldLabels.length
        ? formValidatorHeading(details.name, fieldLabels)
        : (this.ruleName(rule) ?? details.name);
      const problems = this.problems(index);
      counts.set(heading, (counts.get(heading) ?? 0) + 1);
      const errors = problems.filter(item => item.severity === 'error').length;
      return {
        ...details,
        heading,
        fieldLabels,
        sharedAnswers,
        targetLabel: destination ?? (field ? label(field) : 'Missing field'),
        index,
        rule,
        problems,
        errors,
        warnings: problems.length - errors,
      };
    });
    return entries.map(entry =>
      (counts.get(entry.heading) ?? 0) > 1
        ? { ...entry, heading: entry.heading + ' (check ' + (entry.index + 1) + ')' }
        : entry
    );
  }

  private ruleName(rule: unknown): string | undefined {
    if (!isObject(rule)) return;
    const named = typeof rule['name'] === 'string' ? rule['name'].trim() : '';
    const className = typeof rule['class'] === 'string' ? rule['class'].trim() : '';
    const label = !named && this.editor.catalog?.validators.find(item => item.class === className)?.label;
    if (label) return this.editor.translate(label);
    const words = (named || className)
      .replace(/([a-z\d])([A-Z])/g, '$1 $2')
      .replace(/[-_]+/g, ' ')
      .trim();
    return words ? words[0].toUpperCase() + words.slice(1) : undefined;
  }

  private problems(index: number) {
    const pointer = '/validators/' + index;
    return this.editor.groupedFindings(
      this.editor.displayFindings.filter(
        finding => finding.pointer === pointer || finding.pointer.startsWith(pointer + '/')
      )
    );
  }

  message(rule: unknown): string {
    if (!isObject(rule)) return 'No message specified';
    if (rule['message'] !== undefined && typeof rule['message'] !== 'string') return 'Invalid setting (see Advanced)';
    const message =
      rule['message'] || this.editor.catalog?.validators.find(item => item.class === rule['class'])?.defaultMessageKey;
    return typeof message === 'string' && message ? this.editor.translate(message) : 'No message specified';
  }
}
