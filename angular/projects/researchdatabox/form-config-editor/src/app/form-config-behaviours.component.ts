import { FormConfigRawJson } from './form-config-raw-json.component';
import { afterNextRender, ChangeDetectorRef, Component, inject, Injector, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { FormConfigApiService, type Finding, type RuleIndex } from './form-config-api.service';
import { draftText, changes, isObject, json, readPointer, type Change } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigBehaviourPipeline } from './form-config-behaviour-pipeline.component';
import {
  behaviourFieldVersions,
  changeSuffix,
  objectList,
  openingHelp,
  readLiteral,
  readMapping,
  readonlyUnlockHelp,
  removesReadonlyLock,
  settingRows,
  structuredBehaviour,
  triggerKind,
  trimFormula,
} from './form-config-behaviour-pipeline';
import { parseRawRule } from './form-config-rule-edit';
import { FormConfigRuleChoices } from './form-config-rule-choices';

type Editor = FormConfigEditorComponent;

type Buffer = {
  generation: number;
  index: number;
  original: unknown;
  value: Record<string, unknown>;
  raw: string;
  rawMode: boolean;
  error: string;
  findings: Finding[];
  review?: Change[];
  applying: boolean;
};

const syncOptions = [
  {
    value: '',
    label: 'Use the default (keep newer edits)',
    help: 'Follow ReDBox’s default policy. It currently keeps edits made while saving.',
  },
  {
    value: 'preserveLocalEdits',
    label: 'Keep edits made while saving',
    help: 'Use returned answers for fields you left unchanged during the save.',
  },
  {
    value: 'always',
    label: 'Use the server’s answers',
    help: 'Replace the displayed answers with the saved version, including fields edited during the save.',
  },
  {
    value: 'never',
    label: 'Leave answers as shown until I reload',
    help: 'Keep all displayed answers. Reload the form to see the saved version.',
  },
];
const list = new Intl.ListFormat('en');
const classSettings = [
  { key: 'editCssClasses', label: 'Edit CSS classes' },
  { key: 'viewCssClasses', label: 'View CSS classes' },
] as const;

@Component({
  selector: 'form-config-behaviours',
  standalone: true,
  imports: [FormsModule, FormConfigBehaviourPipeline, FormConfigRawJson],
  providers: [FormConfigRuleChoices],
  templateUrl: './form-config-behaviours.component.html',
  styleUrl: './form-config-behaviours.component.scss',
})
export class FormConfigBehaviours {
  @Input({ required: true }) editor!: Editor;
  @Input({ required: true }) generation!: number;
  @Input() rules?: RuleIndex;
  @Input() set locationRequest(request: Editor['behaviourLocation']) {
    if (request && request.generation === this.editor.draftGeneration) this.edit(request.index, request.pointer);
  }
  @Input() set settingsRequest(request: number) {
    if (request) this.openSettings();
  }
  private api = inject(FormConfigApiService);
  private cdr = inject(ChangeDetectorRef);
  private injector = inject(Injector);
  private choices = inject(FormConfigRuleChoices);

  readonly syncOptions = syncOptions;
  readonly classSettings = classSettings;
  buffer?: Buffer;
  settings?: { generation: number; changes: Record<string, unknown> };
  settingsError = '';
  private buffers = new Map<number, Buffer>();
  private newBuffer?: Buffer;

  get behaviours(): readonly unknown[] {
    const entries = this.editor.draft?.behaviours;
    return Array.isArray(entries) ? entries : [];
  }

  get invalidList(): boolean {
    return (
      !!this.editor.draft &&
      Object.hasOwn(this.editor.draft, 'behaviours') &&
      !Array.isArray(this.editor.draft.behaviours)
    );
  }

  get stale(): boolean {
    return !!this.buffer && this.buffer.generation !== this.editor.draftGeneration;
  }

  name(entry: unknown, index: number): string {
    return isObject(entry) && typeof entry['name'] === 'string' && entry['name'].trim()
      ? entry['name']
      : 'Behaviour ' + (index + 1);
  }

  status(entry: unknown): string {
    if (!isObject(entry)) return 'Needs review';
    if (entry['enabled'] === false) return 'Paused';
    return 'Enabled';
  }

  unlockNote(entry: Record<string, unknown>): string | undefined {
    const actions = [...objectList(entry['actions']), ...objectList(entry['onError'])];
    return actions.some(action => settingRows(action).some(removesReadonlyLock)) ? readonlyUnlockHelp : undefined;
  }

