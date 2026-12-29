import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { FormConfigChipPickerComponent } from './form-config-chip-picker.component';
import type { FormConfigEditorComponent } from './form-config-editor.component';

@Component({
  selector: 'div[formConfigPreviewToolbar]',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormsModule, FormConfigChipPickerComponent],
  templateUrl: './form-config-preview-toolbar.component.html',
})
export class FormConfigPreviewToolbar {
  @Input({ required: true }) editor!: FormConfigEditorComponent;
}
