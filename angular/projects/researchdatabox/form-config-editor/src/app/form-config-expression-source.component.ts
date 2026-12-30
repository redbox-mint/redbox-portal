import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';

@Component({
  selector: 'form-config-expression-source',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormsModule],
  template: `
    @let issues = editor.inspectorFindings(node, 'expressions');
    @let error = editor.expressionsError;
    <label
      >JSONata expressions (JSON)
      <textarea
        id="fc-field-expressions"
        [attr.aria-invalid]="error || editor.hasErrors(issues) ? true : null"
        aria-describedby="fc-feedback-expressions"
        class="fc-code"
        rows="6"
        spellcheck="false"
        [ngModel]="editor.textValue(node.definition, 'expressions', editor.json(node.definition.expressions ?? []))"
        (ngModelChange)="editor.inspectorJson(node.definition, 'expressions', $event)"
      ></textarea>
    </label>
    <div id="fc-feedback-expressions">
      @if (error) {
        <p class="fc-error" role="alert">{{ error }}</p>
      }
      @for (issue of issues; track issue) {
        <p [class.fc-error]="issue.severity === 'error'" [class.fc-warning]="issue.severity === 'warning'">
          {{ editor.lintMessage(issue) }}
        </p>
      }
    </div>
  `,
})
export class FormConfigExpressionSource {
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) editor!: Pick<
    FormConfigEditorComponent,
    'inspectorFindings' | 'expressionsError' | 'hasErrors' | 'textValue' | 'json' | 'inspectorJson' | 'lintMessage'
  >;
}
