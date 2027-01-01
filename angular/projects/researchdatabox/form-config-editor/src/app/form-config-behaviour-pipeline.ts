import { isObject, type Node } from './form-config-draft';
import { answerPath, permitted, samePath } from './form-config-rule-builder';

export type BehaviourObject = Record<string, unknown>;
export type StepList = 'processors' | 'actions' | 'onError';
export type AnswerValue = string | number | boolean | string[];
export type ValueMode = 'literal' | 'mapping' | 'pipeline' | 'formula';

export const readyCondition = '::form.definition.ready';
export const openingHelp =
  'Runs once when the form opens. In View, field settings can change and saved answers stay as they are.';
export const readonlyUnlockHelp = 'View mode and Read-only in Field settings still keep the field locked.';
export const changeSuffix = '::field.value.changed';
export const componentPointer = 'componentJsonPointer';
export const trimFormula = '$trim(value)';

export const sections = [
  { key: 'processors', label: 'Process' },
  { key: 'actions', label: 'Do' },
  { key: 'onError', label: 'On error' },
] as const;

export const processors = [
  { type: 'jsonataTransform', label: 'Transform value' },
  { type: 'fetchMetadata', label: 'Fetch record metadata' },
];
export const actions = [
  { type: 'setValue', label: 'Fill one answer' },
  { type: 'setValues', label: 'Fill several answers' },
  { type: 'emitEvent', label: 'Announce an answer change' },
  { type: 'runTemplate', label: 'Evaluate formula' },
  { type: 'setUIProperty', label: 'Change a field setting' },
  { type: 'setUIProperties', label: 'Change several field settings' },
];
export const settings = [
  { key: 'field.visible', label: 'Visibility' },
  { key: 'field.readonly', label: 'Read-only' },
  { key: 'field.disabled', label: 'Disabled' },
  { key: 'form.enabledValidationGroups', label: 'Browser feedback groups' },
];

const exactKeys = (value: BehaviourObject, keys: string): boolean =>
  Object.keys(value).every(key => keys.split(' ').includes(key));
const knownString = (value: unknown): value is string => typeof value === 'string';
export const objectList = (value: unknown): BehaviourObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
export const removesReadonlyLock = (row: BehaviourObject): boolean =>
  row['target'] === 'field.readonly' && row['value'] === false;

export function settingRows(action: BehaviourObject): BehaviourObject[] {
  const { type, config } = action;
  if (!isObject(config)) return [];
  if (type === 'setUIProperty') return [config];
  return type === 'setUIProperties' ? objectList(config['properties']) : [];
}

/** Resolve a component path to the answer definition mounted in each supported mode. */
export function behaviourFieldVersions(nodes: Node[], roles: string[], includeView: boolean) {
  const edit = nodes.filter(node => permitted(node, 'edit', roles));
  const view = includeView ? nodes.filter(node => permitted(node, 'view', roles)) : [];
  if (edit.length > 1 || view.length > 1) return;
  if (edit[0] && view[0] && edit[0] !== view[0] && !samePath(view[0], answerPath(edit[0]) ?? [])) return;
  const node = edit[0] ?? view[0];
  return node && { node, edit: !!edit[0], view: !!view[0] };
}

export function readLiteral(source: unknown): AnswerValue | undefined {
  if (typeof source !== 'string') return;
  try {
    const value: unknown = JSON.parse(source);
    if (
      ['string', 'boolean'].includes(typeof value) ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (Array.isArray(value) && value.every(knownString))
    )
      return value as AnswerValue;
  } catch {
    // Only literal JSON is recognised by the typed editor.
  }
  return undefined;
}

const literalPattern = /"(?:[^"\\]|\\.)*"|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
export interface ChoiceMapping {
  entries: Array<{ code: string | number | boolean; value: AnswerValue }>;
  fallback: AnswerValue;
  multiple?: true;
}

const arrayMappingPrefix = '($type(value) = "array" and ';
const scalarMappingPrefix = 'value = ';

export function writeMapping({ entries, fallback, multiple }: ChoiceMapping): string {
  return (
    entries
      .map(({ code, value }) => {
        const test = multiple
          ? arrayMappingPrefix + JSON.stringify(code) + ' in value)'
          : scalarMappingPrefix + JSON.stringify(code);
        return test + ' ? ' + JSON.stringify(value) + ' : ';
      })
      .join('') + JSON.stringify(fallback)
  );
}

export function readMapping(source: unknown): ChoiceMapping | undefined {
  if (typeof source !== 'string') return;
  const multiple = source.startsWith(arrayMappingPrefix);
  const prefix = multiple ? arrayMappingPrefix : scalarMappingPrefix;
  if (!source.startsWith(prefix)) return;
  const entries: ChoiceMapping['entries'] = [];
  let offset = 0;
  const literal = (): AnswerValue | undefined => {
    if (source[offset] === '[') {
      while (true) {
        offset++;
        literalPattern.lastIndex = offset;
        const item = literalPattern.exec(source);
        if (!item || item[0][0] !== '"') break;
        offset = literalPattern.lastIndex;
        if (source[offset] !== ',') break;
      }
      if (source[offset] === ']') offset++;
      return;
    }
    literalPattern.lastIndex = offset;
    const match = literalPattern.exec(source);
    if (match) offset = literalPattern.lastIndex;
    return match ? readLiteral(match[0]) : undefined;
  };
  const readValue = () => {
    const start = offset;
    literal();
    return readLiteral(source.slice(start, offset));
  };
  const endTest = multiple ? ' in value) ? ' : ' ? ';
  while (source.startsWith(prefix, offset)) {
    offset += prefix.length;
    const code = readValue();
    if (code === undefined || Array.isArray(code) || !source.startsWith(endTest, offset)) return;
    offset += endTest.length;
    const value = readValue();
    if (value === undefined || !source.startsWith(' : ', offset)) return;
    entries.push({ code, value });
    offset += 3;
  }
  const fallback = readValue();
  if (fallback === undefined || offset !== source.length) return;
  const result: ChoiceMapping = multiple ? { entries, fallback, multiple: true } : { entries, fallback };
  return writeMapping(result) === source ? result : undefined;
}

