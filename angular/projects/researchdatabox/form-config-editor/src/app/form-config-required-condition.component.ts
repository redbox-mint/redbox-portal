import { Component, EventEmitter, Input, Output, inject, type OnChanges } from '@angular/core';
import { requiredPredicates, requiredWhenFromRule, type RequiredWhen } from '@researchdatabox/sails-ng-common';
import type { Node, Validator } from './form-config-draft';
import { FormConfigRuleBuilder, type BuilderEditor } from './form-config-rule-builder.component';
import { FormConfigRuleChoices } from './form-config-rule-choices';
import { describeConditions, recognisePair, writesTo } from './form-config-rule-builder';

@Component({
  selector: 'form-config-required-condition',
  standalone: true,
  imports: [FormConfigRuleBuilder],
  providers: [FormConfigRuleChoices],
  template: `
    <p>{{ description }}</p>
    @if (otherStrict) {
      <p>Another Required validator still applies in its own validation groups.</p>
    }
    @if (!open) {
      <div class="fc-inline">
        <button type="button" [id]="controlId" (click)="start(rule.requiredWhen)" [disabled]="editor.workbenchDisabled">
          {{ rule.requiredWhen === undefined ? 'Required only when…' : 'Edit condition' }}
        </button>
        @if (copy; as offer) {
          <button type="button" (click)="start(offer.condition)" [disabled]="editor.workbenchDisabled">
            {{ offer.label }}
          </button>
        }
        @if (rule.requiredWhen !== undefined) {
          <button type="button" (click)="apply(undefined)" [disabled]="editor.workbenchDisabled">
            Remove condition
          </button>
        }
      </div>
    } @else {
      @defer (when open) {
        <form-config-rule-builder
          [editor]="editor"
          [node]="node"
          kind="show-when"
          [requiredIndex]="index"
          [initialCondition]="initial"
          [applyCondition]="apply"
          [close]="close"
        ></form-config-rule-builder>
      }
    }
  `,
})
export class FormConfigRequiredCondition implements OnChanges {
  @Input({ required: true }) editor!: BuilderEditor;
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) rule!: Validator;
  @Input({ required: true }) index!: number;
  @Input() review?: RequiredWhen;
  @Output() readonly closed = new EventEmitter<void>();

  private readonly choices = inject(FormConfigRuleChoices);
  open = false;
  initial?: RequiredWhen;
  private lastReview?: RequiredWhen;

  get controlId(): string {
    return 'fc-required-condition-' + this.index;
  }

  ngOnChanges(): void {
    if (this.review !== this.lastReview && this.review !== undefined) this.start(this.review);
    this.lastReview = this.review;
  }

  get otherStrict(): boolean {
    return (
      this.node.definition.model?.config?.validators?.some(
        rule =>
          rule !== this.rule &&
          rule.class === 'required' &&
          rule.requiredWhen === undefined &&
          (rule.config as { required?: unknown } | undefined)?.required !== false
      ) ?? false
    );
  }

  get description(): string {
    if (this.rule.requiredWhen === undefined) return 'Always required in its validation groups';
    const predicates = requiredPredicates(this.rule.requiredWhen);
    if (!predicates) return 'Required condition needs review.';
    return (
      'Required only when ' +
      describeConditions(
        predicates.map(predicate => ({
          path: predicate.sourcePath,
          comparison: predicate.operator,
          answer: predicate.value,
        })),
        this.node,
        this.editor,
        this.choices
      ) +
      '.'
    );
  }

  get copy(): { condition: RequiredWhen; label: string } | undefined {
    const rules = this.node.definition.expressions ?? [];
    const writers = rules.flatMap((rule, i) => (writesTo(rule, 'show-when') ? [i] : []));
    if (writers.length !== 2 || writers[1] !== writers[0] + 1) return;
    const pair = recognisePair(this.node, this.editor.allNodes, writers[0]);
    if (pair?.effect === 'show-when') {
      const condition = requiredWhenFromRule(pair.conditions);
      if (condition && JSON.stringify(condition) !== JSON.stringify(this.rule.requiredWhen))
        return { condition, label: 'Use the same condition as Show when' };
    }
    if (pair?.effect === 'hide-when' && pair.conditions.length === 1 && pair.conditions[0].comparison === 'is-not') {
      const condition = requiredWhenFromRule([{ ...pair.conditions[0], comparison: 'is' }]);
      if (condition && JSON.stringify(condition) !== JSON.stringify(this.rule.requiredWhen))
        return { condition, label: 'Use the condition that shows this field' };
    }
    return undefined;
  }

  start(condition: RequiredWhen | undefined): void {
    this.initial = condition;
    this.open = true;
  }

  readonly close = (): void => {
    this.open = false;
    this.closed.emit();
    this.editor.focusElement(this.controlId, { defer: true });
  };

  readonly apply = (value: RequiredWhen | undefined): void => {
    const rule = this.rule;
    const before = rule.requiredWhen;
    if (JSON.stringify(before) !== JSON.stringify(value)) {
      this.editor.commitStructure(
        {
          kind: 'Required condition',
          undoControl: this.controlId,
          focus: this.node.definition,
          undoFocus: this.node.definition,
          message: value === undefined ? 'Removed Required condition.' : 'Applied Required condition.',
          undoMessage: 'Required condition change undone.',
          apply: () => {
            if (value === undefined) delete rule.requiredWhen;
            else rule.requiredWhen = value;
            return () => {
              if (before === undefined) delete rule.requiredWhen;
              else rule.requiredWhen = before;
            };
          },
        },
        false
      );
    }
    this.close();
  };
}
