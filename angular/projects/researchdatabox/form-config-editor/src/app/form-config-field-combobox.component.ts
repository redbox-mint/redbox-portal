import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, EventEmitter, inject, Injector, Input, Output } from '@angular/core';

export interface FieldOption {
  name: string;
  label: string;
  reason?: string;
}

export interface FieldOptions {
  groups: Array<{ label?: string; entries: FieldOption[] }>;
  skipped?: number;
}

@Component({
  selector: 'form-config-field-combobox',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './form-config-field-combobox.component.html',
  styleUrl: './form-config-field-combobox.component.scss',
})
export class FormConfigFieldCombobox {
  @Input({ required: true }) controlId = '';
  @Input({ required: true }) label = '';
  @Input() caption = '';
  @Input() selected = '';
  @Input() options: FieldOption[] = [];
  @Input() search?: (query: string) => FieldOptions;
  @Input() describedBy: string | null = null;
  @Input() invalid = false;
  @Input() emptyText = '';
  @Input() replacement = false;
  @Output() selectionChange = new EventEmitter<string>();
  @Output() ready = new EventEmitter<string>();

  private readonly injector = inject(Injector);
  open = false;
  query?: string;
  active?: string;

  constructor() {
    afterNextRender(() => this.ready.emit(this.controlId));
  }

  get results(): FieldOptions {
    if (!this.open) return { groups: [] };
    const query = this.query?.trim().toLowerCase() ?? '';
    if (this.search) return this.search(query);
    const entries = this.options.filter(option => option.label.toLowerCase().includes(query));
    return { groups: entries.length ? [{ entries }] : [] };
  }

  get display(): string {
    return this.caption || this.options.find(option => option.name === this.selected)?.label || '';
  }

  optionId(name: string): string {
    return this.controlId + '-option-' + encodeURIComponent(name);
  }

  show(input: HTMLInputElement): void {
    if (this.open) return;
    this.open = true;
    input.select();
  }

  filter(query: string): void {
    this.open = true;
    this.query = query;
    this.active = undefined;
  }

  close(input: HTMLInputElement): void {
    this.open = false;
    this.query = this.active = undefined;
    input.value = this.display;
  }

  choose(option: FieldOption): void {
    if (option.reason) return;
    this.open = false;
    this.query = this.active = undefined;
    this.selectionChange.emit(option.name);
  }

  onKey(event: KeyboardEvent, input: HTMLInputElement): void {
    if (event.isComposing) return;
    if (event.key === 'Escape' && this.open) {
      event.preventDefault();
      event.stopPropagation();
      this.open = false;
      this.active = undefined;
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.show(input);
      const entries = this.results.groups.flatMap(group => group.entries);
      const current = entries.findIndex(entry => entry.name === this.active);
      const index =
        event.key === 'ArrowDown'
          ? Math.min(current + 1, entries.length - 1)
          : current < 0
            ? entries.length - 1
            : Math.max(0, current - 1);
      this.active = entries[index]?.name;
      if (this.active) {
        const id = this.optionId(this.active);
        afterNextRender(
          () => input.ownerDocument.getElementById(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
          { injector: this.injector }
        );
      }
    } else if (event.key === 'Enter' && this.open) {
      event.preventDefault();
      const option = this.results.groups.flatMap(group => group.entries).find(entry => entry.name === this.active);
      if (option) this.choose(option);
    }
  }
}
