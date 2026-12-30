import { NgTemplateOutlet } from '@angular/common';
import { Component, EventEmitter, Input, Output, type OnChanges, type SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ruleValueKind, type RuleValueKind } from '@researchdatabox/sails-ng-common';
import { FormConfigBehaviourValue } from './form-config-behaviour-value.component';
import { FormConfigFieldCombobox } from './form-config-field-combobox.component';
import { FormConfigChipPickerComponent } from './form-config-chip-picker.component';
import { isObject, type Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { ruleDataReference } from './form-config-rule-edit';
import { permitted } from './form-config-rule-builder';
import {
  actions,
  behaviourFieldVersions,
  changeSuffix,
  componentPointer,
  newSetting,
  newStep,
  objectList,
  openingHelp,
  processors,
  readyCondition,
  readonlyUnlockHelp,
  removesReadonlyLock,
  sections,
  settings,
  triggerKind,
  trimFormula,
  type BehaviourObject,
  type StepList,
} from './form-config-behaviour-pipeline';

type Editor = Pick<
  FormConfigEditorComponent,
  | 'allNodes'
  | 'rules'
  | 'catalog'
  | 'arrangementLabel'
  | 'visibilityLocation'
  | 'visibilityCounterparts'
  | 'role'
  | 'additionalRoles'
  | 'answerKinds'
  | 'groups'
  | 'groupLabel'
  | 'choiceOptions'
  | 'choiceLabel'
  | 'choiceStoredCode'
  | 'announce'
  | 'focusElement'
  | 'behaviourFieldCaptions'
>;

const triggerLabels = { change: 'An answer changes', ready: 'The form opens', advanced: 'Advanced condition' };
type Trigger = keyof typeof triggerLabels;

@Component({
  selector: 'form-config-behaviour-pipeline',
  standalone: true,
  imports: [
    FormsModule,
    NgTemplateOutlet,
    FormConfigChipPickerComponent,
    FormConfigBehaviourValue,
    FormConfigFieldCombobox,
  ],
  templateUrl: './form-config-behaviour-pipeline.component.html',
  styleUrl: './form-config-behaviour-pipeline.component.scss',
})
export class FormConfigBehaviourPipeline implements OnChanges {
  @Input({ required: true }) editor!: Editor;
  @Input({ required: true }) value!: BehaviourObject;
  @Input() fieldFindings = new Map<string, string>();
  @Input() invalidControls: readonly string[] = [];
  @Output() edited = new EventEmitter<void>();
  readonly sections = sections;
  readonly actions = actions;
  readonly processors = processors;
  readonly trim = trimFormula;
  readonly targetSettings = settings;
  readonly triggerLabels = triggerLabels;
  readonly openingHelp = openingHelp;
  readonly readonlyUnlockHelp = readonlyUnlockHelp;
  readonly removesReadonlyLock = removesReadonlyLock;
  private advancedTrigger?: BehaviourObject;
  browsingTrigger = false;
  pendingTrigger?: { kind: Trigger; message: string };

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['value']) {
      this.advancedTrigger = undefined;
      this.browsingTrigger = false;
      this.pendingTrigger = undefined;
    }
  }

  get trigger() {
    if (this.advancedTrigger === this.value) return 'advanced';
    return this.value['condition'] === '' &&
      this.value['conditionKind'] === 'jsonpointer' &&
      this.value['runOnFormReady'] === false
      ? 'change'
      : triggerKind(this.value);
  }
  invalid(id: string): boolean {
    return this.invalidControls.includes(id);
  }
  errorHelp(id: string): string | null {
    return this.invalid(id) ? 'fc-behaviour-errors' : null;
  }

  get sourcePath(): string {
    return this.trigger === 'change' ? this.text(this.value, 'condition').slice(0, -changeSuffix.length) : '';
  }
  get source(): Node | undefined {
    return this.field(this.sourcePath);
  }
  get labels() {
    return Object.fromEntries([...actions, ...processors].map(item => [item.type, item.label]));
  }

  private fieldRows(): Array<{ path: string; node: Node }> {
    const sources = this.editor.rules?.sources;
    if (!sources) return [];
    return this.editor.allNodes.flatMap(node => {
      const source = sources[node.pointer];
      if (!source?.event || source.repeatable || !source.data) return [];
      return [{ path: source.event, node }];
    });
  }

  field(path: string): Node | undefined {
    if (!path) return;
    const matches = this.fieldRows().filter(row => row.path === path);
    return (
      matches.find(row => permitted(row.node, 'edit', [this.editor.role, ...this.editor.additionalRoles]))?.node ??
      matches[0]?.node
    );
  }

  fieldOptions(usage: string): Array<{ name: string; label: string }> {
    const roles = [this.editor.role, ...this.editor.additionalRoles];
    const includeView = this.trigger === 'ready' && usage !== 'source' && usage !== 'answer';
    const rows = new Map<string, Node[]>();
    for (const { path, node } of this.fieldRows()) {
      if (!rows.has(path)) rows.set(path, []);
      rows.get(path)!.push(node);
    }
    return [...rows].flatMap(([path, matches]) => {
      const versions = behaviourFieldVersions(matches, roles, includeView);
      if (!versions) return [];
      const { node, edit, view } = versions;
      const answerKind = this.editor.answerKinds?.[node.pointer];
      if (usage === 'source' && (!ruleValueKind(node.definition) || answerKind === 'calculated')) return [];
      if (
        usage === 'field.disabled' &&
        matches.some(
          node =>
            (permitted(node, 'edit', roles) || (includeView && permitted(node, 'view', roles))) &&
            this.editor.answerKinds?.[node.pointer] !== 'calculated'
        )
      )
        return [];
      const splitLocation =
        includeView &&
        edit !== view &&
        !node.parent &&
        this.editor
          .visibilityCounterparts(node)
          .some(({ node: other }) => other.parent && this.editor.rules?.sources[other.pointer]?.event !== path);
      const section = node.parent || splitLocation ? this.editor.visibilityLocation(node.parent) : '';
      const modes = edit && view ? 'Edit and View' : edit ? 'Edit' : 'View';
      return [{ name: path, label: [this.editor.arrangementLabel(node), section, modes].filter(Boolean).join(' · ') }];
    });
  }

  hasOption(options: Array<{ name: string }>, path: string): boolean {
    return options.some(option => option.name === path);
  }

  unavailableCaption(path: string): string {
    const node = this.field(path);
    return node ? this.editor.arrangementLabel(node) : this.editor.behaviourFieldCaptions.get(path) || '';
  }

  get dataSources() {
    return this.fieldRows().filter(({ node }) => !!this.editor.rules?.sources[node.pointer]?.data);
  }

  insertSource(pointer: string, field: HTMLTextAreaElement): void {
    const path = this.editor.rules?.sources[pointer]?.data;
    if (!path) return;
    const token = ruleDataReference(path);
    const start = field.selectionStart;
    this.write(this.value, 'condition', field.value.slice(0, start) + token + field.value.slice(field.selectionEnd));
    this.editor.focusElement('fc-behaviour-advanced-condition', {
      defer: true,
      onFocus: element => {
        (element as HTMLTextAreaElement).setSelectionRange(start + token.length, start + token.length);
      },
    });
  }

  triggerKey(event: KeyboardEvent, select: HTMLSelectElement): void {
    if (event.key === 'Escape' && this.browsingTrigger && select.value !== this.trigger) {
      event.preventDefault();
      this.browsingTrigger = false;
      select.value = this.trigger;
      return;
    }
    if (event.key === 'Enter' && this.browsingTrigger && select.value !== this.trigger) {
      event.preventDefault();
      this.commitTrigger(select);
    } else if (
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      /^(?:Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|\w)$/.test(event.key)
    ) {
      this.browsingTrigger = true;
    }
  }

  commitTrigger(select: HTMLSelectElement, focusConfirmation = false): void {
    const previous = this.pendingTrigger;
    this.browsingTrigger = false;
    this.chooseTrigger(select);
    if (focusConfirmation && this.pendingTrigger && this.pendingTrigger !== previous) {
      this.editor.focusElement('fc-behaviour-trigger-switch', { defer: true });
    }
  }

  chooseTrigger(select: HTMLSelectElement): void {
    const kind = select.value as Trigger;
    if (kind === this.trigger) return;
    if (
      (kind === 'change' || kind === 'ready') &&
      this.text(this.value, 'condition') &&
      triggerKind(this.value) !== 'ready' &&
      triggerKind(this.value) !== kind
    ) {
      if (this.browsingTrigger) return;
      const removes =
        this.trigger === 'change'
          ? 'the ' +
            (this.unavailableCaption(this.text(this.value, 'condition').slice(0, -changeSuffix.length)) || 'selected') +
            ' source'
          : 'the advanced condition';
      const message =
        'Switching to “' +
        triggerLabels[kind] +
        '” removes ' +
        removes +
        '. Trigger stays on “' +
        triggerLabels[this.trigger] +
        '” until you choose Switch. Choose Switch or Keep.';
      this.pendingTrigger = { kind, message };
      select.value = this.trigger;
      this.editor.announce(message);
      return;
    }
    this.pendingTrigger = undefined;
    this.setTrigger(kind);
  }

  resolveTrigger(switchTrigger: boolean): void {
    const pending = this.pendingTrigger;
    this.pendingTrigger = undefined;
    if (!pending) return;
    if (switchTrigger) this.setTrigger(pending.kind);
    this.editor.focusElement('fc-behaviour-trigger');
    this.editor.announce(
      switchTrigger
        ? 'Trigger changed to ' + triggerLabels[this.trigger] + '.'
        : 'Kept the trigger “' + triggerLabels[this.trigger] + '”.'
    );
  }

  private setTrigger(trigger: Trigger): void {
    if (trigger === 'advanced') {
      this.advancedTrigger = this.value;
      return;
    }
    this.advancedTrigger = undefined;
    if (triggerKind(this.value) === trigger) return;
    if (trigger === 'ready') {
      Object.assign(this.value, { condition: readyCondition, conditionKind: 'jsonpointer', runOnFormReady: true });
      delete this.value['debounceMs'];
    } else {
      Object.assign(this.value, { condition: '', conditionKind: 'jsonpointer', runOnFormReady: false });
    }
    this.edited.emit();
  }

  disabledAnswer(path: string): string {
    const field = this.field(path);
    return field && this.editor.answerKinds?.[field.pointer] === 'stored' ? this.editor.arrangementLabel(field) : '';
  }

  setSource(path: string | undefined): void {
    this.write(this.value, 'condition', path ? path + changeSuffix : '');
  }

  changeWait(wait: number | null): void {
    this.write(this.value, 'debounceMs', wait === 0 || wait === null ? undefined : wait);
  }

  focusCheckedMapping(id: string): void {
    this.editor.focusElement(id + '-choice-0', { defer: true, fallback: id });
    this.editor.announce(
      'Converted to checked-choice mapping. If several are checked, the first listed match is used. Review and apply to keep it.'
    );
  }

  steps(list: StepList): BehaviourObject[] {
    return objectList(this.value[list]);
  }
  config(row: BehaviourObject): BehaviourObject {
    return isObject(row['config']) ? row['config'] : {};
  }
  text(row: BehaviourObject, key: string): string {
    return typeof row[key] === 'string' ? row[key] : '';
  }
  write(row: BehaviourObject, key: string, value: unknown): void {
    if (
      this.pendingTrigger &&
      row === this.value &&
      row[key] !== value &&
      (key === 'condition' || key === 'conditionKind' || key === 'runOnFormReady')
    ) {
      this.pendingTrigger = undefined;
      this.editor.announce(
        this.trigger === 'change'
          ? 'Trigger switch canceled because the source changed.'
          : 'Trigger switch canceled because the condition changed.'
      );
    }
    if (value === undefined) delete row[key];
    else row[key] = value;
    this.edited.emit();
  }

  addStep(list: StepList, type: string): void {
    if (!type) return;
    const steps = [...this.steps(list), newStep(type)];
    this.write(this.value, list, steps);
    this.focusStep(list, steps.length - 1);
  }

  reorder(owner: BehaviourObject, key: string, index: number, offset: number, focus: string): void {
    const items = objectList(owner[key]);
    const next = index + offset;
    if (next < 0 || next >= items.length) return;
    [items[index], items[next]] = [items[next], items[index]];
    this.write(owner, key, items);
    this.editor.focusElement(focus + next, { location: true, defer: true });
    this.editor.announce('Moved to position ' + (next + 1) + '.');
  }

  remove(owner: BehaviourObject, key: string, index: number, focus: string): void {
    const remaining = objectList(owner[key]).filter((_row, position) => position !== index);
    this.write(
      owner,
      key,
      remaining.length || key === 'actions' || key === 'values' || key === 'properties' ? remaining : undefined
    );
    this.editor.focusElement(focus, { location: true, defer: true });
  }

  addRow(config: BehaviourObject, key: 'values' | 'properties', id: string): void {
    const rows = objectList(config[key]);
    const row = key === 'values' ? { fieldPath: '', fieldPathKind: componentPointer } : newSetting();
    this.write(config, key, [...rows, row]);
    this.editor.focusElement(id + rows.length, { location: true, defer: true });
  }

  setTarget(row: BehaviourObject, target: string): void {
    if (target === 'form.enabledValidationGroups') {
      delete row['fieldPath'];
      delete row['fieldPathKind'];
      row['value'] = { groups: { include: ['all'], exclude: [] } };
    } else if (row['target'] === 'form.enabledValidationGroups') {
      row['fieldPath'] = '';
      row['fieldPathKind'] = componentPointer;
      row['value'] = true;
    }
    this.write(row, 'target', target);
  }

  groups(row: BehaviourObject, key: string): string[] {
    const value = row['value'];
    return isObject(value) && isObject(value['groups']) && Array.isArray(value['groups'][key])
      ? value['groups'][key]
      : [];
  }

  setGroups(row: BehaviourObject, key: string, groups: string[]): void {
    this.write(row, 'value', {
      groups: { include: this.groups(row, 'include'), exclude: this.groups(row, 'exclude'), [key]: groups },
    });
  }

  get groupOptions() {
    return this.editor.groups.map(name => ({ name, label: this.editor.groupLabel(name) }));
  }

  outputKind(list: StepList, position: number): RuleValueKind | undefined {
    let kind = ruleValueKind(this.source?.definition);
    if (list === 'actions')
      for (const processor of this.steps('processors')) {
        const trimmed = processor['type'] === 'jsonataTransform' && this.config(processor)['template'] === trimFormula;
        kind = trimmed && kind === 'string' ? 'string' : undefined;
      }
    for (const step of this.steps(list).slice(0, position)) {
      if (step['type'] === 'runTemplate' && !this.config(step)['resultKey']) kind = undefined;
    }
    return kind;
  }

  focusStep(list: StepList, index: number): void {
    this.editor.focusElement('fc-behaviour-' + list + '-' + index, { defer: true, location: true });
  }
}
