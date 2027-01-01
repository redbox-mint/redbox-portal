import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  type AfterViewInit,
  Input,
  ViewChild,
  type OnDestroy,
  type TemplateRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { FormConfigChipPickerComponent } from './form-config-chip-picker.component';
import { FormConfigEditorComponent } from './form-config-editor.component';

@Component({
  selector: 'form-config-validation-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormsModule, NgTemplateOutlet, FormConfigChipPickerComponent],
  templateUrl: './form-config-validation-panel.component.html',
  styleUrl: './form-config-validation-panel.component.scss',
})
export class FormConfigValidationPanel implements AfterViewInit, OnDestroy {
  readonly editor = inject(FormConfigEditorComponent);
  @Input({ required: true }) blockingPicker!: TemplateRef<unknown>;
  @Input({ required: true }) advisoryPicker!: TemplateRef<unknown>;
  @Input({ required: true }) inspectorFeedback!: TemplateRef<unknown>;

  @ViewChild('scrollTable')
  set scrollTable(region: ElementRef<HTMLElement> | undefined) {
    this.editor.setMatrixScrollTable(region?.nativeElement);
  }

  openFieldRules(pointer: string): void {
    this.editor.jump({ code: 'rule-location', severity: 'warning', pointer, message: '' });
    this.editor.focusElement('fc-rules-trigger', { location: true });
  }

  ngAfterViewInit(): void {
    this.editor.validationPanelReady();
  }

  ngOnDestroy(): void {
    this.editor.setMatrixScrollTable(undefined);
  }
}
