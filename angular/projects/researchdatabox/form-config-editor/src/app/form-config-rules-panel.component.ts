import {
  ChangeDetectionStrategy,
  afterNextRender,
  Component,
  ElementRef,
  inject,
  Injector,
  Input,
  type OnChanges,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RecordMetadataFetchExpressionOperation } from '@researchdatabox/sails-ng-common';
import type { Finding, RuleIndex } from './form-config-api.service';
import { isObject, json, type Definition, type Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigExpressionSource } from './form-config-expression-source.component';
import { FormConfigRuleBuilder, type BuilderEditor, type BuilderKind } from './form-config-rule-builder.component';
import {
  answerPath,
  calculatedWriter,
  calculationStarter,
  effects,
  generatedRuleSummary,
  mountedModes,
  recognisePair,
  ruleSource,
  type GeneratedPair,
} from './form-config-rule-builder';
import { FormConfigRuleChoices } from './form-config-rule-choices';
import {
  authoredRuleSummary,
  isRule,
  parseRawRule,
  propertyName,
  ruleDataReference,
  ruleEditError,
  targetName,
  type RuleSummary,
} from './form-config-rule-edit';

type Source = RuleIndex['sources'][string];
const targets = [
  '',
  'field.visible',
  'field.readonly',
  'model.value',
  'form.enabledValidationGroups',
  'component.',
  'layout.',
];
const commonProperties = ['visible', 'label', 'tooltip', 'readonly'];
const eventTypes: Record<string, string> = {
  'field.value.changed': 'Value changes',
  'field.ui-attribute.changed': 'Appearance changes',
  'field.item.selected': 'An item is selected',
};
const conditionChoices = [
  { value: '', label: 'No condition' },
  { value: 'jsonpointer', label: 'Field event (JSON Pointer)' },
  { value: 'jsonata', label: 'Data condition (JSONata)' },
  { value: 'jsonata_query', label: 'Form query (JSONata Query)' },
];

interface RuleDraft {
  before: string;
  value: Record<string, unknown>;
  raw: string;
  error: string;
  rawMode: boolean;
  rawDirty: boolean;
  appliedUndo?: FormConfigEditorComponent['structureUndo'];
  referenceType: 'event' | 'layout' | 'data';
  eventType: string;
}

@Component({
  selector: 'form-config-rules-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormsModule, NgTemplateOutlet, FormConfigRuleBuilder, FormConfigExpressionSource],
  providers: [FormConfigRuleChoices],
  templateUrl: './form-config-rules-panel.component.html',
  styleUrl: './form-config-rules-panel.component.scss',
})
export class FormConfigRulesPanel implements OnChanges {
  @Input({ required: true }) editor!: Pick<
    FormConfigEditorComponent,
    | 'rules'
    | 'roots'
    | 'allNodes'
    | 'arrangementLabel'
    | 'visibilityLocation'
    | 'modeBadge'
    | 'catalog'
    | 'catalogItem'
    | 'nodeFindings'
    | 'showBehaviourLocation'
    | 'jump'
    | 'focusElement'
    | 'commitStructure'
    | 'structureUndo'
    | 'undoStructure'
    | 'clearExpressionText'
    | 'expressionsError'
    | 'workbenchDisabled'
    | 'fix'
    | 'checking'
    | 'checkFailed'
    | 'quietLint'
    | 'lintMessage'
    | 'inspectorFindings'
    | 'hasErrors'
    | 'textValue'
    | 'json'
    | 'inspectorJson'
  > &
    BuilderEditor;
  @Input({ required: true }) node!: Node;
  @Input() location?: { pointer: string };

  private readonly ruleChoices = inject(FormConfigRuleChoices);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly buffers = new WeakMap<Definition, Map<number, RuleDraft>>();
  private readonly opened = new WeakMap<Definition, Set<number>>();
  private origin?: string;
  newRule = false;
  ruleMenuOpen = false;
  rawArrayOpen = false;
  readonly effects = effects;
  builder?: { kind: BuilderKind; index?: number; lockOnly?: boolean };
  private builderOpener = '';
  private previewUndo?: FormConfigEditorComponent['structureUndo'];
  private previewSource?: Node;
  private currentDefinition?: Definition;
  private handledLocation?: { pointer: string };
  readonly conditions = conditionChoices;
  readonly eventTypes = Object.entries(eventTypes);