  summary(entry: unknown): string {
    if (!isObject(entry)) return 'Review this entry in Raw JSON.';
    const { conditionKind, condition, processors, actions, onError } = entry;
    const [path, event] = typeof condition === 'string' ? condition.split('::') : [];
    const field = this.fieldFor(path);
    const caption = field ? this.editor.arrangementLabel(field) : this.editor.behaviourFieldCaptions.get(path);
    const trigger =
      triggerKind(entry) === 'ready'
        ? 'When the form opens'
        : (!conditionKind || conditionKind === 'jsonpointer') && event === 'field.value.changed'
          ? 'When ' + (caption || 'the source answer') + ' changes'
          : conditionKind === 'jsonata'
            ? 'When the data condition matches'
            : 'When the authored trigger matches';
    const processing = objectList(processors).map(step =>
      step['type'] === 'fetchMetadata'
        ? 'fetch the linked record'
        : isObject(step['config']) && step['config']['template'] === trimFormula
          ? 'trim the answer'
          : 'process the answer'
    );
    const results = [...processing, ...this.summarizeActions(actions)];
    const fallback = this.summarizeActions(onError, true);
    return (
      trigger +
      (results.length ? ', ' + list.format([...new Set(results)]) : '') +
      (fallback.length ? ' (on error: ' + list.format([...new Set(fallback)]) + ')' : '') +
      '.'
    );
  }

  mappingDefaults(entry: Record<string, unknown>): string[] {
    const outcomes = (steps: unknown, prefix: string) =>
      objectList(steps).flatMap(({ type, config }) => {
        if (!isObject(config) || (type !== 'setValue' && type !== 'setValues')) return [];
        const rows = type === 'setValues' ? objectList(config['values']) : [config];
        return rows.flatMap(row => {
          const mapping = readMapping(row['valueTemplate']);
          const field = this.fieldFor(row['fieldPath']);
          if (!mapping || !field) return [];
          const label = this.editor.arrangementLabel(field);
          const values = [mapping.fallback].flat();
          if (!values.length || mapping.fallback === '') return [prefix + 'clear ' + label + '.'];
          const answers = values.map(
            value =>
              this.choices.choices(field.definition, this.editor, value).find(choice => choice.code === value)?.label ??
              String(value)
          );
          return [prefix + 'fill ' + label + ' with “' + list.format(answers) + '”.'];
        });
      });
    return [
      ...new Set([
        ...outcomes(entry['actions'], 'When no choice matches, '),
        ...outcomes(entry['onError'], 'On error, when no choice matches, '),
      ]),
    ];
  }

  private summarizeActions(actions: unknown, fallback = false): string[] {
    return objectList(actions).flatMap(action => {
      const config = action['config'];
      if (!isObject(config)) return ['run an authored step'];
      switch (action['type']) {
        case 'setValue':
        case 'setValues': {
          const rows = action['type'] === 'setValues' ? objectList(config['values']) : [config];
          const names = rows.map(row => this.destinationLabel(row['fieldPath'])).filter(Boolean);
          const answer = fallback && rows.length === 1 ? readLiteral(rows[0]['valueTemplate']) : undefined;
          if (names.length && typeof answer === 'string' && answer)
            return ['fill ' + names[0] + ' with “' + answer + '”'];
          return ['fill ' + (names.length ? list.format([...new Set(names)]) : 'answers')];
        }
        case 'setUIProperty':
        case 'setUIProperties':
          return settingRows(action).map(row => {
            const label = this.destinationLabel(row['fieldPath']);
            if (label && row['target'] === 'field.visible') return (row['value'] === true ? 'show ' : 'hide ') + label;
            if (label && row['target'] === 'field.readonly') {
              return removesReadonlyLock(row)
                ? 'remove the behaviour read-only lock from ' + label
                : 'make ' + label + ' read-only';
            }
            if (label && row['target'] === 'field.disabled')
              return (row['value'] === true ? 'disable ' : 'enable ') + label;
            return label ? 'change settings for ' + label : 'change field settings';
          });
        case 'emitEvent': {
          const label = this.destinationLabel(config['fieldId']);
          return [label ? 'announce a change to ' + label : 'announce a change'];
        }
        case 'runTemplate':
          return ['evaluate a formula'];
        default:
          return ['run an authored step'];
      }
    });
  }

  private destinationLabel(path: unknown): string {
    const field = this.fieldFor(path);
    return field ? this.editor.arrangementLabel(field) : '';
  }

