import { Component, ElementRef, EventEmitter, HostListener, Input, Output, ViewChild } from '@angular/core';
import { DashboardFieldCatalogue, isKnownFieldPath } from '../dashboard-config-api.service';

let nextPickerId = 0;

/**
 * Text input for a record field path with suggestions from the stage's record
 * JSON schema. Any path can still be typed; unknown paths get a gentle hint
 * because records may legitimately contain fields the schema does not list.
 */
@Component({
  selector: 'dashboard-field-picker',
  template: `
    <div class="dc-field-input">
      <input
        #input
        type="text"
        class="form-control dc-mono"
        [id]="inputId"
        role="combobox"
        aria-autocomplete="list"
        [attr.aria-expanded]="open"
        [attr.aria-controls]="listId"
        [attr.aria-activedescendant]="open && activeIndex >= 0 ? listId + '-' + activeIndex : null"
        [attr.aria-label]="ariaLabel || null"
        [attr.aria-describedby]="unknown ? hintId : null"
        [placeholder]="placeholder"
        [ngModel]="value"
        (ngModelChange)="onChange($event)"
        (focus)="open = true"
        (blur)="open = false"
        (keydown)="onKeydown($event)"
        autocomplete="off"
      /><button
        class="btn btn-outline-secondary"
        type="button"
        [attr.aria-label]="'admin-dashboard-browse-fields' | i18next"
        [attr.aria-expanded]="open"
        (mousedown)="$event.preventDefault()"
        (click)="open = !open; browseAll = true"
      >
        …
      </button>
    </div>
    @if (open) {
      <div
        class="dc-field-options"
        [id]="listId"
        role="listbox"
        [attr.aria-label]="'admin-dashboard-record-field' | i18next"
      >
        @for (field of visibleSuggestions; track field; let i = $index) {
          <button
            type="button"
            role="option"
            [id]="listId + '-' + i"
            [attr.aria-selected]="i === activeIndex"
            (mousedown)="$event.preventDefault()"
            (click)="choose(field.path)"
          >
            <span>{{ field.label }}</span><code [title]="field.path">
              @for (part of field.path.split('.'); track $index) {
                <span>{{ part }}{{ $last ? '' : '.' }}</span>
                @if (!$last) {
                  <wbr />
                }
              }
            </code>
          </button>
        }
        @if (!visibleSuggestions.length) {
          <p class="rb-admin-hint">{{ 'admin-dashboard-no-fields' | i18next }}</p>
        }
      </div>
    }
    @if (unknown) {
      <small class="dc-field-hint" [id]="hintId">
        <i class="fa fa-exclamation-triangle" aria-hidden="true"></i>
        {{
          'admin-dashboard-unknown-field'
            | i18next
              : {
                  recordType: catalogue?.recordType,
                  stage: catalogue?.workflowStage ? ' (' + catalogue?.workflowStage + ')' : '',
                }
        }}
      </small>
    }
    @if (selected?.description) {
      <small class="dc-field-hint dc-field-hint-info">{{ selected?.description }}</small>
    }
  `,
  standalone: false,
})
export class FieldPickerComponent {
  @ViewChild('input') input?: ElementRef<HTMLInputElement>;
  @Input() value = '';
  @Input() catalogue: DashboardFieldCatalogue | null = null;
  @Input() placeholder = 'metadata.title';
  @Input() ariaLabel = '';
  @Input() inputId = `dc-field-picker-${++nextPickerId}`;
  /** Restrict suggestions, e.g. to scalar fields for sorting. */
  @Input() filter: 'all' | 'scalar' = 'all';
  @Output() valueChange = new EventEmitter<string>();

  readonly listId = `${this.inputId}-list`;
  readonly hintId = `${this.inputId}-hint`;
  open = false;
  browseAll = false;
  activeIndex = -1;

  get visibleSuggestions() {
    const term = this.browseAll ? '' : (this.value ?? '').toLowerCase();
    return this.suggestions
      .filter(field => !term || `${field.path} ${field.label}`.toLowerCase().includes(term))
      .slice(0, 60);
  }

  choose(path: string): void {
    this.value = path;
    this.valueChange.emit(path);
    this.input?.nativeElement.focus();
    this.open = false;
    this.activeIndex = -1;
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.open = false;
      event.stopPropagation();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.open = true;
      this.activeIndex = Math.max(
        0,
        Math.min(this.visibleSuggestions.length - 1, this.activeIndex + (event.key === 'ArrowDown' ? 1 : -1))
      );
    }
    if (event.key === 'Enter' && this.open && this.visibleSuggestions[this.activeIndex]) {
      event.preventDefault();
      this.choose(this.visibleSuggestions[this.activeIndex].path);
    }
  }

  @HostListener('focusout', ['$event'])
  onFocusOut(event: FocusEvent): void {
    if (!(event.currentTarget as HTMLElement)?.contains(event.relatedTarget as Node)) this.open = false;
  }

  get suggestions() {
    const fields = this.catalogue?.fields ?? [];
    return this.filter === 'scalar'
      ? fields.filter(f => f.type !== 'object' && f.type !== 'array' && f.type !== 'any')
      : fields;
  }

  get selected() {
    return this.catalogue?.fields.find(f => f.path === (this.value ?? '').trim());
  }

  get unknown(): boolean {
    return !!(this.value ?? '').trim() && !isKnownFieldPath(this.catalogue, this.value);
  }

  onChange(value: string): void {
    this.value = value;
    this.browseAll = false;
    this.open = true;
    this.activeIndex = -1;
    this.valueChange.emit(value);
  }
}
