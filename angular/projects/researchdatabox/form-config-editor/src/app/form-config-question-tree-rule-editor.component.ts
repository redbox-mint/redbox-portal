import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, Output } from '@angular/core';
import { isObject } from './form-config-draft';
import {
  candidatesForRule,
  editableTreeRule,
  shortTreeAnswer,
  type TreeCondition,
  type TreeGroup,
  type TreeRule,
} from './form-config-question-tree-edit';
import { compileTreeCondition, treeAnyCondition, type DisplayCondition } from './form-config-question-tree-rule';
import { questionLabel, type TreeInspection, type TreeQuestion } from './form-config-question-tree';

@Component({
  selector: 'form-config-question-tree-rule-editor',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './form-config-question-tree-rule-editor.component.html',
  styleUrls: ['./form-config-question-tree-edit.scss', './form-config-question-tree-rule-editor.component.scss'],
})
export class FormConfigQuestionTreeRuleEditor {
  @Input({ required: true }) tree!: TreeInspection;
  @Input({ required: true }) question!: TreeQuestion;
  @Input({ required: true }) rule!: TreeRule;
  @Output() readonly changed = new EventEmitter<{ rule: TreeRule; message: string; advanced: boolean }>();

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly short = shortTreeAnswer;
  readonly pathNumber = (index: number) => index + 1;
  childPath(path: number[], index: number): number[] {
    return [...path, index];
  }
  validSource(id: string): boolean {
    return this.options.some(option => option.definition.id === id);
  }
  readonly questionLabel = questionLabel;
  raw = '';
  error = '';

  get canEdit(): boolean {
    return editableTreeRule(this.rule);
  }
  get always(): boolean {
    return this.rule.op === 'true' || !Object.keys(this.rule).length;
  }
  get options(): TreeQuestion[] {
    return candidatesForRule(this.tree, this.question.index);
  }
  get json(): string {
    return JSON.stringify(this.question.definition.rules, null, 2);
  }
  private get virtualRoot(): boolean {
    return !!this.displayCondition(this.rule);
  }
  get root(): TreeGroup | undefined {
    if (this.always) return undefined;
    return this.virtualRoot ? { op: 'or', args: [this.rule] } : (this.rule as TreeGroup);
  }

  displayCondition(rule: TreeRule): DisplayCondition | undefined {
    if (rule.op === 'or' && rule.args.length === 1) {
      const first = rule.args[0];
      if (first.op === 'in' && !first.a.length) return { ...first, op: 'any' };
    }
    return treeAnyCondition(rule) ?? ('q' in rule ? rule : undefined);
  }

  change(rule: TreeRule, message: string, focus?: string): void {
    this.raw = '';
    this.error = '';
    this.changed.emit({
      rule,
      message: rule.op === 'true' && !this.always ? 'Q' + (this.question.index + 1) + ' now always shows.' : message,
      advanced: focus === 'qt-rule-advanced',
    });
    if (!focus) return;
    this.cdr.detectChanges();
    (
      this.element.nativeElement.querySelector<HTMLElement>('[id="' + focus + '"]') ??
      this.element.nativeElement.querySelector<HTMLElement>('#qt-rule-always')
    )?.focus();
  }

  toggleAlways(checked: boolean): void {
    this.change(
      checked ? { op: 'true' } : { op: 'or', args: [] },
      checked ? 'Question always shown.' : 'Conditional rule enabled.'
    );
  }

  update(path: number[], replacement: TreeRule | undefined): void {
    const id = path.join('-');
    const parent = path.slice(0, -1);
    const removesGroup = !replacement && !!path.length && this.groupAt(parent)?.args.length === 1;
    const original = this.at(path);
    const message = replacement
      ? 'Visibility rule updated.'
      : removesGroup
        ? 'Condition removed. Empty group removed.'
        : original && 'args' in original && !this.displayCondition(original)
          ? 'Sub-group removed.'
          : 'Condition removed.';
    const rule = this.replace(this.root!, path, replacement) ?? { op: 'true' };
    let focus: string | undefined;
    if (!replacement) {
      const remainingParent = removesGroup && parent.length ? parent.slice(0, -1) : parent;
      focus = 'qt-rule-add-' + (remainingParent.join('-') || 'root');
    } else if (!original) focus = 'qt-rule-question-' + id;
    this.change(
      this.virtualRoot && rule.op === 'or' && rule.args.length === 1 && path.length === 1 && replacement
        ? rule.args[0]
        : rule,
      message,
      focus
    );
  }

  groupAt(path: number[]): TreeGroup | undefined {
    const node = this.at(path);
    return node && 'args' in node ? node : undefined;
  }

  private at(path: number[]): TreeRule | undefined {
    return path.reduce<TreeRule | undefined>(
      (node, row) => (node && 'args' in node ? node.args[row] : undefined),
      this.root
    );
  }

  private replace(node: TreeRule, path: number[], replacement: TreeRule | undefined): TreeRule | undefined {
    if (!path.length) return replacement;
    if (!('args' in node)) return node;
    const [row, ...rest] = path;
    const args = [...node.args];
    const child = args[row] ? this.replace(args[row], rest, replacement) : replacement;
    if (child) args[row] = child;
    else args.splice(row, 1);
    return args.length || replacement ? { ...node, args } : undefined;
  }

  add(path: number[], group: boolean): void {
    if (!this.options.length) return;
    const parent = this.groupAt(path)!;
    const condition: TreeCondition = { op: 'in', q: '', a: [] };
    const next: TreeRule = group ? { op: 'and', args: [condition] } : condition;
    const rule = this.replace(this.root!, path, { ...parent, args: [...parent.args, next] })!;
    this.change(
      rule,
      group ? 'Sub-group added.' : 'Condition added.',
      'qt-rule-question-' + [...path, parent.args.length, ...(group ? [0] : [])].join('-')
    );
  }

  source(rule: DisplayCondition) {
    return this.tree.questions.find(question => question.definition.id === rule.q);
  }

  pick(path: number[], rule: DisplayCondition, id: string): void {
    const source = this.options.find(question => question.definition.id === id);
    if (!source || (rule.op === 'any' && !source.answers.length)) return;
    this.update(path, this.condition({ ...rule, q: id, a: [] }));
  }

  operator(path: number[], rule: DisplayCondition, op: DisplayCondition['op']): void {
    if (rule.op === op) return;
    this.update(path, this.condition({ ...rule, op }));
  }

  private condition(rule: DisplayCondition): TreeRule {
    // An empty "any" needs a source while the user is choosing replacement chips.
    return rule.op === 'any' && !rule.a.length
      ? { op: 'or', args: [{ op: 'in', q: rule.q, a: [] }] }
      : compileTreeCondition(rule);
  }

  chip(path: number[], rule: DisplayCondition, value: string): void {
    const a = rule.a.includes(value) ? rule.a.filter(item => item !== value) : [...rule.a, value];
    this.update(path, this.condition({ ...rule, a }));
  }

  /**
   * Advanced stores the authored rule object. Construction and the working-copy inspection
   * decide whether the form can use it.
   */
  applyRaw(): void {
    try {
      const value: unknown = JSON.parse(this.raw);
      if (!isObject(value)) throw new Error();
      this.change(value as unknown as TreeRule, 'Advanced rule updated.', 'qt-rule-advanced');
    } catch {
      this.error = 'Enter a JSON object for the rule.';
    }
  }
}