  edit(index: number, pointer?: string): void {
    const original = this.behaviours[index];
    const existing = index < this.behaviours.length;
    const previous = existing ? this.buffers.get(index) : this.newBuffer;
    const stored =
      previous?.generation === this.editor.draftGeneration && previous.original === original ? previous : undefined;
    const value = isObject(original)
      ? structuredClone(original)
      : existing
        ? {}
        : { name: '', enabled: true, conditionKind: 'jsonpointer', runOnFormReady: false, condition: '', actions: [] };
    this.buffer = stored ?? {
      index,
      original,
      generation: this.editor.draftGeneration,
      value,
      raw: json(existing ? original : value),
      rawMode: existing && (!isObject(original) || !structuredBehaviour(value)),
      applying: false,
      error: '',
      findings: [],
    };
    if (existing) this.buffers.set(index, this.buffer);
    else this.newBuffer = this.buffer;
    if (pointer) {
      const compile = this.editor.findings.find(
        finding => finding.pointer === pointer && finding.code === 'behaviour-cannot-compile'
      );
      const relative = pointer.slice(('/behaviours/' + index).length);
      if (
        compile &&
        readPointer(this.buffer.value, relative) === readPointer(original, relative) &&
        !this.buffer.findings.some(finding => finding.pointer === pointer && finding.code === compile.code)
      ) {
        this.buffer.findings = [...this.buffer.findings, { ...compile, severity: 'error' }];
      }
      const buffer = this.buffer;
      afterNextRender(
        () => {
          if (this.buffer === buffer) this.locate(pointer);
        },
        { injector: this.injector }
      );
    } else
      this.editor.focusElement(this.buffer.rawMode ? 'fc-behaviour-raw' : 'fc-behaviour-name', {
        defer: true,
        location: true,
      });
  }

  private close(applied: boolean): void {
    const buffer = this.buffer;
    if (!buffer) return;
    this.buffers.delete(buffer.index);
    if (this.newBuffer === buffer) this.newBuffer = undefined;
    this.buffer = undefined;
    const id = buffer.index < this.behaviours.length ? 'fc-behaviour-edit-' + buffer.index : 'fc-behaviour-add';
    this.editor.focusElement(id, { defer: true, location: true, fallback: 'fc-tab-behaviours' });
    if (this.editor.behaviourLocation?.origin) this.editor.returnToBehaviourOrigin();
    if (!applied) this.editor.announce('Behaviour editing closed.');
  }

  cancel(): void {
    this.close(false);
  }

  patch(buffer: Buffer, key: string, value: unknown): void {
    if (value === undefined) delete buffer.value[key];
    else buffer.value[key] = value;
    buffer.raw = json(buffer.value);
    this.clearReview(buffer);
  }

  sync(buffer: Buffer): void {
    buffer.raw = json(buffer.value);
    this.clearReview(buffer);
  }

  canStructure(buffer: Buffer): boolean {
    if (!buffer.rawMode) return true;
    try {
      const value = parseRawRule(buffer.raw);
      return isObject(value) && structuredBehaviour(value);
    } catch {
      return false;
    }
  }

  private clearReview(buffer: Buffer): void {
    buffer.error = '';
    buffer.findings = [];
    buffer.review = undefined;
  }

  changeRaw(buffer: Buffer, value: string): void {
    buffer.raw = value;
    this.clearReview(buffer);
  }

  private parsed(buffer: Buffer): Record<string, unknown> | undefined {
    try {
      const value = parseRawRule(buffer.raw);
      if (isObject(value)) return value;
      buffer.error = 'Enter one behaviour object.';
    } catch (error) {
      buffer.error = error instanceof SyntaxError ? error.message : 'Enter valid JSON.';
    }
    this.editor.focusElement('fc-behaviour-raw', { defer: true });
    return undefined;
  }

  setRawMode(buffer: Buffer, rawMode: boolean): void {
    if (!rawMode) {
      const value = this.parsed(buffer);
      if (!value) return;
      if (!structuredBehaviour(value)) {
        buffer.error = 'This behaviour has settings that need Raw JSON.';
        return;
      }
      buffer.value = value;
    }
    buffer.rawMode = rawMode;
    this.editor.focusElement(rawMode ? 'fc-behaviour-raw' : 'fc-behaviour-name', { defer: true });
  }

