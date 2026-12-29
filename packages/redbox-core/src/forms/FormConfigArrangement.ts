import {
  formArrangementPath,
  formVisibilityBinding,
  type ArrangementPreflight,
  type FormConfigFrame,
  type ILogger,
  type ReusableFormDefinitions,
} from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../visitor/construct.visitor';
import { formObject, walkFormConfig, type FormConfigFinding } from './FormConfigLint';

interface Binding {
  origin: string;
  path?: string;
  modes: string[];
  name: string;
}

const pointerPattern =
  /^\/componentDefinitions\/\d+(?:\/component\/config\/(?:(?:componentDefinitions|tabs|panels)\/\d+|elementTemplate))*$/;

export function isArrangementPreflight(value: unknown): value is ArrangementPreflight {
  return (
    formObject(value) &&
    formObject(value.candidate) &&
    Array.isArray(value.affected) &&
    value.affected.length > 0 &&
    value.affected.every(
      (entry) =>
        formObject(entry) &&
        typeof entry.after === 'string' &&
        pointerPattern.test(entry.after) &&
        (entry.before === undefined || (typeof entry.before === 'string' && pointerPattern.test(entry.before))),
    )
  );
}

export async function preflightFormArrangement(
  configuration: unknown,
  operation: ArrangementPreflight,
  log: ILogger,
  reusableFormDefs?: ReusableFormDefinitions,
): Promise<FormConfigFinding[]> {
  const findings: FormConfigFinding[] = [];
  const issue = (pointer: string, code: string, message: string) =>
    findings.push({ severity: 'error', pointer, code, message });
  let previous: Awaited<ReturnType<typeof bindings>>;
  let next: Awaited<ReturnType<typeof bindings>>;
  try {
    [previous, next] = await Promise.all([bindings(configuration), bindings(operation.candidate)]);
  } catch {
    issue(
      '',
      'unresolved-arrangement',
      'ReDBox could not resolve the affected answer bindings. Retry or choose another location.',
    );
    return findings;
  }
  const at = ({ entries, references }: typeof next, pointer: string) =>
    entries.filter(
      (binding) => binding.origin === pointer || (references.has(pointer) && binding.origin.startsWith(pointer + '/')),
    );
  const overlaps = (list: Binding[], subject: Binding) =>
    list.filter(
      (other) =>
        other !== subject &&
        subject.path &&
        subject.path === other.path &&
        subject.modes.some((mode) => other.modes.includes(mode)),
    );
  for (const { before, after } of operation.affected) {
    const old = before ? at(previous, before) : [];
    const current = at(next, after);
    if (!current.length || (before && !old.length)) {
      issue(
        after,
        'unresolved-arrangement',
        'ReDBox could not resolve this definition. Retry or choose another location.',
      );
      continue;
    }
    const stored = (items: Binding[]) => JSON.stringify(items.flatMap((item) => (item.path ? [item.path] : [])).sort());
    if (before && stored(old) !== stored(current)) {
      issue(after, 'arrangement-answer-path', 'Changes where answers are stored.');
      continue;
    }
    const collisions = current.flatMap((binding) => {
      const conflicts = overlaps(next.entries, binding);
      return conflicts.length >
        Math.max(
          0,
          ...old.filter((item) => item.path === binding.path).map((item) => overlaps(previous.entries, item).length),
        )
        ? conflicts
        : [];
    });
    const collision = collisions.find((other) => !current.includes(other)) ?? collisions[0];
    if (collision) {
      issue(
        after,
        'arrangement-answer-collision',
        'The existing field “' + collision.name + '” already uses this answer path in the same form mode.',
      );
    }
  }
  return findings;

  async function bindings(source: unknown): Promise<{ entries: Binding[]; references: Set<string> }> {
    const references = new Set<string>();
    if (formObject(source))
      walkFormConfig(source, (definition, pointer) => {
        if (formObject(definition.component) && definition.component.class === 'ReusableComponent')
          references.add(pointer);
      });
    const constructed = await new ConstructFormConfigVisitor(log).start({
      data: source as FormConfigFrame,
      reusableFormDefs,
      record: {},
      formMode: 'edit',
      preview: true,
    });
    const entries: Binding[] = [];
    const ancestors = new Map<string, Record<string, unknown>[]>();
    const paths = new Map<string, (string | null)[]>();
    const modes = new Map<string, string[]>();
    walkFormConfig(constructed as unknown as Record<string, unknown>, (definition, pointer, slot) => {
      if (!slot) return;
      const parent = pointer.replace(
        /\/component\/config\/(?:componentDefinitions\/\d+|tabs\/\d+|panels\/\d+|elementTemplate)$/,
        '',
      );
      const lineage = ancestors.get(parent) ?? [];
      ancestors.set(pointer, [...lineage, definition]);
      const component = formObject(definition.component) ? definition.component : {};
      const name = typeof definition.name === 'string' ? definition.name : null;
      const path = formArrangementPath(
        paths.get(parent) ?? [],
        {
          name,
          component: { class: typeof component.class === 'string' ? component.class : undefined },
          model: definition.model,
        },
        slot === 'elementTemplate',
      );
      paths.set(pointer, path);
      const constraints = formObject(definition.constraints) ? definition.constraints : {};
      const allowed = Array.isArray(constraints.allowModes) ? constraints.allowModes : [];
      const denied = Array.isArray(constraints.denyModes) ? constraints.denyModes : [];
      const effectiveModes = (modes.get(parent) ?? ['edit', 'view']).filter(
        (mode) => (!allowed.length || allowed.includes(mode)) && !denied.includes(mode),
      );
      modes.set(pointer, effectiveModes);
      const pairedDisplay = definition.model ? undefined : formVisibilityBinding(definition, lineage);
      const origin = formObject(definition.previewDefinition) ? definition.previewDefinition.pointer : undefined;
      if (typeof origin === 'string')
        entries.push({
          origin,
          path:
            definition.model || (component.class === 'GroupComponent' && name)
              ? JSON.stringify(path)
              : pairedDisplay?.key,
          modes: effectiveModes,
          name: pairedDisplay
            ? JSON.parse(pairedDisplay.key).filter(Boolean).join(' / ')
            : name || path.filter(Boolean).join(' / ') || 'Unnamed field',
        });
    });
    return { entries, references };
  }
}
