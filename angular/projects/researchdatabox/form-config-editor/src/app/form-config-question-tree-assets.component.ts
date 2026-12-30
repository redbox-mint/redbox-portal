import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, Output } from '@angular/core';
import { moveTreeItem, treeUsage, treeUsageLabel, type QuestionTreeDraft } from './form-config-question-tree-edit';
import { questionLabel, type TreeInspection } from './form-config-question-tree';

export interface TreeAssetRequest {
  group?: string;
  value: string;
  kind: 'delete' | 'value' | 'group';
}

@Component({
  selector: 'form-config-question-tree-assets',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './form-config-question-tree-assets.component.html',
  styleUrls: ['./form-config-question-tree-edit.scss', './form-config-question-tree-assets.component.scss'],
})
export class FormConfigQuestionTreeAssets {
  @Input({ required: true }) copy!: QuestionTreeDraft;
  @Input({ required: true }) tree!: TreeInspection;
  @Output() readonly edited = new EventEmitter<string>();
  @Output() readonly locate = new EventEmitter<number>();
  @Output() readonly review = new EventEmitter<TreeAssetRequest>();

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly questionLabel = questionLabel;
  readonly usageLabel = treeUsageLabel;

  group?: string;
  search = '';
  editing?: { group?: string; value: string; label: string };
  using?: { group?: string; value: string };
  creating?: 'outcome' | 'group' | 'tag';
  newValue = '';
  newLabel = '';
  problem = '';

  get groups(): string[] {
    return Object.keys(this.copy.metadata);
  }
  get selectedGroup(): string | undefined {
    return this.group ?? this.groups[0];
  }
  get allTags() {
    return Object.entries(this.copy.metadata[this.selectedGroup ?? ''] ?? {});
  }
  get tags() {
    const query = this.search.trim().toLocaleLowerCase();
    return this.allTags.filter(
      ([value, label]) =>
        !query ||
        [value, label ?? '', this.tree.tagLabel(this.selectedGroup!, value)].some(text =>
          text.toLocaleLowerCase().includes(query)
        )
    );
  }

  uses(value: string, group?: string) {
    return treeUsage(this.copy.config, group, value);
  }
  expanded(value: string, group?: string) {
    return this.using?.value === value && this.using.group === group;
  }

  toggleUse(value: string, group?: string): void {
    this.using = this.expanded(value, group) ? undefined : { value, group };
  }

  move(index: number, delta: number): void {
    const outcome = this.copy.outcomes[index];
    if (!moveTreeItem(this.copy.outcomes, index, index + delta)) return;
    this.edited.emit(
      this.tree.outcomeLabel(outcome.value, outcome.label) + ' moved to position ' + (index + delta + 1) + '.'
    );
    this.focus('qt-outcome-' + (index + delta) + (delta < 0 ? '-up' : '-down'));
  }

  focus(id: string): void {
    this.cdr.detectChanges();
    const control = this.host.nativeElement.querySelector<HTMLElement>('#' + id);
    if (id.startsWith('qt-tag-rename-') || id === 'qt-add-tag' || id === 'qt-metadata-group') {
      control?.closest('.qt-asset-card')?.scrollIntoView({ block: 'start' });
      control?.scrollIntoView({ block: 'nearest' });
    }
    control?.focus({ preventScroll: false });
  }

  rename(value: string, label: string, group?: string): void {
    this.creating = undefined;
    this.editing = { value, group, label };
    this.focus('qt-asset-label');
  }

  renameClose(): void {
    if (!this.editing) return;
    const edit = this.editing;
    this.editing = undefined;
    const row =
      edit.group === undefined
        ? this.copy.outcomes.findIndex(item => item.value === edit.value)
        : this.tags.findIndex(tag => tag[0] === edit.value);
    this.focus((edit.group === undefined ? 'qt-outcome-rename-' : 'qt-tag-rename-') + row);
  }

  renameApply(): void {
    const edit = this.editing;
    if (!edit?.label.trim()) return;
    if (edit.group === undefined) {
      const outcome = this.copy.outcomes.find(item => item.value === edit.value)!;
      if (edit.label !== this.tree.outcomeLabel(outcome.value, outcome.label)) {
        outcome.label = edit.label;
        this.edited.emit('Outcome label updated.');
      }
    } else if (edit.label !== this.tree.tagLabel(edit.group, edit.value)) {
      this.copy.metadata[edit.group][edit.value] = edit.label;
      this.edited.emit('Tag label updated.');
    }
    this.renameClose();
  }

  begin(kind: typeof this.creating): void {
    this.editing = undefined;
    this.creating = kind;
    this.newValue = '';
    this.newLabel = '';
    this.problem = '';
    this.focus(kind ? 'qt-new-asset-value' : 'qt-add-outcome');
  }

  add(): void {
    const kind = this.creating;
    if (!kind) return;
    const group = this.selectedGroup;
    const value = this.newValue.trim();
    const label = this.newLabel;
    const existing =
      kind === 'outcome'
        ? this.copy.outcomes.map(item => item.value)
        : kind === 'group'
          ? this.groups
          : this.allTags.map(tag => tag[0]);
    if (!value || existing.includes(value) || (kind === 'tag' && !group)) {
      this.problem = 'Enter a unique stored value.';
      return;
    }
    if (kind === 'outcome') {
      (this.copy.config.availableOutcomes ??= []).push({ value, ...(label.trim() ? { label } : {}) });
      this.edited.emit('Outcome added at the highest priority.');
    } else if (kind === 'group') {
      const metadata = (this.copy.config.availableMeta ??= {});
      Object.defineProperty(metadata, value, { value: {}, enumerable: true, configurable: true, writable: true });
      this.group = value;
      this.edited.emit('Metadata group added.');
    } else {
      Object.defineProperty(this.copy.metadata[group!], value, {
        value: label.trim() ? label : null,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      this.search = '';
      this.edited.emit('Tag added.');
    }
    this.creating = undefined;
    this.focus(kind === 'outcome' ? 'qt-add-outcome' : kind === 'group' ? 'qt-metadata-group' : 'qt-add-tag');
  }
}