  async review(buffer: Buffer): Promise<void> {
    if (this.stale || buffer.applying || this.editor.workbenchDisabled) return;
    const value = buffer.rawMode ? this.parsed(buffer) : buffer.value;
    if (!value) return;
    if (
      buffer.original === undefined &&
      (typeof value['name'] !== 'string' ||
        !value['name'].trim() ||
        typeof value['condition'] !== 'string' ||
        !value['condition'].trim() ||
        !Array.isArray(value['actions']) ||
        !value['actions'].length)
    ) {
      buffer.error = 'Enter a name, a trigger and at least one action for the new behaviour.';
      return;
    }
    const diff = changes(buffer.original, value, Infinity);
    if (!diff.length) {
      this.close(true);
      this.editor.announce('Behaviour is unchanged.');
      return;
    }
    buffer.value = value;
    buffer.error = '';
    buffer.review = diff;
    if (await this.check(buffer)) this.editor.focusElement('fc-behaviour-review', { defer: true, location: true });
  }

  blocksApply(buffer: Buffer): boolean {
    return (
      !!buffer.error ||
      buffer.findings.some(
        finding =>
          finding.severity === 'error' || (buffer.original === undefined && finding.code === 'behaviour-unknown-step')
      )
    );
  }

  private async check(buffer: Buffer): Promise<unknown[] | undefined> {
    if (!this.editor.draft) return;
    const behaviours = this.behaviours.slice();
    behaviours[buffer.index] = buffer.value;
    buffer.applying = true;
    try {
      const result = await this.api.validate(
        this.editor.formName,
        { ...this.editor.draft, behaviours },
        {
          kind: 'behaviour-compile',
          index: buffer.index,
          roles: [this.editor.role, ...this.editor.additionalRoles].filter(Boolean),
        }
      );
      if (buffer !== this.buffer || this.stale || this.editor.workbenchDisabled) return;
      buffer.findings = result.findings;
      if (!this.blocksApply(buffer)) return behaviours;
      this.editor.focusElement('fc-behaviour-errors', { defer: true, location: true });
    } catch {
      buffer.review = undefined;
      buffer.error = 'Could not check this behaviour. Try reviewing it again.';
    } finally {
      buffer.applying = false;
      this.cdr.markForCheck();
    }
    return undefined;
  }

  async apply(buffer: Buffer): Promise<void> {
    if (this.stale || !buffer.review || buffer.applying || this.blocksApply(buffer) || this.editor.workbenchDisabled)
      return;
    const behaviours = await this.check(buffer);
    if (!behaviours || buffer !== this.buffer || this.stale || this.editor.workbenchDisabled) return;
    const settingsCurrent = this.settings?.generation === this.editor.draftGeneration;
    this.editor.applyFormSettings({ behaviours }, 'Behaviour applied.', buffer.index);
    if (settingsCurrent && this.settings) this.settings.generation = this.editor.draftGeneration;
    this.close(true);
  }

  remove(buffer: Buffer): void {
    if (this.stale || buffer.index >= this.behaviours.length || this.editor.workbenchDisabled || buffer.applying)
      return;
    const behaviours = this.behaviours.filter((_, index) => index !== buffer.index);
    this.editor.applyFormSettings({ behaviours }, 'Behaviour removed.', buffer.index);
    this.close(true);
  }

  locate(pointer: string): void {
    const buffer = this.buffer;
    if (!buffer) return;
    if (!buffer.rawMode) {
      const compile = buffer.findings.some(
        item => item.pointer === pointer && item.code === 'behaviour-cannot-compile'
      );
      const { id, fallback } = this.structuredLocation(pointer, compile);
      this.editor.focusElement(id, { defer: true, location: true, fallback });
      return;
    }
    this.editor.focusElement('fc-behaviour-raw', {
      defer: true,
      location: true,
      onFocus: element => {
        const field = element as HTMLTextAreaElement;
        const keys = pointer
          .split('/')
          .slice(3)
          .map(key => (/^\d+$/.test(key) ? Number(key) : key));
        const text = field.value;
        void import('jsonc-parser').then(({ parseTree, findNodeAtLocation }) => {
          if (field !== field.ownerDocument.activeElement || field.value !== text) return;
          const tree = parseTree(text);
          if (!tree) return;
          while (keys.length) {
            const location = findNodeAtLocation(tree, keys);
            if (location) {
              field.setSelectionRange(location.offset, location.offset + location.length);
              break;
            }
            keys.pop();
          }
        });
      },
    });
  }

