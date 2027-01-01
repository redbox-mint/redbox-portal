import { fileLimits } from './form-file-inspection.js';
import type { InspectionIssue } from './form-validator-inspection.js';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

type Path = (string | number)[];

export function fieldSettingName(property: string): string {
  const names: Record<string, string> = {
    replaceName: 'the stored answer name',
    cols: 'the number of columns',
    conditionKind: 'the condition type',
    vocabRef: 'the vocabulary',
    minChars: 'the minimum search length',
    debounceMs: 'the search delay in milliseconds',
    uppyDashboardNote: 'the upload instructions',
    companionUrl: 'the remote upload URL',
    bsFullConfig: 'the date picker settings',
    downloadBtnLabel: 'the download button label',
    versionColumnValueField: 'the source field for the version column',
    startsWith: 'the file name prefix',
    queryId: 'the named query',
    serviceId: 'the lookup service',
    staticOptions: 'the fixed choices',
    optionObjectFields: 'the stored field mappings',
    config: 'the step settings',
    multiSelect: 'whether people can choose several suggestions',
    valueMode: 'how the answer is stored',
    showVersionColumn: 'whether to show the version column',
    labelField: 'the result field shown in suggestions',
    dataModel: 'the stored answer path',
    reusableFormName: 'the shared definition',
    class: 'the type',
    model: 'the answer settings',
  };
  return Object.hasOwn(names, property) ? names[property] : property.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

/** Check the authored settings read by the specialised inspectors. */
export function fieldInspectionIssues(
  node: Record<string, unknown>,
  layouts: readonly string[] = []
): InspectionIssue[] {
  const issues: InspectionIssue[] = [];
  const setting = (path: Path) => {
    const property = [...path].reverse().find(part => typeof part === 'string') as string;
    if (property === 'formModeClasses') return 'Edit and View settings';
    if (property === 'edit' || property === 'view')
      return 'the ' + (property === 'edit' ? 'Edit' : 'View') + ' transform';
    return fieldSettingName(property);
  };
  const type = (value: unknown, path: Path, kind: 'boolean' | 'number' | 'string') => {
    if (value !== undefined && typeof value !== kind)
      issues.push({
        path,
        message:
          'Enter ' +
          { boolean: 'true or false', number: 'a number', string: 'text' }[kind] +
          ' for ' +
          setting(path) +
          '.',
      });
  };
  const record = (value: unknown, path: Path) => {
    const result = object(value);
    if (value !== undefined && value !== result)
      issues.push({ path, message: 'Enter a JSON object for ' + setting(path) + '.' });
    return result;
  };
  const stringList = (value: unknown, path: Path) => {
    if (value === undefined) return;
    if (!Array.isArray(value)) issues.push({ path, message: 'Enter an array of names.' });
    else value.forEach((item, index) => type(item, [...path, index], 'string'));
  };
  const component = object(node.component);
  const config = object(component.config);
  const at = ['component', 'config'];
  const layout = object(object(node.layout).config);
  const model = object(object(node.model).config);
  for (const key of ['label', 'buttonLabel', 'helpText']) type(layout[key], ['layout', 'config', key], 'string');
  for (const key of ['visible', 'disabled']) {
    type(layout[key], ['layout', 'config', key], 'boolean');
    type(config[key], [...at, key], 'boolean');
    type(model[key], ['model', 'config', key], 'boolean');
  }
  type(config.label, [...at, 'label'], 'string');
  stringList(config.enabledValidationGroups, [...at, 'enabledValidationGroups']);
  const overrides = record(node.overrides, ['overrides']);
  type(overrides.reusableFormName, ['overrides', 'reusableFormName'], 'string');
  type(overrides.replaceName, ['overrides', 'replaceName'], 'string');
  const modesPath = ['overrides', 'formModeClasses'];
  const modes = record(overrides.formModeClasses, modesPath);
  if (issues.at(-1)?.path.join('/') === modesPath.join('/')) issues.at(-1)!.code = 'invalid-mode-transform';
  for (const mode of ['edit', 'view']) {
    const path = [...modesPath, mode];
    const first = issues.length;
    const transform = record(modes[mode], path);
    for (const key of ['component', 'model', 'layout', 'template']) {
      if (
        key === 'layout' &&
        transform.layout !== undefined &&
        (typeof transform.layout !== 'string' || (layouts.length && !layouts.includes(transform.layout)))
      ) {
        issues.push({
          path: [...path, key],
          message: 'Enter a layout class name as text.' + (layouts.length ? ' Choose ' + layouts.join(', ') + '.' : ''),
        });
      } else {
        type(transform[key], [...path, key], 'string');
      }
    }
    const override = transform.model ? 'model' : transform.layout ? 'layout' : undefined;
    // A default can change the source class before the client visitor processes the authored override.
    if (override && !transform.component && issues.length === first)
      issues.push({
        path: [...path, override],
        message: 'Choose a component class for this transform, or remove the model and layout overrides.',
      });
    for (const issue of issues.slice(first)) issue.code = 'invalid-mode-transform';
  }
  const constraints = record(node.constraints, ['constraints']);
  for (const key of ['allowModes', 'denyModes']) stringList(constraints[key], ['constraints', key]);
  const authPath = ['constraints', 'authorization'];
  const authorization = record(constraints.authorization, authPath);
  for (const key of ['allowRoles', 'denyRoles']) stringList(authorization[key], [...authPath, key]);
  if (node.expressions !== undefined) {
    if (!Array.isArray(node.expressions))
      issues.push({ path: ['expressions'], message: 'Enter an array of field rules.' });
    else
      node.expressions.forEach((value, index) => {
        const path = ['expressions', index];
        const expression = record(value, path);
        type(expression.name, [...path, 'name'], 'string');
        const configPath = [...path, 'config'];
        const settings = record(expression.config, configPath);
        for (const key of ['target', 'template', 'condition', 'conditionKind', 'operation'])
          type(settings[key] ?? undefined, [...configPath, key], 'string');
      });
  }

  if (component.class === 'TypeaheadInputComponent') {
    for (const key of [
      'sourceType',
      'valueMode',
      'vocabRef',
      'queryId',
      'provider',
      'serviceId',
      'labelField',
      'valueField',
      'labelTemplate',
      'resultArrayProperty',
    ])
      type(config[key], [...at, key], 'string');
    for (const key of ['requireSelection', 'multiSelect']) type(config[key], [...at, key], 'boolean');
    const path = [...at, 'optionObjectFields'];
    for (const [key, value] of Object.entries(record(config.optionObjectFields ?? undefined, path)))
      type(value, [...path, key], 'string');
  }
  if (component.class === 'FileUploadComponent') {
    stringList(config.enabledSources, [...at, 'enabledSources']);
    type(config.allowUploadWithoutSave, [...at, 'allowUploadWithoutSave'], 'boolean');
    type(config.companionUrl, [...at, 'companionUrl'], 'string');
    type(config.uppyDashboardNote, [...at, 'uppyDashboardNote'], 'string');
    const path = [...at, 'restrictions'];
    const limits = record(config.restrictions ?? undefined, path);
    for (const key of Object.keys(fileLimits)) type(limits[key] ?? undefined, [...path, key], 'number');
    stringList(limits.allowedFileTypes ?? undefined, [...path, 'allowedFileTypes']);
  }
  if (component.class === 'PDFListComponent') {
    type(config.startsWith, [...at, 'startsWith'], 'string');
    type(config.recentPdfLimit, [...at, 'recentPdfLimit'], 'number');
    for (const key of ['showVersionColumn', 'showVersionCounter']) type(config[key], [...at, key], 'boolean');
  }
  return issues;
}
