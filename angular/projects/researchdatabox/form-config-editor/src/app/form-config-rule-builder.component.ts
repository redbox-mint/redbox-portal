import {
  afterNextRender,
  ChangeDetectorRef,
  Component,
  inject,
  Injector,
  Input,
  type OnInit,
  type OnDestroy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  requiredPredicates,
  requiredSourceKind,
  requiredWhenFromRule,
  type RequiredWhen,
  ruleComparisons,
  ruleLookup,
  ruleTest,
  ruleValueKind,
  type GeneratedRuleCondition,
  type RuleAnswer,
  type RuleComparison,
  type RuleEffect,
  type RuleProjectionPreflight,
} from '@researchdatabox/sails-ng-common';
import { FormConfigFieldCombobox, type FieldOption, type FieldOptions } from './form-config-field-combobox.component';
import { FormConfigApiService, type FormCheck } from './form-config-api.service';
import { draftText, isObject, json, outline, readPointer, type Definition, type Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigRuleChoices } from './form-config-rule-choices';
import {
  authoredRuleSummary,
  describeLegacyPredicate,
  legacyRulePredicates,
  type RuleSummary,
} from './form-config-rule-edit';
import {
  answerPath,
  applyPlan,
  calculationFormula,
  calculationStarter,
  comparisons,
  conditionDescription,
  effects,
  generatedRuleSummary,
  hasCalculationCycle,
  makePair,
  mountedModes,
  nameSlug,
  permitted,
  recognisePair,
  ruleName,
  ruleSentence,
  ruleSource,
  sourceShape,
  writesTo,
  type GeneratedPair,
  type RulePlan,
} from './form-config-rule-builder';

export type BuilderKind = RuleEffect | 'calculate';
export type BuilderEditor = Pick<
  FormConfigEditorComponent,
  | 'allNodes'
  | 'answerKinds'
  | 'arrangementLabel'
  | 'catalog'
  | 'catalogItem'
  | 'choiceLabel'
  | 'choiceOptions'
  | 'choiceStoredCode'
  | 'configuration'
  | 'detail'
  | 'workbenchDisabled'
  | 'expressionsError'
  | 'mode'
  | 'role'
  | 'additionalRoles'
  | 'visibilityLocation'
  | 'visibilityCounterparts'
  | 'clearExpressionText'
  | 'commitStructure'
  | 'focusElement'
  | 'showInPreview'
  | 'rules'
>;

interface Condition {
  source?: Node;
  missing?: string;
  comparison: RuleComparison;
  answer?: RuleAnswer;
}

interface ReviewRow {
  index: number;
  names: string[];
  remove: boolean;
  pair?: GeneratedPair;
}

interface BuilderPatch {
  node: Node;
  expressions: Record<string, unknown>[];
  component?: Definition['component'];
  model?: Definition['model'];
  layout?: Definition['layout'];
}

