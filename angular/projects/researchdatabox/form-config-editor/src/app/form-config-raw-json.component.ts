import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';

@Component({
  selector: 'form-config-raw-json',
  standalone: true,
  imports: [FormsModule],
  template: `
    <label [for]="controlId">{{ label }}</label>
    <textarea
      [id]="controlId"
      [rows]="rows"
      spellcheck="false"
      [ngModel]="value"
      (ngModelChange)="valueChange.emit($event)"
      [readOnly]="readOnly"
      [attr.aria-invalid]="invalid ? 'true' : null"
      [attr.aria-describedby]="description"
    ></textarea>
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 0.25rem;
        min-width: 0;
      }
    `,
  ],
})
export class FormConfigRawJson {
  @Input({ required: true }) controlId!: string;
  @Input({ required: true }) label!: string;
  @Input({ required: true }) value!: string;
  @Input() rows = 10;
  @Input() readOnly = false;
  @Input() invalid = false;
  @Input() description?: string;
  @Output() valueChange = new EventEmitter<string>();
}
