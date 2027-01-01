import type { SharedField } from '@researchdatabox/sails-ng-common';
import { draftText, decodePointerKey, type Definition, isObject } from './form-config-draft';
import type { Inspection, InspectionContext } from './form-config-specialised-inspection.component';

export function inspect({ node, editor }: InspectionContext): Inspection {
  const fields = editor.sharedFields?.[node.pointer];
  const name = node.definition.overrides?.reusableFormName;
  const caption = fields?.inherited.length === 1 ? editor.translate(fields.inherited[0].label) : '';
  const leafLabels = (items: SharedField[], parent: string[] = []): string[] =>
    items.flatMap(item => {
      const path = [...parent, editor.translate(item.label)];
      return item.children.length ? leafLabels(item.children, path) : [path.join(' / ')];
    });
  const parent = editor.previewAnswerPointer(node).slice(1).split('/').filter(Boolean).map(decodePointerKey);
  if (node.pointer.endsWith('/elementTemplate')) parent.push('Each item');
  const storedPath = (field: SharedField) =>
    [...parent, ...field.path.map(part => part ?? 'Each item')].join(' / ') || 'Form root';

  const authored = node.definition.component.config?.componentDefinitions ?? [];
  const localRows: Array<{ label: string; value: string }> = [];
  const effectivePaths: Array<{ label: string; value: string }> = [];
  function overrides(override: Definition, applied: SharedField | undefined, prefix = ''): void {
    const add = (label: string, value: string) => localRows.push({ label: prefix + label, value });
    const layout = override.layout?.config;
    const config = override.component.config;
    const model = override.model?.config;
    const label = layout?.label ?? config?.label;
    if (typeof label === 'string') add('Caption', editor.translate(label) || 'Blank');
    if (override.overrides?.replaceName !== undefined) {
      add('Stored answer name', override.overrides.replaceName);
      if (applied) add('Stored path', storedPath(applied));
    }
    if (typeof layout?.['helpText'] === 'string') add('Help text', editor.translate(layout['helpText']) || 'Blank');
    if (model && Object.hasOwn(model, 'defaultValue')) {
      const value = model['defaultValue'];
      const show = (answer: unknown) =>
        typeof answer === 'string' ? editor.translate(answer) || 'Blank' : (JSON.stringify(answer) ?? 'Blank');
      if (isObject(value)) {
        for (const [key, answer] of Object.entries(value)) {
          const label = applied?.children.find(child => child.path.at(-1) === key)?.label ?? key;
          add('Default answer · ' + editor.translate(label), show(answer));
        }
      } else add('Default answer', show(value));
    }
    for (const validator of model?.validators ?? []) {
      if (validator.class !== 'required' && validator.class !== 'requiredTrue') continue;
      const state = isObject(validator.config) && validator.config[validator.class] === false ? 'Off' : 'On';
      const groups = validator.groups;
      const timing = (list: unknown) =>
        Array.isArray(list) &&
        list
          .map(group =>
            group === 'all'
              ? 'when the whole form is validated'
              : group === 'none'
                ? 'when checking without a validation group'
                : 'when checking ' +
                  draftText(editor.draft?.validationGroups?.[group]?.description || editor.groupLabel(group))
          )
          .join(' or ');
      const included = timing(groups?.include);
      const excluded = timing(groups?.exclude);
      add(
        'Required',
        [state, included && 'Checked ' + included, excluded && 'Not checked ' + excluded].filter(Boolean).join('. ')
      );
    }
    for (const child of config?.componentDefinitions ?? []) {
      const target = applied?.children.find(item => item.path.at(-1) === (child.overrides?.replaceName ?? child.name));
      overrides(child, target, prefix + editor.translate(target?.label || child.name || 'Field') + ' / ');
    }
  }
  fields?.applied.forEach((field, index) => {
    const original = fields.inherited[index]?.name ?? fields.inherited[index]?.path.at(-1);
    const override = authored.find(item => item.name === original);
    if (override) overrides(override, field, fields.applied.length > 1 ? editor.translate(field.label) + ' / ' : '');
    if (override?.overrides?.replaceName === undefined)
      effectivePaths.push({ label: 'Stored path', value: storedPath(field) });
  });

  return {
    rawLabel: 'Shared reference JSON',
    note: !name
      ? 'A shared definition has not been chosen.'
      : fields
        ? (caption ? 'Uses the shared definition ' + caption + '.' : 'Uses a shared definition.') +
          ' Updates to the definition reach this form.'
        : 'The shared fields could not be resolved. See Advanced for the saved reference.',
    sections: fields
      ? [
          {
            title: 'From the shared definition',
            items: leafLabels(
              caption && fields.inherited[0].children.length ? fields.inherited[0].children : fields.inherited
            ),
            rows: effectivePaths,
          },
          {
            title: 'Set on this form',
            rows: localRows,
            detail:
              authored.length || node.definition.expressions?.length
                ? 'See Advanced for the complete local settings.'
                : 'This form uses the shared settings.',
          },
        ]
      : [],
  };
}