  private structuredLocation(pointer: string, compile = false): { id: string; fallback: string } {
    const buffer = this.buffer!;
    const [, , , list, index, , group, row, property] = pointer.split('/');
    const base = 'fc-behaviour-' + list + '-' + index + (row ? '-' + group + '-' + row : '');
    let id = base;
    if (list === 'condition')
      id =
        triggerKind(buffer.value) === 'change'
          ? 'fc-behaviour-source'
          : triggerKind(buffer.value) === 'ready'
            ? 'fc-behaviour-when'
            : 'fc-behaviour-advanced-condition';
    else if (list === 'debounceMs') id = 'fc-behaviour-wait';
    else if (list === 'name' || list === 'enabled') id = 'fc-behaviour-' + list;
    else if (index === undefined && ['processors', 'actions', 'onError'].includes(list))
      id = 'fc-behaviour-' + list + '-heading';
    else {
      const key = property ?? group;
      if (key === 'template' || key === 'resultKey') id += '-' + key;
      else if (key === 'fieldPath' || key === 'fieldId') id += '-target';
      else if (key === 'valueTemplate' || key === 'value') id += compile ? '-value-formula' : '-value';
      else if (key === 'target') id += '-property';
    }
    return { id, fallback: base };
  }

  get invalidControls(): string[] {
    return (this.buffer?.findings ?? [])
      .filter(item => item.severity === 'error')
      .map(item => this.structuredLocation(item.pointer, item.code === 'behaviour-cannot-compile').id);
  }

  get fieldFindings(): Map<string, string> {
    const messages = new Map<string, string>();
    const buffer = this.buffer;
    if (buffer)
      for (const finding of this.stale ? buffer.findings : [...this.editor.findings, ...buffer.findings]) {
        if (
          finding.owner !== '/behaviours/' + buffer.index ||
          !/^behaviour-(source|target)-(missing|unavailable)$/.test(finding.code)
        )
          continue;
        messages.set(this.structuredLocation(finding.pointer).id, finding.message);
      }
    return messages;
  }

  compileLocation(pointer: string): string {
    const [, , , list, index] = pointer.split('/');
    if (list === 'condition') return 'When';
    const stage = { processors: 'Process', actions: 'Do', onError: 'On error' }[list];
    return stage && index ? stage + ', step ' + (Number(index) + 1) : stage || 'Behaviour';
  }

  get stagedWrites(): Array<{ label: string; owner: string; rules: Array<{ pointer: string; name: string }> }> {
    if (!this.buffer) return [];
    const writes = new Map<string, { label: string; owner: string; rules: Array<{ pointer: string; name: string }> }>();
    for (const key of ['actions', 'onError'])
      for (const action of objectList(this.buffer.value[key])) {
        const config = action['config'];
        if (!isObject(config)) continue;
        const type = action['type'];
        const rows =
          type === 'setValues'
            ? objectList(config['values'])
            : type === 'setUIProperties'
              ? objectList(config['properties'])
              : [config];
        if (type === 'emitEvent' || type === 'runTemplate') continue;
        for (const row of rows) {
          const state = row['target'] ?? 'model.value';
          const node = this.fieldFor(row['fieldPath']);
          if (!node || row['fieldPathKind'] === 'jsonata' || row['fieldPathKind'] === 'logical') continue;
          const owner = node.pointer;
          const label = this.editor.arrangementLabel(node);
          const rules = (node.definition.expressions ?? []).flatMap((rule, index) => {
            if (!isObject(rule['config']) || rule['config']['target'] !== state) return [];
            return [
              { pointer: owner + '/expressions/' + index, name: draftText(rule['name'] || 'Rule ' + (index + 1)) },
            ];
          });
          if ((state === 'model.value' && this.editor.answerKinds?.[owner] !== 'calculated') || rules.length) {
            writes.set(owner + draftText(state), { owner, label, rules });
          }
        }
      }
    return [...writes.values()];
  }

  get ruleSuggestion() {
    const value = this.buffer?.value;
    if (!value || objectList(value['processors']).length) return;
    const [action, other] = objectList(value['actions']);
    if (!action || other || !isObject(action['config'])) return;
    const config = action['config'];
    if (
      (action['type'] === 'setUIProperty' && ['field.visible', 'field.readonly'].includes(String(config['target']))) ||
      (action['type'] === 'setValue' && config['valueTemplate'])
    ) {
      return this.fieldFor(config['fieldPath']);
    }
    return undefined;
  }