  get rules(): Record<string, unknown>[] {
    return Array.isArray(this.node.definition.expressions) ? this.node.definition.expressions : [];
  }

  get entries() {
    const rules = this.newRule ? [...this.rules, {}] : this.rules;
    const entries: Array<{ rule: Record<string, unknown>; index: number; pair?: ReturnType<typeof recognisePair> }> =
      [];
    for (let index = 0; index < rules.length; index++) {
      const pair = this.pairAt(index);
      entries.push({ rule: rules[index], index, pair });
      if (pair) index++;
    }
    return entries;
  }

  pairAt(index: number) {
    return recognisePair(this.node, this.editor.allNodes, index);
  }

  get canCalculate(): boolean {
    const item = this.editor.catalogItem(this.node.definition.component.class);
    return (
      !!(this.node.definition.model || item?.modelClass) &&
      !this.node.children.length &&
      mountedModes(this.node).includes('edit') &&
      item?.settings?.readOnly === true
    );
  }

  get calculatedIndex(): number {
    if (this.editor.answerKinds?.[this.node.pointer] !== 'calculated') return -1;
    return this.rules.findIndex(calculatedWriter);
  }

  get canTryPreview(): boolean {
    return !!this.previewUndo && this.previewUndo === this.editor.structureUndo;
  }

  readonly closeBuilder = (applied: boolean, source?: Node): void => {
    this.builder = undefined;
    if (applied) {
      this.previewUndo = this.editor.structureUndo;
      this.previewSource = source;
    }
    this.focus(applied ? 'fc-try-rule-preview' : this.builderOpener, 'fc-add-rule');
  };

  tryPreview(): void {
    const source = this.editor.allNodes.find(item => item.definition === this.previewSource?.definition);
    this.editor.showInPreview(source ?? this.node);
  }

  openBuilder(kind: BuilderKind, index?: number, lockOnly?: boolean): void {
    this.ruleMenuOpen = false;
    this.builderOpener =
      index !== undefined ? (lockOnly ? 'fc-calculated-settings' : 'fc-rule-' + index) : 'fc-add-rule';
    this.builder = { kind, index, lockOnly };
  }

  readonly openAdvancedRule = (seed?: Record<string, unknown>): void => {
    this.builder = undefined;
    this.add(seed);
  };

  missingSources(pair: GeneratedPair): string[] {
    return pair.conditions
      .filter(
        condition =>
          !ruleSource(this.editor.allNodes, condition.path, this.editor.mode, [
            this.editor.role,
            ...this.editor.additionalRoles,
          ])
      )
      .map(condition => condition.path.at(-1) ?? '');
  }

  get incoming() {
    const seen = new Set<string>();
    return (this.editor.rules?.uses[this.node.pointer] ?? []).flatMap(pointer => {
      const [owner, index] = pointer.split('/expressions/');
      const node = this.editor.allNodes.find(entry => entry.pointer === owner);
      if (!node) return [];
      const position = Number(index);
      const first = recognisePair(node, this.editor.allNodes, position - 1) ? position - 1 : position;
      const location = owner + '/expressions/' + first;
      const rule = node.definition.expressions?.[first];
      if (!rule || seen.has(location)) return [];
      seen.add(location);
      const pair = recognisePair(node, this.editor.allNodes, first);
      return [
        {
          node,
          rule,
          pointer: location,
          sentence: pair && generatedRuleSummary(pair, node, this.editor, this.ruleChoices),
        },
      ];
    });
  }

  get operations(): string[] {
    return this.node.definition.component.class === 'RecordMetadataRetrieverComponent'
      ? (this.editor.catalog?.expressionOperations ?? []).filter(
          value => value === RecordMetadataFetchExpressionOperation
        )
      : [];
  }

  get disabledAnswerWarnings(): Array<{ message: string; names: string[]; repair?: Finding }> {
    const warnings = new Map<string, { message: string; names: string[]; repair?: Finding }>();
    const prefix = this.node.pointer + '/expressions/';
    for (const finding of this.editor.nodeFindings(this.node)) {
      if (finding.code !== 'disabled-stored-answer' || !finding.pointer.startsWith(prefix)) continue;
      const index = Number(finding.pointer.slice(prefix.length).split('/')[0]);
      const message = this.editor.lintMessage(finding);
      let group = warnings.get(message);
      if (!group) warnings.set(message, (group = { message, names: [] }));
      const name = this.name(this.rules[index], index);
      if (!group.names.includes(name)) group.names.push(name);
      if (finding.fix === 'make-read-only') group.repair ??= finding;
    }
    return [...warnings.values()];
  }