export function triggerKind(value: BehaviourObject): 'change' | 'ready' | 'advanced' {
  if (
    value['conditionKind'] === 'jsonpointer' &&
    value['runOnFormReady'] === true &&
    value['condition'] === readyCondition &&
    !value['debounceMs']
  )
    return 'ready';
  if (
    value['conditionKind'] === 'jsonpointer' &&
    value['runOnFormReady'] === false &&
    typeof value['condition'] === 'string' &&
    /^\/(?:[^:]|:(?!:))+::field\.value\.changed$/.test(value['condition'])
  )
    return 'change';
  return 'advanced';
}

function authoredField(row: BehaviourObject): boolean {
  const pointer = row['fieldPath'];
  return (
    typeof pointer === 'string' &&
    /^\/(?:[^~]|~[01])+$/.test(pointer) &&
    !/\/\d+(?:\/|$)/.test(pointer) &&
    (row['fieldPathKind'] === undefined || row['fieldPathKind'] === componentPointer)
  );
}

function valueFormula(row: BehaviourObject): boolean {
  return row['valueTemplate'] === undefined || typeof row['valueTemplate'] === 'string';
}

function answerRow(row: unknown): boolean {
  return (
    isObject(row) && exactKeys(row, 'fieldPath fieldPathKind valueTemplate') && authoredField(row) && valueFormula(row)
  );
}

function uiRow(row: unknown): boolean {
  if (!isObject(row) || !exactKeys(row, 'fieldPath fieldPathKind target value')) return false;
  if (row['target'] === 'form.enabledValidationGroups') {
    const value = row['value'];
    if (
      row['fieldPath'] !== undefined ||
      row['fieldPathKind'] !== undefined ||
      !isObject(value) ||
      !exactKeys(value, 'groups') ||
      !isObject(value['groups']) ||
      !exactKeys(value['groups'], 'include exclude')
    )
      return false;
    return Object.values(value['groups']).every(group => Array.isArray(group) && group.every(knownString));
  }
  return (
    settings.some(setting => setting.key === row['target']) && authoredField(row) && typeof row['value'] === 'boolean'
  );
}

export function knownStep(step: unknown, list: StepList): boolean {
  if (!isObject(step) || !exactKeys(step, 'type config')) return false;
  const config = step['config'];
  if (list === 'processors') {
    if (step['type'] === 'fetchMetadata')
      return config === undefined || (isObject(config) && !Object.keys(config).length);
    return (
      step['type'] === 'jsonataTransform' &&
      isObject(config) &&
      exactKeys(config, 'template') &&
      knownString(config['template'])
    );
  }
  if (!isObject(config)) return false;
  switch (step['type']) {
    case 'setValue':
      return answerRow(config);
    case 'setValues':
      return exactKeys(config, 'values') && Array.isArray(config['values']) && config['values'].every(answerRow);
    case 'emitEvent':
      return (
        exactKeys(config, 'fieldId eventType sourceId valueTemplate') &&
        config['eventType'] === 'field.value.changed' &&
        config['sourceId'] === '*' &&
        authoredField({ fieldPath: config['fieldId'] }) &&
        valueFormula(config)
      );
    case 'runTemplate':
      return (
        exactKeys(config, 'template resultKey') &&
        knownString(config['template']) &&
        (config['resultKey'] === undefined || knownString(config['resultKey']))
      );
    case 'setUIProperty':
      return uiRow(config);
    case 'setUIProperties':
      return (
        exactKeys(config, 'properties') && Array.isArray(config['properties']) && config['properties'].every(uiRow)
      );
    default:
      return false;
  }
}

export function structuredBehaviour(value: BehaviourObject): boolean {
  return (
    exactKeys(
      value,
      'name description enabled condition conditionKind runOnFormReady debounceMs processors actions onError'
    ) &&
    (value['description'] === undefined || knownString(value['description'])) &&
    (value['enabled'] === undefined || typeof value['enabled'] === 'boolean') &&
    (value['debounceMs'] === undefined ||
      (Number.isSafeInteger(value['debounceMs']) && Number(value['debounceMs']) >= 0)) &&
    sections.every(
      ({ key }) =>
        value[key] === undefined ||
        (Array.isArray(value[key]) && (value[key] as unknown[]).every(step => knownStep(step, key)))
    )
  );
}

export function newStep(type: string): BehaviourObject {
  switch (type) {
    case 'fetchMetadata':
      return { type };
    case 'jsonataTransform':
      return { type, config: { template: trimFormula } };
    case 'setValue':
      return { type, config: { fieldPath: '', fieldPathKind: componentPointer } };
    case 'setValues':
      return { type, config: { values: [{ fieldPath: '', fieldPathKind: componentPointer }] } };
    case 'emitEvent':
      return { type, config: { fieldId: '', eventType: 'field.value.changed', sourceId: '*' } };
    case 'runTemplate':
      return { type, config: { template: '' } };
    case 'setUIProperty':
      return { type, config: newSetting() };
    case 'setUIProperties':
      return { type, config: { properties: [newSetting()] } };
    default:
      throw new Error('Unknown behaviour step');
  }
}

export function newSetting(): BehaviourObject {
  return { fieldPath: '', fieldPathKind: componentPointer, target: 'field.visible', value: true };
}
