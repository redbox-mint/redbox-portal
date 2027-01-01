import { Component, Input } from '@angular/core';
import type { FormConfigEditorComponent } from './form-config-editor.component';

@Component({
  selector: 'table[formConfigDiffTable]',
  standalone: true,
  templateUrl: './form-config-diff-table.component.html',
})
export class FormConfigDiffTable {
  @Input({ required: true }) editor!: Pick<FormConfigEditorComponent, 'arrangementLabel'>;
  @Input({ required: true }) diff!: FormConfigEditorComponent['diff'];
}