  ngOnChanges(): void {
    if (this.currentDefinition !== this.node.definition) {
      this.currentDefinition = this.node.definition;
      this.newRule = false;
      this.ruleMenuOpen = false;
      this.rawArrayOpen = false;
      this.builder = undefined;
    }
    if (!this.location || this.location === this.handledLocation) return;
    this.handledLocation = this.location;
    const suffix = this.location.pointer.slice(this.node.pointer.length);
    if (suffix === '/expressions') {
      this.rawArrayOpen = true;
      this.focus('fc-field-expressions');
      return;
    }
    const match = /^\/expressions\/(\d+)/.exec(suffix);
    if (match && this.rules[Number(match[1])] !== undefined) {
      const requested = Number(match[1]);
      const index = this.pairAt(requested - 1) ? requested - 1 : requested;
      const pair = this.pairAt(index);
      if (pair) {
        this.openBuilder(pair.effect, index);
        return;
      }
      this.open(index);
      const property = suffix.split('/').at(-1) ?? '';
      const input = this.buffer(index).rawMode ? 'raw' : property;
      this.focus(
        ['raw', 'condition', 'template', 'target'].includes(input) ? `fc-rule-${index}-${input}` : '',
        `fc-rule-${index}`
      );
    }
  }

  private focus(id: string, fallback?: string): void {
    afterNextRender(() => this.editor.focusElement(id, { fallback, location: true }), { injector: this.injector });
  }

  private get openCards(): Set<number> {
    let cards = this.opened.get(this.node.definition);
    if (!cards) this.opened.set(this.node.definition, (cards = new Set()));
    return cards;
  }

  isOpen(index: number): boolean {
    return this.openCards.has(index);
  }

  open(index: number): void {
    this.openCards.add(index);
    this.buffer(index);
  }

  toggle(index: number): void {
    if (this.isOpen(index)) this.openCards.delete(index);
    else this.open(index);
  }

  closeRuleMenu(): void {
    this.ruleMenuOpen = false;
    this.focus('fc-add-rule');
  }

  add(seed?: Record<string, unknown>): void {
    this.ruleMenuOpen = false;
    const index = this.rules.length;
    this.newRule = true;
    this.open(index);
    if (seed) {
      const draft = this.buffer(index);
      draft.value = seed;
      draft.raw = json(seed);
    }
    this.focus(`fc-rule-${index}-name`);
  }

  buffer(index: number): RuleDraft {
    const definition = this.node.definition;
    let buffers = this.buffers.get(definition);
    if (!buffers) this.buffers.set(definition, (buffers = new Map()));
    const actual = this.rules[index];
    const snapshot = json(actual);
    let buffer = buffers.get(index);
    if (!buffer || buffer.before !== snapshot) {
      const value = isObject(actual)
        ? structuredClone(actual)
        : !snapshot
          ? { name: '', config: { template: '' } }
          : {};
      buffer = {
        before: snapshot,
        value,
        raw: snapshot || json(value),
        error: '',
        rawMode: !!snapshot && !isRule(actual),
        rawDirty: false,
        referenceType: 'event',
        eventType: '',
      };
      buffers.set(index, buffer);
    }
    return buffer;
  }

  name(rule: unknown, index?: number): string {
    return isRule(rule) && rule.name ? rule.name : index === undefined ? 'Unnamed rule' : `Rule ${index + 1}`;
  }

  hasStructuredControls(draft: RuleDraft): boolean {
    return isRule(draft.value);
  }

  readonly targetName = targetName;
  readonly propertyName = propertyName;

  value(draft: RuleDraft, key: string): string {
    const value = (draft.value['config'] as Record<string, unknown> | undefined)?.[key];
    return typeof value === 'string' ? value : '';
  }

  conditionKind(draft: RuleDraft): string {
    const config = draft.value['config'];
    return isObject(config) && config['condition'] != null ? this.value(draft, 'conditionKind') || 'jsonpointer' : '';
  }

