import type { AbstractControl } from '@angular/forms';
import type { FormFieldCompMapEntry } from '@researchdatabox/portal-ng-common';
import {
  evaluateRequiredWhen,
  requiredPredicates,
  requiredSourceKind,
  type RequiredSource,
  type FormValidatorConfig,
} from '@researchdatabox/sails-ng-common';
import { merge, Subscription } from 'rxjs';

/** Bind conditions once all the rendered fields have registered their controls. */
export function bindRequiredConditions(
  form: AbstractControl,
  entries: FormFieldCompMapEntry[],
  applicability: WeakMap<AbstractControl, (rule: FormValidatorConfig) => boolean>,
  refreshControl: (entry: FormFieldCompMapEntry) => void,
  changed: () => void
): Subscription {
  const lifetime = new Subscription();
  const fields: FormFieldCompMapEntry[] = [];
  const visit = (items: FormFieldCompMapEntry[]) => {
    for (const entry of items) {
      fields.push(entry);
      if (entry.compConfigJson.component?.class !== 'RepeatableComponent')
        visit(entry.component?.formFieldCompMapEntries ?? []);
    }
  };
  visit(entries);
  const targets = fields.filter(entry =>
    entry.model?.validators.some(rule => rule.class === 'required' && Object.hasOwn(rule, 'requiredWhen'))
  );
  if (!targets.length) return lifetime;
  const sources = new Map<string, FormFieldCompMapEntry | undefined>();
  for (const field of fields) {
    const path = field.lineagePaths?.dataModel;
    if (!path?.length || !field.model) continue;
    const key = JSON.stringify(path);
    sources.set(key, sources.has(key) ? undefined : field);
  }
  const dependents = new Map<AbstractControl, Set<() => void>>();
  const pending = new Set<() => void>();
  for (const target of targets) {
    const control = target.model?.formControl;
    if (!control) continue;
    const validators = target.model!.validators;
    const binding = (path: string[]) => {
      const field = sources.get(JSON.stringify(path));
      return field && field.model?.formControl === form.get(path) ? field : undefined;
    };
    const resolve = (path: string[]): RequiredSource | undefined => {
      const field = binding(path);
      const source = field?.model?.formControl;
      const kind = requiredSourceKind(field?.compConfigJson);
      return source && source !== control && source.enabled && kind ? { kind, value: source.value } : undefined;
    };
    const applies = (rule: FormValidatorConfig) =>
      rule.class !== 'required' ||
      !Object.hasOwn(rule, 'requiredWhen') ||
      evaluateRequiredWhen(rule.requiredWhen, resolve) !== 'skipped';
    applicability.set(control, applies);
    lifetime.add(() => applicability.delete(control));

    let previous: string | undefined;
    const refresh = () => {
      const state = validators.map(applies).join(',');
      if (previous === state) return;
      previous = state;
      refreshControl(target);
    };
    refresh();
    for (const rule of validators) {
      for (const predicate of requiredPredicates(rule.requiredWhen) ?? []) {
        const source = binding(predicate.sourcePath)?.model?.formControl;
        if (!source || source === control) continue;
        const callbacks = dependents.get(source) ?? new Set<() => void>();
        callbacks.add(refresh);
        dependents.set(source, callbacks);
      }
    }
  }
  for (const [source, callbacks] of dependents) {
    lifetime.add(
      merge(source.valueChanges, source.statusChanges).subscribe(() => {
        const scheduled = pending.size > 0;
        callbacks.forEach(callback => pending.add(callback));
        if (!scheduled)
          queueMicrotask(() => {
            if (lifetime.closed) return;
            pending.forEach(callback => callback());
            pending.clear();
            changed();
          });
      })
    );
  }
  return lifetime;
}
