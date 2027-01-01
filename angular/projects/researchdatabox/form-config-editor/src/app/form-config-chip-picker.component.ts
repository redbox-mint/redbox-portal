import {
  afterNextRender,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Injector,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
} from '@angular/core';

interface Choice {
  name: string;
  label?: string;
}

@Component({
  selector: 'form-config-chip-picker',
  standalone: true,
  templateUrl: './form-config-chip-picker.component.html',
})
export class FormConfigChipPickerComponent implements OnChanges, OnDestroy, OnInit {
  @Input({ required: true }) controlId = '';
  @Input({ required: true }) label = '';
  @Input({ required: true }) options: readonly Choice[] = [];
  @Input() selected: readonly string[] = [];
  @Input() emptyText = '';
  @Input() warning = false;
  @Input() denied = false;
  @Input() conflicts: readonly string[] = [];
  @Input() describedBy: string | null = null;
  @Input() invalid = false;
  @Input() context?: object;
  @Output() ready = new EventEmitter<string>();
  @Output() selectionChange = new EventEmitter<string[]>();

  search = '';
  open = false;
  active = -1;
  announcement = '';
  private readonly injector = inject(Injector);
  private readonly cdr = inject(ChangeDetectorRef);
  private announcementTimer?: ReturnType<typeof setTimeout>;
  private lastAddTime = -Infinity;

  ngOnInit(): void {
    afterNextRender(() => this.ready.emit(this.controlId), { injector: this.injector });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['context']) {
      this.close();
      this.lastAddTime = -Infinity;
      clearTimeout(this.announcementTimer);
      this.announcement = '';
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.announcementTimer);
  }

  get matches(): readonly Choice[] {
    const term = this.search.trim().toLowerCase();
    return this.options.filter(
      option => !this.selected.includes(option.name) && (option.label ?? option.name).toLowerCase().includes(term)
    );
  }

  choice(name: string): Choice | undefined {
    return this.options.find(option => option.name === name);
  }

  filter(value: string): void {
    this.search = value;
    this.active = value.trim() && this.matches.length ? 0 : -1;
    this.open = true;
  }

  close(): void {
    this.open = false;
    this.active = -1;
    this.search = '';
  }

  optionId(index: number): string {
    return this.controlId + '-option-' + index;
  }

  onKey(event: KeyboardEvent, input: HTMLInputElement, list: HTMLElement): void {
    if (event.isComposing) return;
    if (event.key === 'Escape' && this.open) {
      event.preventDefault();
      event.stopPropagation();
      this.open = false;
      this.active = -1;
    } else if (event.key === 'Backspace' && !input.value && !this.search && this.selected.length) {
      event.preventDefault();
      // A rapid follow-up or a key held while deleting search text must not delete a chip.
      if (!event.repeat && Date.now() - this.lastAddTime >= 250) {
        this.remove(this.selected[this.selected.length - 1], input);
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const count = this.matches.length;
      this.open = true;
      this.active =
        count === 0
          ? -1
          : event.key === 'ArrowDown'
            ? Math.min(this.active + 1, count - 1)
            : this.active < 0
              ? count - 1
              : Math.max(0, this.active - 1);
      afterNextRender(() => list.children[this.active]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), {
        injector: this.injector,
      });
    } else if (event.key === 'Enter' && this.open) {
      event.preventDefault();
      const option = this.matches[this.active];
      if (option) {
        this.add(option);
        input.value = '';
      }
    }
  }

  add(option: Choice): void {
    this.lastAddTime = Date.now();
    this.close();
    this.selected = [...this.selected, option.name];
    this.selectionChange.emit([...this.selected]);
    this.announce(`Added ${option.label ?? option.name} to ${this.label}.`);
  }

  remove(name: string, input: HTMLInputElement): void {
    this.selected = this.selected.filter(value => value !== name);
    this.selectionChange.emit([...this.selected]);
    this.announce(`Removed ${this.choice(name)?.label ?? name} from ${this.label}.`);
    input.focus();
  }

  private announce(message: string): void {
    clearTimeout(this.announcementTimer);
    if (this.announcement !== message) {
      this.announcement = message;
      return;
    }
    this.announcement = '';
    this.announcementTimer = setTimeout(() => {
      this.announcement = message;
      this.cdr.markForCheck();
    }, 50);
  }
}