  action(draft: RuleDraft): string {
    const config = draft.value['config'];
    if (!isObject(config) || config['operation'] == null) return 'template';
    return config['template'] == null ? 'operation' : 'both';
  }

  ready(draft: RuleDraft): boolean {
    return (draft.value['config'] as Record<string, unknown> | undefined)?.['runOnFormReady'] !== false;
  }

  change(draft: RuleDraft, key: string, value: unknown): void {
    const target = key === 'name' || key === 'description' ? draft.value : draft.value['config'];
    if (!isObject(target)) return;
    if (value === undefined) delete target[key];
    else target[key] = value;
    if (!draft.rawDirty) draft.raw = json(draft.value);
    draft.error = '';
  }

  changeCondition(draft: RuleDraft, kind: string): void {
    this.change(draft, 'conditionKind', kind || undefined);
    this.change(draft, 'condition', kind ? this.value(draft, 'condition') : undefined);
  }

  changeAction(draft: RuleDraft, action: string): void {
    this.change(draft, 'template', action === 'operation' ? undefined : this.value(draft, 'template'));
    this.change(
      draft,
      'operation',
      action === 'template' ? undefined : this.value(draft, 'operation') || this.operations[0]
    );
  }

  targetKind(draft: RuleDraft): string {
    const target = this.value(draft, 'target');
    return /^(component|layout)\./.test(target) ? target.slice(0, target.indexOf('.') + 1) : target;
  }

  targetChoices(draft: RuleDraft): string[] {
    const selected = this.targetKind(draft);
    return targets.includes(selected) ? targets : [...targets, selected];
  }

  pathProperties(draft: RuleDraft): string[] {
    const layer = this.targetKind(draft);
    const config = layer === 'layout.' ? this.node.definition.layout?.config : this.node.definition.component.config;
    const choices =
      layer === 'layout.'
        ? []
        : (this.editor.catalogItem(this.node.definition.component.class)?.settings?.controls ?? []).map(
            control => control.key
          );
    const layerKeys =
      layer === 'layout.'
        ? ['buttonLabel']
        : (this.editor.catalogItem(this.node.definition.component.class)?.configKeys ?? []).filter(key =>
            ['options', 'treeData', 'placeholder', 'description', 'content'].includes(key)
          );
    const current = this.value(draft, 'target').slice(layer.length);
    return [
      ...new Set([
        ...commonProperties,
        ...choices,
        ...layerKeys,
        ...Object.keys(config ?? {}),
        ...(current ? [current] : []),
      ]),
    ].filter(
      key =>
        ![
          'componentDefinitions',
          'tabs',
          'panels',
          'elementTemplate',
          '__proto__',
          'constructor',
          'prototype',
        ].includes(key)
    );
  }

  changeTarget(draft: RuleDraft, target: string): void {
    this.change(draft, 'target', target.endsWith('.') ? target + 'visible' : target || undefined);
  }

  summary(rule: unknown, owner?: Node): RuleSummary {
    if (calculatedWriter(rule)) {
      const calculation = calculationStarter(
        rule,
        this.editor.allNodes.flatMap(node => {
          const path = answerPath(node);
          return path ? [path] : [];
        })
      );
      const source = calculation && ruleSource(this.editor.allNodes, calculation.path, 'edit', [this.editor.role]);
      if (source)
        return {
          lead: 'Calculated from ',
          source: this.editor.arrangementLabel(source),
          end: calculation?.starter === 'trim' ? ' (leading and trailing spaces removed).' : '.',
        };
    }
    return authoredRuleSummary(rule, this.editor, owner);
  }

  pairSummary(pair: GeneratedPair): string {
    return generatedRuleSummary(pair, this.node, this.editor, this.ruleChoices);
  }

  findings(index: number, property?: string): Finding[] {
    const base = this.node.pointer + '/expressions/' + index;
    return this.editor
      .nodeFindings(this.node)
      .filter(
        finding =>
          finding.code !== 'disabled-stored-answer' &&
          (property
            ? finding.pointer === base + '/config/' + property
            : finding.pointer === base || finding.pointer.startsWith(base + '/'))
      );
  }

  hasCompileError(index: number, property?: string): boolean {
    return this.findings(index, property).some(finding => finding.code === 'rule-cannot-compile');
  }

