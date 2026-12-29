type Definition = {
  name?: unknown;
  component?: unknown;
  layout?: unknown;
  model?: unknown;
  expressions?: unknown;
  constraints?: unknown;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function validatorEditableDefinition(definition: Definition): boolean {
  const { allowModes, denyModes } = record(definition.constraints);
  return (
    !(Array.isArray(allowModes) && allowModes.length && !allowModes.includes('edit')) &&
    !(Array.isArray(denyModes) && denyModes.includes('edit')) &&
    record(record(definition.component).config).type !== 'hidden'
  );
}

const textComponents = new Set([
  'SimpleInputComponent',
  'TextAreaComponent',
  'RichTextEditorComponent',
  'DateInputComponent',
  'DropdownInputComponent',
  'RadioInputComponent',
  'TypeaheadInputComponent',
]);

export function comparableValidatorChildren(
  definition: Definition,
  isInput: (node: Definition) => boolean,
  onChild?: (node: Definition, path: string, lineage: readonly Definition[]) => void,
): ReadonlySet<string> {
  const selected = new Set<string>();
  function visit(parent: Definition, prefix: string[], lineage: Definition[]) {
    const config = record(record(parent.component).config);
    const children = config.componentDefinitions ?? config.tabs ?? config.panels;
    if (!Array.isArray(children)) return;
    for (const child of children) {
      const node = record(child);
      if (!validatorEditableDefinition(node)) continue;
      const name = typeof node.name === 'string' ? node.name : '';
      const path = name ? [...prefix, name] : prefix;
      const nextLineage = [...lineage, node];
      const kind = record(node.component).class;
      const valuePath = path.join('.');
      if (name && isInput(node) && !selected.has(valuePath)) {
        selected.add(valuePath);
        onChild?.(node, valuePath, nextLineage);
      }
      if (kind !== 'RepeatableComponent') visit(node, kind === 'GroupComponent' ? path : prefix, nextLineage);
    }
  }
  visit(definition, [], []);
  return selected;
}

export const differentValuesSelectionHelp = 'Choose at least two different child fields.';

export function listLengthLabel(rule: string, definition: Definition | undefined): string | undefined {
  if (rule !== 'minLength' && rule !== 'maxLength') return;
  const component = record(definition?.component);
  const config = record(component.config);
  if (
    ['RepeatableComponent', 'CheckboxTreeComponent', 'FileUploadComponent'].some((kind) => component.class === kind) ||
    (component.class === 'CheckboxInputComponent' && config.booleanMode !== true && config.multipleValues !== false)
  ) {
    return rule === 'minLength' ? 'Minimum number of items' : 'Maximum number of items';
  }
}

export function validatorBrowserStateWarning(lineage: readonly Definition[]): string | undefined {
  const restricted = lineage.some((node) => {
    const component = record(record(node.component).config);
    const layout = record(record(node.layout).config);
    const model = record(record(node.model).config);
    return (
      component.visible === false ||
      layout.visible === false ||
      layout.disabled === true ||
      layout.readonly === true ||
      component.type === 'hidden' ||
      component.disabled === true ||
      component.readonly === true ||
      model.disabled === true ||
      (Array.isArray(node.expressions) &&
        node.expressions.some((expression) => {
          const target = record(record(expression).config).target;
          return (
            typeof target === 'string' &&
            /^(?:field\.(?:visible|disabled)|component\.(?:visible|disabled|readonly)|layout\.(?:visible|disabled|readonly)|model\.disabled)$/.test(
              target,
            )
          );
        }))
    );
  });
  if (restricted) return 'The server can check this field while it is hidden or disabled.';
}

/** Return the reason a rule cannot check this field's value shape. */
export function validatorApplicability(
  rule: string,
  definition: Definition,
  isInput: (node: Definition) => boolean,
): string | undefined {
  const component = record(definition.component);
  const config = record(component.config);
  const name = typeof component.class === 'string' ? component.class : '';
  const checkbox = name === 'CheckboxInputComponent';
  const checkboxText = checkbox && config.booleanMode !== true && config.multipleValues === false;
  const checkboxList = checkbox && config.booleanMode !== true && config.multipleValues !== false;
  const text =
    (textComponents.has(name) && config.type !== 'number' && config.valueMode !== 'optionObject') || checkboxText;
  const repeatable = name === 'RepeatableComponent';
  const list = repeatable || checkboxList || name === 'CheckboxTreeComponent' || name === 'FileUploadComponent';
  switch (rule) {
    case 'requiredTrue':
      return checkbox && config.booleanMode === true
        ? undefined
        : 'Use this rule on a checkbox that stores a yes/no value.';
    case 'different-values':
      return name === 'GroupComponent' && comparableValidatorChildren(definition, isInput).size >= 2
        ? undefined
        : 'Use this rule on a field group with at least two editable child fields.';
    case 'aggregateMaxLength': {
      const item = record(config.elementTemplate);
      return checkboxList || (repeatable && !!item.component && validatorEditableDefinition(item))
        ? undefined
        : 'Use this rule on repeatable fields or checkboxes that allow multiple selections.';
    }
    case 'min':
    case 'max':
      return name === 'SimpleInputComponent' || text
        ? undefined
        : 'Use this rule on a field that stores a number or numeric text.';
    case 'minLength':
    case 'maxLength':
      return text || list ? undefined : 'Use this rule on text or a field that stores a list.';
    case 'email':
    case 'pattern':
    case 'orcid':
    case 'url':
    case 'doi':
      return text ? undefined : 'Use this rule on a field that stores text.';
    default:
      return undefined;
  }
}
