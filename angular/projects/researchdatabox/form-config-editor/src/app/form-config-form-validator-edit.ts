import {
  allowsFormMode,
  formRoleAccess,
  formValidatorTemplateExpression,
  formValidatorTemplateNames,
  hasUncoveredFormRoles,
  recogniseFormValidatorTemplate,
  validatorAnswerMatches,
  type FormRoleAccess,
  type FormValidatorTemplate,
} from '@researchdatabox/sails-ng-common';
import { isObject, json, type Node, type Validator } from './form-config-draft';
import { isSectionWrapper } from './form-config-labels';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { validatorFields } from './form-config-validator-target';

export interface FormCheckField {
  node: Node;
  path: readonly string[];
  label: string;
  link: boolean;
}

export function editableFormValidator(rule: unknown) {
  if (!isObject(rule) || rule['class'] !== 'jsonata-expression' || !isObject(rule['config'])) return;
  if (rule['message'] !== undefined && typeof rule['message'] !== 'string') return;
  const target = rule['targetField'];
  if (
    target !== undefined &&
    (!isObject(target) ||
      Object.keys(target).length !== 1 ||
      !Array.isArray(target['dataModel']) ||
      !target['dataModel'].every(part => typeof part === 'string'))
  )
    return;
  return recogniseFormValidatorTemplate(rule['config']['expression']);
}

export function checkFields(editor: FormConfigEditorComponent, kind: FormValidatorTemplate): FormCheckField[] {
  const all = [...validatorFields(editor.allNodes, editor.sharedFields)].filter(
    field => field.answer && field.paths.dataModel
  );
  return all.flatMap(field => {
    const { node, paths } = field;
    const path = paths.dataModel!;
    const { component, model } = node.definition;
    if (!model || field.labels.length || !path.length || !path.every((part): part is string => !!part)) return [];
    const lineage = editor.lineage(node);
    if (
      lineage.some(
        part =>
          !allowsFormMode(part.definition.constraints, 'edit') ||
          ['ReusableComponent', 'RepeatableComponent', 'QuestionTreeComponent'].includes(
            part.definition.component.class
          )
      )
    )
      return [];
    const date =
      component.class === 'DateInputComponent' &&
      model.class === 'DateInputModel' &&
      component.config?.['enableTimePicker'] !== true &&
      !(isObject(component.config?.['bsFullConfig']) && component.config['bsFullConfig']['withTimepicker'] === true);
    const plainText =
      component.class === 'TextAreaComponent' ||
      (component.class === 'SimpleInputComponent' &&
        [undefined, 'text', 'email', 'tel', 'url'].includes(component.config?.['type'] as string | undefined));
    if (kind === 'date-order' ? !date : !plainText) return [];
    if (all.filter(item => validatorAnswerMatches(path, item.paths.dataModel!)).length !== 1) return [];
    const access = lineage.reduce<FormRoleAccess>(
      (parent, item) => formRoleAccess(item.definition.constraints, parent),
      { required: [], denied: [] }
    );
    if (hasUncoveredFormRoles({ required: [], denied: [] }, [access])) return [];
    const link =
      lineage.every(part => {
        const definition = part.definition;
        return (
          definition.component.config?.['visible'] !== false &&
          definition.layout?.config?.visible !== false &&
          definition.model?.config?.['disabled'] !== true &&
          !definition.overrides?.formModeClasses?.edit &&
          !definition.expressions?.some(
            rule =>
              isObject(rule['config']) &&
              /^(field|component|layout)\.visible$|^field\.disabled$/.test(String(rule['config']['target']))
          )
        );
      }) &&
      !editor.draft?.behaviours?.some(
        behaviour =>
          /field\.visible|component\.visible|layout\.visible|field\.disabled/.test(json(behaviour)) &&
          json(behaviour).includes(JSON.stringify(node.definition.name))
      );
    const label = lineage
      .filter(part => !isSectionWrapper(part.definition.component.class))
      .reverse()
      .map(part => editor.arrangementLabel(part))
      .join(' / ');
    return [{ node, path, label, link }];
  });
}

export function operationScope(editor: FormConfigEditorComponent, operation: string): Validator['groups'] | string {
  if (!operation) return undefined;
  const selected = editor.operations.find(([name]) => name === operation);
  if (!selected) return 'Choose a configured save operation.';
  const groupNames = editor.listValues(selected[1].enabledValidationGroups);
  const others = editor.operations
    .filter(([name]) => name !== operation)
    .map(([, item]) => editor.listValues(item.enabledValidationGroups));
  if (others.some(groups => !groups.length))
    return 'Another save operation runs all validators. Configure its blocking groups before limiting this check.';
  const group = groupNames.find(
    name =>
      name !== 'all' &&
      name !== 'none' &&
      Object.hasOwn(editor.draft?.validationGroups ?? {}, name) &&
      !others.some(groups => groups.includes(name))
  );
  if (!group)
    return 'Choose a validation group used only by this operation in Save operations before limiting this check.';
  const exclude = editor.membershipGroups.filter(
    name =>
      name !== group &&
      (editor.draft?.validationGroups?.[name]?.initialMembership ?? (name === 'all' ? 'all' : 'none')) === 'all'
  );
  return { include: [group], ...(exclude.length && { exclude }) };
}

export function draftValidator(
  kind: FormValidatorTemplate,
  fields: FormCheckField[],
  message: string,
  target?: FormCheckField,
  previous?: Record<string, unknown>,
  scope?: { groups: Validator['groups'] }
): Record<string, unknown> {
  const { targetField: _target, ...rule } = previous ?? {};
  if (scope) {
    const groups = { ...(isObject(rule['groups']) ? rule['groups'] : {}) };
    delete groups['include'];
    delete groups['exclude'];
    Object.assign(groups, scope.groups);
    if (Object.keys(groups).length) rule['groups'] = groups;
    else delete rule['groups'];
  }
  return {
    ...rule,
    class: 'jsonata-expression',
    message,
    config: {
      ...(isObject(rule['config']) ? rule['config'] : {}),
      ...(!previous && { description: formValidatorTemplateNames[kind] }),
      expression: formValidatorTemplateExpression(
        kind,
        fields.map(field => field.path)
      ),
    },
    ...(target && { targetField: { dataModel: target.path } }),
  };
}