@Component({
  selector: 'form-config-rule-builder',
  standalone: true,
  imports: [FormsModule, FormConfigFieldCombobox],
  templateUrl: './form-config-rule-builder.component.html',
  styleUrls: ['./form-config-rules-panel.component.scss', './form-config-rule-builder.component.scss'],
})
export class FormConfigRuleBuilder implements OnInit, OnDestroy {
  @Input({ required: true }) editor!: BuilderEditor;
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) kind!: BuilderKind;
  @Input() index?: number;
  @Input() requiredIndex?: number;
  @Input() initialCondition?: RequiredWhen;
  @Input() applyCondition?: (value: RequiredWhen) => void;
  get required(): boolean {
    return this.requiredIndex !== undefined;
  }
  @Input() lockOnly = false;
  @Input() advanced?: (seed?: Record<string, unknown>) => void;
  @Input({ required: true }) close!: (applied: boolean, source?: Node) => void;

  private readonly api = inject(FormConfigApiService);
  private readonly ruleChoices = inject(FormConfigRuleChoices);
  private readonly injector = inject(Injector);
  private readonly cdr = inject(ChangeDetectorRef);
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private snapshot = '';
  private projection = '';
  private selectedProjection = false;
  private pairedProjection = false;
  private calculation = '';
  private original = '';
  private sourceCache?: { nodes: Node[]; context: string; rows: Map<Node, { path?: string[]; reason: string }> };
  private editedPair?: ReturnType<typeof recognisePair>;
  readonly comparisonLabels = comparisons;
  conditions: Condition[] = [{ comparison: 'is' }];
  template = '';
  starter = 'reference';
  disabled = false;
  mayDisable = false;
  overwriteReviewed = false;
  checking = false;
  applying = false;
  checkingProjection = false;
  projectionReason = '';
  error = '';
  review?: { plans: RulePlan[]; both: boolean; groups: Array<{ node: Node; rows: ReviewRow[] }> };
  private writeSnapshot = '';

  ngOnInit(): void {
    this.original = json(this.node.definition);
    if (this.required) {
      const predicates = requiredPredicates(this.initialCondition);
      if (predicates)
        this.conditions = predicates.map(predicate => ({
          source: ruleSource(this.editor.allNodes, predicate.sourcePath, 'edit', this.roles),
          comparison: predicate.operator,
          answer: predicate.value,
        }));
    } else if (this.kind === 'calculate') {
      const config = this.index === undefined ? undefined : this.node.definition.expressions?.[this.index]?.['config'];
      this.template = isObject(config) ? draftText(config['template'] ?? '') : '';
      if (this.template && !this.lockOnly) {
        const rule = this.node.definition.expressions?.[this.index!];
        const basic = calculationStarter(
          rule,
          this.editor.allNodes.flatMap(node => {
            const path = answerPath(node);
            return path ? [path] : [];
          })
        );
        const source = basic && ruleSource(this.editor.allNodes, basic.path, this.mode, this.roles);
        this.conditions[0].source = source;
        this.starter = source ? basic!.starter : 'custom';
      }
      this.disabled =
        this.node.definition.model?.config?.['disabled'] === true ||
        this.node.definition.component.config?.['disabled'] === true ||
        this.node.definition.layout?.config?.['disabled'] === true;
    } else if (this.index !== undefined) {
      this.editedPair = recognisePair(this.node, this.editor.allNodes, this.index);
      if (this.editedPair)
        this.conditions = this.editedPair.conditions.map(test => {
          const source = ruleSource(this.editor.allNodes, test.path, this.mode, this.roles);
          return {
            source,
            missing: source ? undefined : test.path.at(-1),
            comparison: test.comparison,
            answer: test.answer,
          };
        });
    }
    this.changed();
    this.focus('heading');
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    this.generation++;
  }

  get title(): string {
    if (this.required) return 'Required only when';
    return this.kind === 'calculate'
      ? 'Calculate this field'
      : effects.find(effect => effect.value === this.kind)!.label;
  }

  get mode(): 'edit' | 'view' {
    if (this.required || this.kind === 'calculate' || this.kind === 'read-only-when') return 'edit';
    const modes = mountedModes(this.node);
    return modes.includes('edit') ? 'edit' : (modes[0] ?? this.editor.mode);
  }

  private get roles(): string[] {
    return [this.editor.role, ...this.editor.additionalRoles].filter(Boolean);
  }

  get idPrefix(): string {
    return this.required ? 'fc-required-builder-' + this.requiredIndex + '-' : 'fc-builder-';
  }

  private focus(id: string): void {
    afterNextRender(() => this.editor.focusElement(this.idPrefix + id, { location: true }), {
      injector: this.injector,
    });
  }

  private path(condition: Condition): string[] | undefined {
    return condition.source && this.currentSource(condition.source) && answerPath(condition.source);
  }

  private currentSource(node: Node): Node | undefined {
    return this.editor.allNodes.find(entry => entry.definition === node.definition && entry.pointer === node.pointer);
  }

  private get sourceRows() {
    const { allNodes } = this.editor;
    const mode = this.mode;
    const roles = this.roles;
    const context = json([mode, roles]);
    if (this.sourceCache?.nodes === allNodes && this.sourceCache.context === context) return this.sourceCache.rows;
    const rows = new Map<Node, { path?: string[]; reason: string }>();
    const bindings = new Map<string, number>();
    const target = json(answerPath(this.node));
    for (const node of allNodes) {
      const path = answerPath(node);
      const key = json(path);
      const available = permitted(node, mode, roles);
      if (available && path) bindings.set(key, (bindings.get(key) ?? 0) + 1);
      const reason =
        node.definition === this.node.definition || (!!path && key === target)
          ? 'This field'
          : node.pointer.includes('/elementTemplate')
            ? 'Each row has its own answer. Choose a field with a single answer.'
            : !path
              ? 'Has no stored answer'
              : this.required && !requiredSourceKind(node.definition)
                ? 'Unsupported or disabled stored answer'
                : !ruleValueKind(node.definition) && this.kind !== 'calculate'
                  ? 'Unsupported answer type'
                  : !available
                    ? 'Unavailable in this mode or role'
                    : '';
      rows.set(node, { path, reason });
    }
    for (const row of rows.values()) {
      if (!row.reason && (bindings.get(json(row.path)) ?? 0) !== 1)
        row.reason = 'More than one field uses this answer path';
    }
    this.sourceCache = { nodes: allNodes, context, rows };
    return rows;
  }

  unavailable(source: Node): string {
    const current = this.currentSource(source);
    return (current && this.sourceRows.get(current)?.reason) ?? 'Field unavailable';
  }

  readonly sourceOptions = (query: string): FieldOptions => {
    const groups = new Map<string, FieldOption[]>();
    const rows = this.sourceRows;
    const labels = this.editor.allNodes.map(node => this.editor.arrangementLabel(node));
    const counts = new Map<string, number>();
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    const matches = this.editor.allNodes.flatMap((node, index) => {
      if (rows.get(node)?.reason && !mountedModes(node).includes('edit')) return [];
      const title = labels[index];
      const section = node.parent ? this.editor.visibilityLocation(node.parent) : 'Form root';
      const labelMatch = title.toLowerCase().includes(query);
      const nameMatch = node.definition.name?.toLowerCase().includes(query);
      return labelMatch || nameMatch || section.toLowerCase().includes(query)
        ? [{ node, title, section, labelMatch, nameMatch }]
        : [];
    });
    const direct = matches.filter(match => match.labelMatch);
    const named = matches.filter(match => match.nameMatch);
    const visible = direct.length ? direct : named.length ? named : matches;
    let skipped = 0;
    for (const { node, title, section } of visible) {
      const row = rows.get(node);
      if (!row?.path) {
        skipped++;
        continue;
      }
      const modes = mountedModes(node)
        .map(mode => (mode === 'edit' ? 'Edit' : 'View'))
        .join(' and ');
      const label = (counts.get(title) ?? 0) > 1 ? [title, modes].filter(Boolean).join(' · ') : title;
      const entries = groups.get(section) ?? [];
      entries.push({ name: node.pointer, label, reason: row.reason });
      groups.set(section, entries);
    }
    return {
      skipped,
      groups: [...groups].map(([label, entries]) => {
        const counts = new Map<string, number>();
        for (const entry of entries) counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);
        return {
          label,
          entries: entries.map(entry => {
            if (counts.get(entry.label) === 1) return entry;
            const name = this.editor.allNodes.find(node => node.pointer === entry.name)?.definition.name;
            return name ? { ...entry, label: entry.label + ' · ' + name } : entry;
          }),
        };
      }),
    };
  };

  selectSource(condition: Condition, pointer: string): void {
    const source = this.editor.allNodes.find(item => item.pointer === pointer);
    if (!source || this.unavailable(source)) return;
    if (source === condition.source) return;
    condition.source = source;
    condition.missing = undefined;
    condition.answer = undefined;
    condition.comparison = this.availableComparisons(condition)[0] ?? 'is';
    if (this.kind === 'calculate' && !this.lockOnly) this.useStarter();
    else this.changed();
  }

  addCondition(): void {
    if (this.conditions.length >= 3) return;
    this.conditions.push({ comparison: 'is' });
    this.changed();
    this.focus('source-' + (this.conditions.length - 1));
  }

  removeCondition(index: number): void {
    this.conditions.splice(index, 1);
    this.changed();
    this.focus('source-' + Math.max(0, index - 1));
  }

  availableComparisons(condition: Condition): RuleComparison[] {
    const kind = ruleValueKind(condition.source?.definition);
    const comparisons = kind ? ruleComparisons(kind) : [];
    return this.required
      ? comparisons.filter(comparison => comparison === 'is' || comparison === 'includes')
      : comparisons;
  }

  selectComparison(condition: Condition, comparison: RuleComparison): void {
    condition.comparison = comparison;
    if (!this.hasAnswer(condition)) condition.answer = undefined;
    this.changed();
  }

  hasAnswer(condition: Condition): boolean {
    return condition.comparison !== 'empty' && condition.comparison !== 'not-empty';
  }

  answerType(condition: Condition): string {
    const definition = condition.source?.definition;
    const kind = ruleValueKind(definition);
    if (kind === 'date') return 'date';
    if (kind === 'number' || definition?.component.config?.['type'] === 'number') return 'number';
    return 'text';
  }

  changeAnswer(condition: Condition, value: RuleAnswer | null): void {
    condition.answer = value ?? undefined;
    this.changed();
  }

  choiceStatus(condition: Condition): '' | 'loading' | 'literal' {
    const definition = condition.source?.definition;
    if (
      !definition ||
      !['CheckboxInputComponent', 'CheckboxTreeComponent', 'DropdownInputComponent', 'RadioInputComponent'].includes(
        definition.component.class
      ) ||
      ruleValueKind(definition) === 'boolean'
    )
      return '';
    const choices = this.ruleChoices.vocabularyChoices(definition, this.editor);
    if (choices === 'loading') return 'loading';
    if (choices === 'unavailable' || (!choices && !this.editor.choiceOptions(definition).length)) return 'literal';
    return '';
  }

  answerChoices(condition: Condition) {
    return this.ruleChoices.choices(condition.source?.definition, this.editor, condition.answer);
  }

  get unfinishedCondition(): string {
    if (this.conditions.some(condition => !condition.source)) return 'Choose a source field to finish this rule.';
    if (this.conditions.some(condition => this.unavailable(condition.source!)))
      return 'Choose an available source field to finish this rule.';
    if (this.conditions.some(condition => this.hasAnswer(condition) && condition.answer === undefined))
      return 'Choose or enter an answer to finish this rule.';
    return this.tests() ? '' : 'Check the comparison and answer to finish this rule.';
  }

  get sentence(): string {
    const unfinished = this.unfinishedCondition;
    if (unfinished) return unfinished;
    const parts = this.conditions.map(condition => {
      const choice = this.answerChoices(condition).find(option => option.code === condition.answer);
      return conditionDescription(
        this.editor.arrangementLabel(condition.source!),
        condition.comparison,
        condition.answer,
        choice?.label
      );
    });
    if (this.required) return `${this.title} ${parts.join(' and ')}.`;
    return this.kind === 'calculate' ? this.title : ruleSentence(this.kind, parts.join(' and '));
  }

  private tests(conditions = this.conditions, requireUsableSources = true): GeneratedRuleCondition[] | undefined {
    const tests: GeneratedRuleCondition[] = [];
    for (const condition of conditions) {
      const path = this.path(condition);
      const source = condition.source;
      const kind = ruleValueKind(source?.definition);
      if (
        !source ||
        !path ||
        !kind ||
        !this.availableComparisons(condition).includes(condition.comparison) ||
        (requireUsableSources &&
          (this.unavailable(source) || sourceShape(this.editor.allNodes, path, this.mode, this.roles) !== kind))
      )
        return;
      const answer = condition.answer;
      if (this.hasAnswer(condition)) {
        if (answer === undefined || typeof answer !== (kind === 'boolean' || kind === 'number' ? kind : 'string'))
          return;
        if (kind === 'number' && !Number.isFinite(answer)) return;
        if (kind === 'date') {
          if (typeof answer !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(answer)) return;
          const day = new Date(answer + 'T00:00:00Z');
          if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== answer) return;
        }
      }
      tests.push({ path, kind, comparison: condition.comparison, ...(this.hasAnswer(condition) && { answer }) });
    }
    return tests;
  }

  useAdvanced(): void {
    if (this.kind === 'calculate') return;
    const tests = this.conditions.flatMap(condition => this.tests([condition], false) ?? []);
    const [seed] = makePair(this.kind, '', tests);
    if (!tests.length || !isObject(seed['config'])) {
      this.advanced?.();
      return;
    }
    const config = seed['config'];
    // A unitary template leaves the opposite state alone when the condition stops matching.
    config['condition'] = tests.map(ruleTest).join(' and ');
    this.advanced?.(seed);
  }

  usesTreeCodes(condition: Condition): boolean {
    return ruleValueKind(condition.source?.definition) === 'tree';
  }

  get canTrim(): boolean {
    return ruleValueKind(this.conditions[0].source?.definition) === 'string';
  }

  useStarter(): void {
    const path = this.path(this.conditions[0]);
    if (!path) return;
    if (this.starter === 'trim' && !this.canTrim) this.starter = 'reference';
    if (this.starter !== 'custom')
      this.template = calculationFormula(path, this.starter === 'trim' ? 'trim' : 'reference');
    this.changed();
  }

  editTemplate(value: string): void {
    this.template = value;
    this.starter = 'custom';
    this.changed();
  }

  insert(field: HTMLTextAreaElement): void {
    const path = this.path(this.conditions[0]);
    if (!path) return;
    const from = field.selectionStart;
    const token = ruleLookup(path);
    this.editTemplate(field.value.slice(0, from) + token + field.value.slice(field.selectionEnd));
    afterNextRender(
      () => {
        field.focus();
        field.setSelectionRange(from + token.length, from + token.length);
      },
      { injector: this.injector }
    );
  }

  private otherVersion(): Node | undefined {
    if (mountedModes(this.node).length === 2) return this.node;
    const binding = this.editor
      .visibilityCounterparts(this.node)
      .filter(display => mountedModes(display.node).length === 1 && !mountedModes(display.node).includes(this.mode));
    return binding.length === 1 ? binding[0].node : undefined;
  }

  plans(both: boolean): RulePlan[] {
    const other = both ? this.otherVersion() : undefined;
    const nodes = other && other !== this.node ? [this.node, other] : [this.node];
    return nodes.map(node => {
      const rules = node.definition.expressions ?? [];
      let replace = node === this.node ? this.index : undefined;
      if (node !== this.node && this.editedPair) {
        const paired = rules.findIndex((_rule, index) => {
          const pair = recognisePair(node, this.editor.allNodes, index);
          return pair?.name === this.editedPair?.name && json(pair) === json(this.editedPair);
        });
        if (paired >= 0) replace = paired;
      }
      const remove = rules.flatMap((rule, index) =>
        !this.lockOnly &&
        writesTo(rule, this.kind) &&
        index !== replace &&
        (this.kind === 'calculate' || index !== (replace ?? -2) + 1)
          ? [index]
          : []
      );
      return { node, replace, remove };
    });
  }

  private pairPatches(plans: RulePlan[], tests: GeneratedRuleCondition[], editOnly = false): BuilderPatch[] {
    if (this.kind === 'calculate') return [];
    const occupied = plans.flatMap(plan =>
      (plan.node.definition.expressions ?? []).filter(
        (_rule, index) => index !== plan.replace && index !== (plan.replace ?? -2) + 1
      )
    );
    const base =
      this.editedPair?.name ??
      [
        this.kind,
        nameSlug(this.editor.arrangementLabel(this.conditions[0].source!)),
        ...(tests.length > 1 ? ['conditions'] : []),
      ]
        .filter(Boolean)
        .join('-');
    const rules = makePair(this.kind, ruleName(occupied, base, true), tests, editOnly);
    return plans.map(plan => ({ node: plan.node, expressions: applyPlan(plan, rules, 2) }));
  }

  private calculatedPatch(plan: RulePlan, disabled: boolean): BuilderPatch {
    const definition = plan.node.definition;
    const rule = plan.replace === undefined ? undefined : definition.expressions?.[plan.replace];
    const title = nameSlug(this.editor.arrangementLabel(this.node)) || 'field';
    const name = rule?.['name'] ?? ruleName(definition.expressions ?? [], 'calculate-' + title, false);
    const expressions = this.lockOnly
      ? (definition.expressions ?? [])
      : applyPlan(
          plan,
          [
            {
              ...rule,
              name,
              config: { target: 'model.value', template: this.template, runOnFormReady: true },
            },
          ],
          1
        );
    const component = { ...definition.component, config: { ...definition.component.config } };
    if (!disabled) component.config['readonly'] = true;
    const modelClass = definition.model?.class ?? this.editor.catalogItem(definition.component.class)?.modelClass;
    const model =
      definition.model || (disabled && modelClass)
        ? { class: modelClass!, config: { ...definition.model?.config } }
        : undefined;
    if (disabled && model) model.config['disabled'] = true;
    else if (model?.config) delete model.config['disabled'];
    if (component.config['disabled'] === true) delete component.config['disabled'];
    const layout =
      definition.layout?.config?.['disabled'] === true
        ? { ...definition.layout, config: { ...definition.layout.config } }
        : undefined;
    if (layout?.config) delete layout.config['disabled'];
    return { node: plan.node, expressions, component, model, layout };
  }

  private candidate(patches: BuilderPatch[]): unknown {
    const candidate = structuredClone(this.editor.configuration);
    for (const patch of patches) {
      const definition = readPointer(candidate, patch.node.pointer) as Definition;
      definition.expressions = structuredClone(patch.expressions);
      if (patch.layout) definition.layout = structuredClone(patch.layout);
      if (patch.component) definition.component = structuredClone(patch.component);
      if (patch.model) definition.model = structuredClone(patch.model);
    }
    return candidate;
  }

  changed(): void {
    this.error = '';
    this.review = undefined;
    this.overwriteReviewed = false;
    this.projection = this.calculation = this.projectionReason = '';
    this.selectedProjection = this.pairedProjection = false;
    this.mayDisable = false;
    clearTimeout(this.timer);
    const generation = ++this.generation;
    const tests = this.kind === 'calculate' ? undefined : this.tests();
    this.checking = this.kind === 'calculate' && !!this.template.trim();
    this.checkingProjection = !!tests;
    if (this.checking || this.checkingProjection) {
      this.timer = setTimeout(() => void this.preflight(generation, tests), 240);
    }
  }

  private async preflight(generation: number, tests?: GeneratedRuleCondition[]): Promise<void> {
    const form = this.editor.detail;
    if (!form) {
      this.checking = this.checkingProjection = false;
      return;
    }
    this.snapshot = json(this.editor.configuration);
    const snapshot = this.snapshot;
    const roles = this.roles;
    const mode = this.mode;
    try {
      if (tests && this.required) {
        const condition = requiredWhenFromRule(tests);
        if (!condition) return;
        const candidate = structuredClone(this.editor.configuration);
        const target = readPointer(candidate, this.node.pointer) as Definition;
        target.model!.config!.validators![this.requiredIndex!].requiredWhen = condition;
        const result = await this.api.validate(form.name, candidate);
        if (generation !== this.generation) return;
        const pointer = this.node.pointer + '/model/config/validators/' + this.requiredIndex;
        const finding = result.findings.find(
          item =>
            item.pointer === pointer &&
            (item.code === 'invalid-required-condition' || item.code === 'rule-answer-unavailable')
        );
        this.projectionReason = finding?.message ?? '';
        this.projection = json([snapshot, roles, mode, tests]);
        this.selectedProjection = !finding;
      } else if (tests) {
        const plans = this.plans(this.kind !== 'read-only-when');
        const patches = this.pairPatches(plans, tests);
        const target = plans.find(plan => mountedModes(plan.node).includes('edit'))?.node;
        const view =
          this.kind === 'read-only-when'
            ? undefined
            : plans.find(plan => mountedModes(plan.node).includes('view'))?.node;
        const first = patches[0].expressions.find(rule => !this.node.definition.expressions?.includes(rule));
        if ((!target && !view) || typeof first?.['name'] !== 'string') return;
        const request: RuleProjectionPreflight = {
          kind: 'rule-projection',
          roles,
          sources: tests.map(({ path, kind }) => ({ path, kind })),
          target: { edit: target?.pointer, view: view?.pointer, name: first['name'] },
        };
        const result = await this.api.validate(form.name, this.candidate(patches), request);
        if (generation !== this.generation) return;
        this.projectionReason = result.findings
          .filter(finding => finding.code !== 'rule-projection-unavailable-view' || !target || mode === 'view')
          .map(finding => finding.message)
          .join(' ');
        this.projection = json([snapshot, roles, mode, tests]);
        this.selectedProjection = !result.findings.some(
          finding => finding.code === 'rule-projection-unavailable-' + mode
        );
        this.pairedProjection = !!target && !!view && !result.findings.length;
      } else {
        const patch = this.calculatedPatch(this.plans(false)[0], false);
        const candidate = this.candidate([patch]);
        const result = await this.api.validate(form.name, candidate);
        if (generation !== this.generation) return;
        this.error = this.calculationError(candidate, result);
        this.mayDisable = result.answerKinds?.[this.node.pointer] === 'calculated' && !this.error;
        if (!this.error) this.calculation = snapshot;
        if (!this.mayDisable) this.disabled = false;
      }
    } catch {
      if (generation !== this.generation) return;
      if (tests) this.projectionReason = 'The Edit and View projections could not be checked.';
      else this.error = 'ReDBox could not check this calculation. Change the template to retry.';
    } finally {
      if (generation === this.generation) {
        this.checking = this.checkingProjection = false;
        this.cdr.markForCheck();
      }
    }
  }

  private calculationError(candidate: unknown, result: FormCheck): string {
    const prefix = this.node.pointer + '/expressions/';
    const missing = result.findings.find(
      finding => finding.code === 'rule-reference-missing' && finding.pointer.startsWith(prefix)
    );
    if (missing) return missing.message;
    if (
      result.findings.some(finding => finding.code === 'disabled-stored-answer' && finding.pointer.startsWith(prefix))
    )
      return 'Use Make read-only instead on the rules that disable this answer before applying a calculation.';
    const errors = result.findings.filter(finding => finding.severity === 'error');
    if (errors.length)
      return (
        errors.find(finding => finding.pointer.startsWith(this.node.pointer + '/expressions/'))?.message ??
        'Resolve configuration errors before applying this calculation.'
      );
    if (
      isObject(candidate) &&
      Array.isArray(candidate['componentDefinitions']) &&
      hasCalculationCycle(
        outline(candidate['componentDefinitions'] as Definition[]),
        result.rules?.uses ?? {},
        this.node.pointer
      )
    )
      return 'This calculation refers to this field, directly or through another calculation.';
    return '';
  }

  private get currentProjection(): boolean {
    return !!this.projection && this.projection === json([this.snapshot, this.roles, this.mode, this.tests()]);
  }

  get canApplyBoth(): boolean {
    return this.kind !== 'read-only-when' && this.pairedProjection && this.currentProjection;
  }

  get pairedWriteLocations(): string[] {
    return this.plans(true).map(plan => {
      const mode = plan.node === this.node ? this.mode : this.mode === 'edit' ? 'view' : 'edit';
      return this.editor.visibilityLocation(plan.node) + ' (' + (mode === 'edit' ? 'Edit' : 'View') + ' version)';
    });
  }

  get sharedVersion(): boolean {
    return this.kind !== 'calculate' && mountedModes(this.node).length === 2;
  }

  get editOnly(): boolean {
    return this.kind === 'read-only-when' || (this.sharedVersion && this.mode === 'edit' && !this.canApplyBoth);
  }

  get valid(): boolean {
    if (this.editor.workbenchDisabled || this.editor.expressionsError) return false;
    if (this.required) return this.selectedProjection && this.currentProjection;
    if (this.kind !== 'calculate') return this.selectedProjection && this.currentProjection;
    return !!this.calculation && !!this.template.trim() && (this.mayDisable || this.overwriteReviewed);
  }

  startApply(both: boolean): void {
    if (!this.valid || (both && !this.canApplyBoth) || (!both && this.sharedVersion && !this.editOnly)) return;
    if (this.required) {
      const tests = this.tests();
      const condition = tests && requiredWhenFromRule(tests);
      if (condition && json(this.editor.configuration) === this.snapshot) this.applyCondition?.(condition);
      return;
    }
    const plans = this.plans(both);
    if (plans.some(plan => plan.remove.length)) {
      this.openReview(plans, both);
    } else void this.apply(plans, both);
  }

  openReview(plans: RulePlan[], both: boolean): void {
    this.review = { plans, both, groups: plans.map(plan => ({ node: plan.node, rows: this.reviewRows(plan) })) };
    this.writeSnapshot = json(this.editor.configuration);
    this.focus('review');
  }

  cancelReview(): void {
    this.review = undefined;
    this.focus(!this.valid ? 'inspect-writers' : this.sharedVersion ? 'apply-both' : 'apply');
  }

  private writerName(node: Node, index: number): string {
    return draftText(node.definition.expressions?.[index]?.['name'] ?? 'Unnamed rule');
  }

  writerSummary(node: Node, row: ReviewRow): RuleSummary {
    return row.pair
      ? { lead: generatedRuleSummary(row.pair, node, this.editor, this.ruleChoices) }
      : authoredRuleSummary(node.definition.expressions?.[row.index], this.editor);
  }

  get droppedConditions(): string[] {
    const replacement = this.tests() ?? [];
    const dropped = new Set<string>();
    for (const group of this.review?.groups ?? []) {
      for (const row of group.rows) {
        if (!row.remove && !row.pair) continue;
        const predicates = row.pair?.conditions ?? legacyRulePredicates(group.node.definition.expressions?.[row.index]);
        for (const predicate of predicates) {
          if (
            !replacement.some(
              test =>
                json(test.path) === json(predicate.path) &&
                test.comparison === predicate.comparison &&
                test.answer === predicate.answer
            )
          ) {
            dropped.add(describeLegacyPredicate(predicate, this.editor));
          }
        }
      }
    }
    return [...dropped];
  }

  get reviewReason(): string {
    if (this.applying) return 'Applying the replacement…';
    if (this.checking || this.checkingProjection) return 'Wait while ReDBox checks the rule.';
    if (this.editor.workbenchDisabled || this.editor.expressionsError)
      return 'Resolve the configuration errors before replacing rules.';
    if (this.valid && (!this.review?.both || this.canApplyBoth)) return '';
    if (this.kind === 'calculate')
      return this.error || 'Return to the builder to check the calculation and review the overwrite.';
    return (
      this.unfinishedCondition ||
      this.projectionReason ||
      'Return to the builder to check where this rule can be applied.'
    );
  }

  get conflictingCount(): number {
    return this.review?.groups.reduce((count, group) => count + group.rows.filter(row => row.remove).length, 0) ?? 0;
  }

  get conflictAction(): string {
    return this.kind === 'calculate'
      ? 'this field’s value'
      : this.kind === 'read-only-when'
        ? 'whether this field can be edited'
        : 'whether this field is shown';
  }

  private reviewRows(plan: RulePlan): ReviewRow[] {
    const replacement =
      plan.replace === undefined ? [] : this.kind === 'calculate' ? [plan.replace] : [plan.replace, plan.replace + 1];
    const order = [...replacement, ...plan.remove].sort((a, b) => a - b);
    const rows: ReviewRow[] = [];
    for (let offset = 0; offset < order.length; offset++) {
      const index = order[offset];
      const remove = plan.remove.includes(index);
      const pair = recognisePair(plan.node, this.editor.allNodes, index);
      const names = [this.writerName(plan.node, index)];
      if (pair && order[offset + 1] === index + 1 && plan.remove.includes(index + 1) === remove) {
        names.push(this.writerName(plan.node, index + 1));
        offset++;
      }
      rows.push({ index, names, remove, pair });
    }
    return rows;
  }

  confirmReview(): void {
    if (this.reviewReason) return;
    if (this.review && this.writeSnapshot === json(this.editor.configuration)) {
      void this.apply(this.review.plans, this.review.both);
    } else {
      this.review = undefined;
      this.error = 'The draft changed during review. Review the current writers before applying.';
    }
  }

  private async apply(plans: RulePlan[], both: boolean): Promise<void> {
    if (!this.valid || this.applying) return;
    const snapshot = json(this.editor.configuration);
    const generation = this.generation;
    const isCurrent = () =>
      generation === this.generation &&
      snapshot === json(this.editor.configuration) &&
      this.editor.allNodes.some(node => node.definition === this.node.definition);
    const tests = this.tests();
    const isCalculation = this.kind === 'calculate';
    if (
      json(this.node.definition) !== this.original ||
      !isCurrent() ||
      (!isCalculation && snapshot !== this.snapshot) ||
      (isCalculation && snapshot !== this.calculation)
    ) {
      this.error = 'The draft changed. Reopen the builder to check the current rules.';
      return;
    }
    const patches = isCalculation
      ? [this.calculatedPatch(plans[0], this.disabled && this.mayDisable)]
      : this.pairPatches(plans, tests!, this.editOnly && !both);
    if (isCalculation && this.disabled) {
      this.applying = true;
      try {
        const candidate = this.candidate(patches);
        const result = await this.api.validate(this.editor.detail!.name, candidate);
        if (result.answerKinds?.[this.node.pointer] !== 'calculated' || !isCurrent()) {
          this.error = 'ReDBox could not confirm that this calculation can safely be disabled.';
          return;
        }
        this.error = this.calculationError(candidate, result);
        if (this.error) return;
      } catch {
        this.error = 'ReDBox could not check the disabled calculation. Try again.';
        return;
      } finally {
        this.applying = false;
        this.cdr.markForCheck();
      }
    }
    const previous = patches.map(({ node }) => ({
      node,
      expressions: node.definition.expressions,
      component: node.definition.component,
      model: node.definition.model,
      layout: node.definition.layout,
    }));
    const write = (patch: Omit<BuilderPatch, 'expressions'> & { expressions?: Definition['expressions'] }) => {
      const { node, expressions, component, model, layout } = patch;
      const definition = node.definition;
      if (expressions) definition.expressions = expressions;
      else delete definition.expressions;
      if (component) definition.component = component;
      if (model) definition.model = model;
      else if ('model' in patch) delete definition.model;
      if (layout) definition.layout = layout;
      this.editor.clearExpressionText(definition);
    };
    if (
      patches.every(
        (patch, index) =>
          json(patch.expressions) === json(previous[index].expressions) &&
          (!patch.component || json(patch.component) === json(previous[index].component)) &&
          (!patch.model || json(patch.model) === json(previous[index].model)) &&
          (!patch.layout || json(patch.layout) === json(previous[index].layout))
      )
    ) {
      this.close(false);
      return;
    }
    this.editor.commitStructure(
      {
        kind: 'rule',
        focus: this.node.definition,
        undoFocus: this.node.definition,
        undoControl: this.index === undefined ? 'fc-add-rule' : 'fc-rule-' + this.index,
        message:
          (isCalculation
            ? 'Calculation applied.'
            : both
              ? 'Rule applied in Edit and View.'
              : this.editOnly
                ? 'Rule applied in Edit only.'
                : 'Rule applied.') + ' Undo is available.',
        undoMessage: 'Restored the previous rules.',
        apply: () => {
          patches.forEach(write);
          return () => previous.forEach(write);
        },
      },
      false
    );
    this.close(true, this.conditions[0].source);
  }
}
