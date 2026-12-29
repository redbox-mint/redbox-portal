import {
  formAnswerSegment,
  formVisibilityRules,
  requiredSourceKind,
  type FormComponentDefinitionOutline,
  type FormConfigOutline,
  type RequiredSource,
} from '@researchdatabox/sails-ng-common';

type Definition = FormComponentDefinitionOutline;

/** Index stored, unambiguous answer paths for the authoritative Edit definition. */
export function requiredConditionSources(
  form: FormConfigOutline,
  actorRoles: ReadonlySet<string>,
  metadata?: Readonly<Record<string, unknown>>,
) {
  const sources = new Map<string, RequiredSource | undefined>();
  function visit(items: readonly Definition[], prefix: string[], disabled: boolean) {
    for (const item of items) {
      const access = formVisibilityRules(item, false);
      if (
        access.denyModes.includes('edit') ||
        access.denyRoles.some((role) => actorRoles.has(role)) ||
        (access.allowRoles.length && !access.allowRoles.some((role) => actorRoles.has(role)))
      )
        continue;
      const path = [...prefix, ...formAnswerSegment(item)];
      const component = item.component;
      const config = component?.config as
        | {
            disabled?: boolean;
            componentDefinitions?: Definition[];
            tabs?: Definition[];
            panels?: Definition[];
          }
        | undefined;
      const unavailable =
        disabled ||
        config?.disabled === true ||
        item.model?.config?.disabled === true ||
        item.layout?.config?.disabled === true ||
        (item.expressions ?? []).some(
          (rule) =>
            rule.config &&
            'target' in rule.config &&
            /^(?:field|layout|component|model)\.disabled$/.test(rule.config.target ?? ''),
        );
      if (item.model && item.name) {
        const key = JSON.stringify(path);
        const kind = unavailable ? undefined : requiredSourceKind(item);
        const value = metadata === undefined ? { value: item.model.config?.value } : ownAnswer(metadata, path);
        sources.set(key, !sources.has(key) && kind && value ? { kind, value: value.value } : undefined);
      }
      const children = config?.componentDefinitions ?? config?.tabs ?? config?.panels;
      if (component?.class !== 'RepeatableComponent' && Array.isArray(children)) visit(children, path, unavailable);
    }
  }
  visit(form.componentDefinitions ?? [], [], false);
  return sources;
}

function ownAnswer(metadata: Readonly<Record<string, unknown>>, path: string[]): { value: unknown } | undefined {
  let value: unknown = metadata;
  for (const key of path) {
    if (value == null) return { value: undefined };
    if (typeof value !== 'object' || Array.isArray(value)) return;
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property) return { value: undefined };
    if (!Object.hasOwn(property, 'value')) return;
    value = property.value;
  }
  return { value };
}