  cancel(index: number): void {
    this.newRule = false;
    this.openCards.delete(index);
    this.buffers.get(this.node.definition)?.delete(index);
    this.focus('fc-add-rule');
  }

  source(node: Node): Source | undefined {
    return this.editor.rules?.sources[node.pointer];
  }

  insert(
    draft: RuleDraft,
    node: Node,
    kind: 'event' | 'layout' | 'data',
    eventType: string,
    template?: HTMLTextAreaElement
  ): void {
    const source = this.source(node);
    if (!source) return;
    if (kind !== 'data') {
      this.change(draft, 'conditionKind', 'jsonpointer');
      this.change(draft, 'condition', source[kind] + (eventType ? '::' + eventType : ''));
    } else if (source.data && template) {
      const from = template.selectionStart;
      const token = ruleDataReference(source.data);
      this.change(
        draft,
        'template',
        template.value.slice(0, from) + token + template.value.slice(template.selectionEnd)
      );
      afterNextRender(
        () => {
          template.focus();
          template.setSelectionRange(from + token.length, from + token.length);
        },
        { injector: this.injector }
      );
    }
  }

  goTo(pointer: string): void {
    this.origin ??= this.node.pointer;
    this.editor.jump({ code: 'rule-location', severity: 'warning', pointer, message: '' });
  }

  get canReturn(): boolean {
    return !!this.origin && this.origin !== this.node.pointer;
  }

  goBack(): void {
    const origin = this.origin;
    this.origin = undefined;
    if (origin) {
      this.editor.jump({ code: 'rule-location', severity: 'warning', pointer: origin, message: '' });
      this.focus('fc-rules-incoming');
    }
  }

  rawInput(draft: RuleDraft, value: string): void {
    draft.raw = value;
    draft.rawDirty = true;
    draft.error = '';
  }

  discard(index: number): void {
    const draft = this.buffer(index);
    if (
      draft.appliedUndo &&
      this.editor.structureUndo === draft.appliedUndo &&
      this.findings(index).some(finding => finding.code === 'rule-cannot-compile')
    )
      this.editor.undoStructure();
    draft.raw = draft.before || json(draft.value);
    draft.rawDirty = false;
    draft.error = '';
    this.focus(`fc-rule-${index}-raw`, `fc-rule-${index}`);
  }

  private applyRule(index: number, expected: string, rule: Record<string, unknown>): boolean {
    const { definition } = this.node;
    const previous = definition.expressions;
    if (
      this.editor.workbenchDisabled ||
      (previous !== undefined && !Array.isArray(previous)) ||
      json(previous?.[index]) !== expected ||
      this.editor.expressionsError
    )
      return false;
    if (json(rule) === expected) return true;
    const next = [...(previous ?? [])];
    next[index] = structuredClone(rule);
    const write = (entries: typeof previous) => {
      if (entries) definition.expressions = entries;
      else delete definition.expressions;
      this.editor.clearExpressionText(definition);
    };
    this.editor.commitStructure(
      {
        kind: 'rule',
        focus: definition,
        undoFocus: definition,
        undoControl: index === (previous?.length ?? 0) ? 'fc-add-rule' : 'fc-rule-' + index,
        apply: () => {
          write(next);
          return () => write(previous);
        },
        message: 'Rule applied. Undo is available.',
        undoMessage: 'Restored the previous rule.',
      },
      false
    );
    return true;
  }

  apply(index: number, raw = false): void {
    const draft = this.buffer(index);
    let value: unknown = draft.value;
    try {
      if (raw) value = parseRawRule(draft.raw);
    } catch (error) {
      draft.error =
        error instanceof SyntaxError && error.message.startsWith('Duplicate key')
          ? error.message
          : 'Enter valid JSON for this rule.';
      return;
    }
    const error = ruleEditError(value, this.rules, index);
    if (error || !isRule(value)) {
      draft.error = error;
      return;
    }
    const before = draft.before;
    if (!this.applyRule(index, before, value)) {
      draft.error = 'This rule changed while you were editing it. Reopen the card and try again.';
      return;
    }
    draft.before = json(value);
    draft.value = structuredClone(value);
    draft.rawDirty = false;
    draft.error = '';
    if (raw && draft.before !== before) draft.appliedUndo = this.editor.structureUndo;
    this.newRule = false;
  }
}
