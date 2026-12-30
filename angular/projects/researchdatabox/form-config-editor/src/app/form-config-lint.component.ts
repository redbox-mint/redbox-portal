import { Component, EventEmitter, Input, Output } from '@angular/core';
import type { Finding } from './form-config-api.service';

export type LintGroup = { key: string; owner?: string; location: string; findings: Finding[] };

@Component({
  selector: 'form-config-lint',
  standalone: true,
  templateUrl: './form-config-lint.component.html',
  styles: `
    .fc-lint {
      border-top: 2px solid var(--dc-border);
      border-radius: 0 0 5px 5px;
      background: white;
      padding: 8px 16px;
    }
    .fc-lint-heading {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: space-between;
    }
  `,
})
export class FormConfigLint {
  @Input({ required: true }) groups: LintGroup[] = [];
  @Input({ required: true }) message!: (finding: Finding) => string;
  @Input() sourceError = '';
  @Input() checking = false;
  @Input() disabled = false;
  @Output() readonly related = new EventEmitter<Finding>();
  @Output() readonly jump = new EventEmitter<Finding>();
  @Output() readonly fix = new EventEmitter<Finding>();
  @Output() readonly fixAll = new EventEmitter<Finding[]>();

  get summary(): string {
    const warnings = this.groups.filter(group => group.findings[0].severity === 'warning');
    const errors = this.groups.length - warnings.length;
    const sources = warnings.reduce((count, group) => count + group.findings.length, 0);
    const owners = new Set(warnings.map(group => group.owner));
    const warningUnit =
      !owners.has(undefined) && owners.size === warnings.length
        ? warnings.length === 1
          ? 'field with warnings'
          : 'fields with warnings'
        : warnings.length === 1
          ? 'warning group'
          : 'warning groups';
    const totals = [];
    if (errors) totals.push(errors === 1 ? '1 error' : errors + ' errors');
    if (warnings.length)
      totals.push(`${warnings.length} ${warningUnit} (${sources} ${sources === 1 ? 'source' : 'sources'})`);
    return totals.join(' · ');
  }

  get repairs(): Finding[] {
    const unique = new Map<string, Finding>();
    for (const { findings } of this.groups) {
      const finding = findings.find(item => item.code === 'disabled-stored-answer' && item.fix === 'make-read-only');
      if (finding?.repair) unique.set(finding.repair.owner, finding);
    }
    return [...unique.values()];
  }

  groupMessage(findings: Finding[]): string {
    const first = findings[0];
    return first.code === 'unknown-translation' && findings.some(finding => finding.message !== first.message)
      ? 'Some translation keys are unavailable in this language.'
      : this.message(first);
  }
}
