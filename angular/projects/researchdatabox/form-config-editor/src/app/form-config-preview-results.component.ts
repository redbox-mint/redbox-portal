import { simulatorDiagnostic, validationFieldLabel } from './form-config-preview-interaction';
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { validatorTargetMatches } from '@researchdatabox/sails-ng-common';
import type { ValidationTest } from './form-config-api.service';
import { validatorFields } from './form-config-validator-target';
import type { FormConfigEditorComponent } from './form-config-editor.component';

@Component({
  selector: 'form-config-preview-results',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [NgTemplateOutlet],
  templateUrl: './form-config-preview-results.component.html',
})
export class FormConfigPreviewResults {
  readonly simulatorDiagnostic = simulatorDiagnostic;
  readonly validationFieldLabel = validationFieldLabel;
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  linkedFinding(issue: ValidationTest['blockingErrors'][number]) {
    const target = issue.targetField;
    if (!target) return issue.lineagePaths?.formConfig?.length === 0 ? undefined : issue;
    const matches = [...validatorFields(this.editor.allNodes, this.editor.sharedFields)].filter(field =>
      validatorTargetMatches(target, field.paths)
    );
    if (matches.length !== 1) return;
    const { node, paths } = matches[0];
    return {
      ...issue,
      field: node.definition.name ?? undefined,
      pointer: node.pointer,
      lineagePaths: {
        formConfig: paths.formConfig && [...paths.formConfig],
        dataModel: paths.dataModel?.filter((part): part is string => part !== null),
      },
    };
  }

  readonly diagnosticSeverities = [
    { key: 'error', label: 'Configuration errors' },
    { key: 'warning', label: 'Warnings' },
    { key: 'info', label: 'Diagnostics' },
  ] as const;
}
