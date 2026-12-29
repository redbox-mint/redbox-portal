import { toPath } from 'lodash';
import { formArrangementPath } from './form-arrangement';

interface VisibilityDefinition {
  name?: unknown;
  component?: unknown;
  model?: unknown;
  overrides?: unknown;
  constraints?: unknown;
  layout?: unknown;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

export interface FormRoleAccess {
  required: readonly (readonly string[])[];
  denied: readonly string[];
}

/** Role requirements along one projected path are cumulative. */
export function formRoleAccess(constraints: unknown, parent?: FormRoleAccess): FormRoleAccess {
  const auth = object(object(constraints).authorization);
  const requiresRole = Array.isArray(auth.allowRoles) && auth.allowRoles.length > 0;
  const allowed = names(auth.allowRoles).filter(Boolean);
  const denied = names(auth.denyRoles).filter(Boolean);
  if (parent && !requiresRole && !denied.length) return parent;
  return {
    required: [...(parent?.required ?? []), ...(requiresRole ? [allowed] : [])],
    denied: [...(parent?.denied ?? []), ...denied],
  };
}

export function allowsFormRoles(access: FormRoleAccess, roles: readonly string[]): boolean {
  return (
    !access.denied.some((role) => roles.includes(role)) &&
    access.required.every((group) => group.some((role) => roles.includes(role)))
  );
}

export function allowsFormMode(constraints: unknown, mode: string): boolean {
  const { allowModes, denyModes } = object(constraints);
  const denied =
    Array.isArray(denyModes) || typeof denyModes === 'string' ? denyModes.includes(mode) : denyModes != null;
  return !denied && !(Array.isArray(allowModes) && allowModes.length && !allowModes.includes(mode));
}

/** Whether any role combination can see the dependent field but none of its sources. */
export function hasUncoveredFormRoles(dependent: FormRoleAccess, sources: readonly FormRoleAccess[]): boolean {
  function uncovered(index: number, denied: Set<string>, required: Set<string>): boolean {
    if (dependent.required.some((group) => group.every((role) => denied.has(role)))) return false;
    if (index === sources.length) return true;
    const source = sources[index];
    if (
      source.denied.some((role) => required.has(role)) ||
      source.required.some((group) => group.every((role) => denied.has(role)))
    )
      return uncovered(index + 1, denied, required);
    // Exclude a source by holding a denied role or by holding no role in one of its allow lists.
    return (
      source.denied.some((role) => !denied.has(role) && uncovered(index + 1, denied, new Set([...required, role]))) ||
      source.required.some(
        (group) =>
          group.every((role) => !required.has(role)) && uncovered(index + 1, new Set([...denied, ...group]), required),
      )
    );
  }
  return uncovered(0, new Set(dependent.denied), new Set());
}

/** Identify authored definitions bound to the same record value across Edit and View. */
export function formVisibilityBinding(definition: VisibilityDefinition, ancestors: readonly VisibilityDefinition[]) {
  const path = [...ancestors, definition];
  const replacement = object(definition.overrides).replaceName;
  const name = replacement === undefined ? definition.name : replacement;
  const component = object(definition.component);
  const config = object(component.config);
  // Group models compose child values. Hidden inputs that keep their renderer only store a value.
  if (component.class === 'GroupComponent') return undefined;
  if (component.class === 'SimpleInputComponent' && config.type === 'hidden') {
    const view = object(object(object(definition.overrides).formModeClasses).view).component;
    if (!view || view === component.class) return undefined;
  }
  // allowModes identifies each version even after a shared denyModes policy hides it.
  const modes = ['edit', 'view'].filter((mode) =>
    path.every((item) => {
      const allowed = names(object(item.constraints).allowModes);
      return !allowed.length || allowed.includes(mode);
    }),
  );
  if (!modes.length) return undefined;
  const mode = modes.length === 2 ? 'all' : modes[0];

  if (!definition.model) {
    const { template, content } = config;
    if (
      component.class !== 'ContentComponent' ||
      typeof template !== 'string' ||
      typeof content !== 'string' ||
      !content
    )
      return undefined;
    // The record renderer passes the whole form as formData. Match templates
    // that use the configured content as a record key, including migrated headings.
    const access = /(?:\{\{\{?~?\s*|\(\s*)(get|lookup)\s+formData\s+content(?=\s|[}~)])/u.exec(template);
    if (!access) return undefined;
    return { key: JSON.stringify(access[1] === 'lookup' ? [content] : toPath(content)), mode };
  }
  const recordPath = path.reduce<(string | null)[]>((parent, item, index) => {
    const replacement = object(item.overrides).replaceName;
    const segment = replacement === undefined ? item.name : replacement;
    const componentClass = object(item.component).class;
    return formArrangementPath(
      parent,
      {
        name: typeof segment === 'string' ? segment : null,
        component: { class: typeof componentClass === 'string' ? componentClass : undefined },
        model: item.model,
      },
      object(path[index - 1]?.component).class === 'RepeatableComponent',
    );
  }, []);
  if ((typeof name !== 'string' || !name) && object(ancestors.at(-1)?.component).class !== 'RepeatableComponent')
    return undefined;
  return { key: JSON.stringify(recordPath), mode };
}

/** Keep the authored mode of split Edit/View versions when copying their policy. */
export function splitFormVisibility(modes: readonly string[]): boolean {
  return modes.includes('edit') && modes.includes('view');
}

export function oppositeVisibilityVersions(left: string, right: string): boolean {
  return left !== right && left !== 'all' && right !== 'all';
}

export function formVisibilityRules(definition: VisibilityDefinition, split = true) {
  const constraints = object(definition.constraints);
  const auth = object(constraints.authorization);
  const allowed = names(constraints.allowModes);
  const denied = names(constraints.denyModes);
  const sorted = (value: string[]) => [...new Set(value)].sort();
  return {
    allowRoles: sorted(names(auth.allowRoles)),
    denyRoles: sorted(names(auth.denyRoles)),
    denyModes: sorted(
      split || !allowed.length ? denied : [...denied, ...['edit', 'view'].filter((mode) => !allowed.includes(mode))],
    ),
  };
}

/** Signature for effective access, including restrictions inherited from layout ancestors. */
export function formVisibilityAccess(path: readonly VisibilityDefinition[]): string {
  const policies = path.map((item) => formVisibilityRules(item, false));
  const modes = ['edit', 'view'].filter((mode) => policies.every((policy) => !policy.denyModes.includes(mode)));
  const denied = new Set(policies.flatMap((policy) => policy.denyRoles));
  const required = policies
    .filter((policy) => policy.allowRoles.length)
    .map((policy) => policy.allowRoles.filter((role) => !denied.has(role)));
  if (
    !modes.length ||
    required.some((roles) => !roles.length) ||
    path.some((item) => {
      const component = object(object(item.component).config);
      return (
        component.visible === false ||
        component.type === 'hidden' ||
        object(object(item.layout).config).visible === false
      );
    })
  )
    return 'hidden';
  const clauses = [
    ...new Set(
      required
        .filter(
          (roles) =>
            !required.some((other) => other.length < roles.length && other.every((role) => roles.includes(role))),
        )
        .map((roles) => JSON.stringify(roles)),
    ),
  ].sort();
  return JSON.stringify([modes, [...denied].sort(), clauses]);
}

export function formVisibilityConflict(
  left: { mode: string; rules: string; access: string },
  right: { mode: string; rules: string; access: string },
): boolean {
  return (
    left.rules !== right.rules || (!oppositeVisibilityVersions(left.mode, right.mode) && left.access !== right.access)
  );
}

/** Whether the new policy admits any mode and role combination the old policy rejects. */
export function widensFormVisibility(before: string, after: string): boolean {
  if (before === after || after === 'hidden') return false;
  if (before === 'hidden') return true;
  type Policy = [modes: string[], denied: string[], required: string[]];
  const [oldModes, oldDenied, oldRequired] = JSON.parse(before) as Policy;
  const [newModes, newDenied, newRequired] = JSON.parse(after) as Policy;
  const decode = (clauses: string[]): string[][] => clauses.map((clause) => JSON.parse(clause) as string[]);
  const allowed = decode(newRequired);
  return (
    newModes.some((mode) => !oldModes.includes(mode)) ||
    oldDenied.some((role) => !newDenied.includes(role)) ||
    decode(oldRequired).some((roles) => !allowed.some((clause) => clause.every((role) => roles.includes(role))))
  );
}

/** A single Edit definition and a single View definition for a shared answer. */
export function isEditViewPair(versions: readonly { mode: string }[]): boolean {
  return versions.length === 2 && splitFormVisibility(versions.map((version) => version.mode));
}