  private fieldFor(path: unknown) {
    if (typeof path !== 'string' || !path) return;
    const matches = this.editor.allNodes.filter(node => this.rules?.sources[node.pointer]?.event === path);
    return matches.length === 1
      ? matches[0]
      : behaviourFieldVersions(matches, [this.editor.role, ...this.editor.additionalRoles], true)?.node;
  }

  canPreview(entry: unknown): boolean {
    return (
      isObject(entry) &&
      (triggerKind(entry) === 'ready' ||
        (triggerKind(entry) === 'change' && !!this.fieldFor(String(entry['condition']).slice(0, -changeSuffix.length))))
    );
  }

  ready(entry: unknown): boolean {
    return isObject(entry) && triggerKind(entry) === 'ready';
  }

  tryPreview(entry: unknown, index: number): void {
    if (!isObject(entry)) return;
    const isReady = this.ready(entry);
    const destination = objectList(entry['actions'])
      .flatMap(action => {
        const config = action['config'];
        if (!isObject(config)) return [];
        const rows = action['type'] === 'setUIProperties' ? objectList(config['properties']) : [config];
        return rows;
      })
      .find(row => row['target'] === 'field.visible' && row['value'] === true);
    const node = isReady
      ? entry['enabled'] === false
        ? undefined
        : this.fieldFor(destination?.['fieldPath'])
      : this.fieldFor(String(entry['condition']).slice(0, -changeSuffix.length));
    if (!isReady && !node) return;
    const wait = Number(entry['debounceMs']);
    const destinations = objectList(entry['actions']).flatMap(action => {
      const cfg = action['config'];
      if (!isObject(cfg) || (action['type'] !== 'setValue' && action['type'] !== 'setValues')) return [];
      const rows = action['type'] === 'setValues' ? objectList(cfg['values']) : [cfg];
      return rows.flatMap(row => {
        const field = this.fieldFor(row['fieldPath']);
        return field ? [this.editor.arrangementLabel(field)] : [];
      });
    });
    const note =
      entry['enabled'] === false
        ? 'This behaviour is paused.'
        : isReady
          ? openingHelp + ' Reload Preview opens Edit.'
          : 'Change ' +
            this.editor.arrangementLabel(node!) +
            (destinations.length ? ' and check ' + new Intl.ListFormat('en').format([...new Set(destinations)]) : '') +
            (wait > 0 ? ' after ' + wait + ' ms without changes.' : '.');
    this.editor.tryBehaviourPreview(node, isReady, note, index);
  }

  get syncValue(): unknown {
    return this.setting('serverSyncOnSave');
  }

  setting(key: string): unknown {
    return this.settings && Object.hasOwn(this.settings.changes, key)
      ? this.settings.changes[key]
      : this.savedSetting(key);
  }

  savedSetting(key: string): unknown {
    return this.editor.draft && Reflect.get(this.editor.draft, key);
  }

  hasSetting(key: string): boolean {
    return !!this.editor.draft && Object.hasOwn(this.editor.draft, key);
  }

  get hasLegacySync(): boolean {
    return this.syncValue !== undefined && !syncOptions.some(option => option.value === this.syncValue);
  }

  classText(key: string): string {
    const value = this.setting(key);
    return typeof value === 'string' ? value : '';
  }

  legacyClass(key: string): boolean {
    const value = this.setting(key);
    return value !== undefined && typeof value !== 'string';
  }

  editSetting(key: string, value: unknown): void {
    this.settingsError = '';
    this.settings ??= { generation: this.editor.draftGeneration, changes: {} };
    this.settings.changes[key] = value;
  }

  applySettings(): void {
    const settings = this.settings;
    if (!settings || this.editor.workbenchDisabled) return;
    if (settings.generation !== this.editor.draftGeneration) {
      this.settingsError =
        'The draft changed while these settings were open. Cancel and reopen them to apply new edits.';
      return;
    }
    const bufferCurrent = this.buffer && !this.stale;
    this.editor.applyFormSettings(settings.changes, 'Form settings applied.');
    if (bufferCurrent && this.buffer) this.buffer.generation = this.editor.draftGeneration;
    this.cancelSettings();
  }

  cancelSettings(): void {
    this.settings = undefined;
    this.settingsError = '';
    this.editor.focusElement('fc-form-settings-heading', { defer: true, location: true });
  }

  openSettings(): void {
    this.editor.focusElement('fc-form-settings-heading', { defer: true, location: true });
  }

  json = json;
}
