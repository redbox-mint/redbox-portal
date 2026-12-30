import type { FormConfigFrame, RequiredWhen } from '@researchdatabox/sails-ng-common';

export interface Validator {
  class: string;
  requiredWhen?: RequiredWhen;
  message?: unknown;
  config?: unknown;
  groups?: { include?: string[]; exclude?: string[] };
}

export interface Definition {
  name: string | null;
  component: { class: string; config?: ComponentConfig };
  layout?: {
    class?: string;
    config?: Record<string, unknown> & { label?: string; buttonLabel?: string; visible?: boolean };
  };
  model?: { class: string; config?: Record<string, unknown> & { validators?: Validator[] } };
  constraints?: {
    allowModes?: string[];
    denyModes?: string[];
    authorization?: { allowRoles?: string[]; denyRoles?: string[] };
  };
  expressions?: Record<string, unknown>[];
  overrides?: { reusableFormName?: string; replaceName?: string; formModeClasses?: { edit?: unknown; view?: unknown } };
}

export interface ChoiceOption {
  label: string;
  value: string;
  disabled?: boolean;
  id?: string;
  notation?: string;
  children?: ChoiceOption[];
}

interface ComponentConfig extends Record<string, unknown> {
  label?: string;
  componentDefinitions?: Definition[];
  tabs?: Definition[];
  panels?: Definition[];
  elementTemplate?: Definition;
  enabledValidationGroups?: string[];
  questions?: unknown[];
  options?: unknown;
  treeData?: unknown;
  vocabRef?: string;
  inlineVocab?: boolean;
  multipleValues?: boolean;
  booleanMode?: boolean;
  operation?: string;
  targetStep?: string;
}

export interface Operation {
  enabledValidationGroups?: unknown;
  label?: string;
  description?: string;
  roles?: unknown;
  allowedTargetSteps?: unknown;
}

export interface ValidationGroup {
  description?: unknown;
  initialMembership?: unknown;
}

export interface Draft extends Pick<FormConfigFrame, 'behaviours' | 'serverSyncOnSave' | 'debugValue'> {
  name: string;
  componentDefinitions: Definition[];
  validationOperations?: Record<string, Operation>;
  validationGroups?: Record<string, ValidationGroup>;
  enabledValidationGroups?: string[];
  validators?: unknown;
  attachmentFields?: string[];
}

export interface Node {
  definition: Definition;
  label: string;
  pointer: string;
  parent?: Node;
  depth: number;
  children: Node[];
  siblings?: Definition[];
  index: number;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function pointerKey(key: string): string {
  return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

export function decodePointerKey(segment: string): string {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~');
}

export function readPointer(value: unknown, pointer: string): unknown {
  return pointer
    .split('/')
    .slice(1)
    .reduce<unknown>((current, segment) => {
      const key = decodePointerKey(segment);
      if ((isObject(current) || Array.isArray(current)) && Object.hasOwn(current, key))
        return Reflect.get(current, key);
      return undefined;
    }, value);
}

export function parseDraft(value: unknown): Draft | undefined {
  if (!isObject(value) || typeof value['name'] !== 'string' || !Array.isArray(value['componentDefinitions']))
    return undefined;
  function validRecord(value: unknown, check: (item: Record<string, unknown>) => boolean): boolean {
    return value === undefined || (isObject(value) && check(value));
  }
  function list(value: unknown): boolean {
    return value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));
  }
  function definition(value: unknown): boolean {
    if (!isObject(value) || (typeof value['name'] !== 'string' && value['name'] !== null)) return false;
    const component = value['component'];
    if (!isObject(component) || typeof component['class'] !== 'string') return false;
    if (
      !validRecord(
        component['config'],
        config =>
          (config['label'] === undefined || typeof config['label'] === 'string') &&
          list(config['enabledValidationGroups']) &&
          ['componentDefinitions', 'tabs', 'panels'].every(
            key => config[key] === undefined || (Array.isArray(config[key]) && config[key].every(definition))
          ) &&
          (config['elementTemplate'] === undefined || definition(config['elementTemplate']))
      )
    )
      return false;
    return (
      validRecord(
        value['layout'],
        layout =>
          typeof layout['class'] === 'string' &&
          validRecord(layout['config'], config =>
            ['label', 'buttonLabel'].every(key => config[key] === undefined || typeof config[key] === 'string')
          )
      ) &&
      validRecord(
        value['model'],
        model =>
          typeof model['class'] === 'string' &&
          validRecord(
            model['config'],
            config =>
              config['validators'] === undefined ||
              (Array.isArray(config['validators']) &&
                config['validators'].every(
                  validator =>
                    isObject(validator) &&
                    typeof validator['class'] === 'string' &&
                    validRecord(validator['groups'], groups => list(groups['include']) && list(groups['exclude']))
                ))
          )
      ) &&
      validRecord(
        value['constraints'],
        constraints =>
          list(constraints['allowModes']) &&
          list(constraints['denyModes']) &&
          validRecord(constraints['authorization'], auth => list(auth['allowRoles']) && list(auth['denyRoles']))
      ) &&
      validRecord(
        value['overrides'],
        overrides => overrides['reusableFormName'] === undefined || typeof overrides['reusableFormName'] === 'string'
      )
    );
  }
  if (
    !value['componentDefinitions'].every(definition) ||
    !validRecord(value['validationGroups'], groups => Object.values(groups).every(isObject)) ||
    !validRecord(value['validationOperations'], operations => Object.values(operations).every(isObject)) ||
    !list(value['enabledValidationGroups'])
  )
    return undefined;
  // Keep the original object, including form behaviour pipelines and advanced settings.
  return value as unknown as Draft;
}

export function outline(definitions: Definition[]): Node[] {
  function nodes(items: Definition[], at: string, parent?: Node): Node[] {
    return items.map((item, index) => node(item, at + '/' + index, index, parent, items));
  }
  function node(definition: Definition, pointer: string, index: number, parent?: Node, siblings?: Definition[]): Node {
    const item: Node = {
      definition,
      pointer,
      index,
      parent,
      siblings,
      depth: (parent?.depth ?? 0) + 1,
      children: [],
      label:
        (parent?.definition.component.class === 'ReusableComponent' ? definition.overrides?.replaceName : undefined) ||
        definition.name ||
        (siblings ? '(Unnamed field)' : 'Repeatable item'),
    };
    const config = definition.component.config;
    const base = pointer + '/component/config/';
    for (const key of ['componentDefinitions', 'tabs', 'panels'] as const) {
      if (config?.[key]) item.children.push(...nodes(config[key], base + key, item));
    }
    if (config?.elementTemplate) item.children.push(node(config.elementTemplate, base + 'elementTemplate', 0, item));
    return item;
  }
  return nodes(definitions, '/componentDefinitions');
}

export function flatten(nodes: Node[]): Node[] {
  return nodes.flatMap(node => [node, ...flatten(node.children)]);
}

// Draft fields can contain legacy values of any JSON type. Keep their original
// text coercion for display and for comparisons that decide whether to save a change.
export function draftText(value: unknown): string {
  return String(value);
}

export const json = (value: unknown): string => JSON.stringify(value, null, 2) ?? '';

export interface Change {
  pointer: string;
  before: string;
  after: string;
}

export function changes(before: unknown, after: unknown, limit = 200): Change[] {
  const output: Change[] = [];
  function compare(left: unknown, right: unknown, pointer: string): void {
    if (left === right || output.length >= limit) return;
    if ((isObject(left) && isObject(right)) || (Array.isArray(left) && Array.isArray(right))) {
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
      for (const key of keys)
        compare(
          Object.hasOwn(left, key) ? Reflect.get(left, key) : undefined,
          Object.hasOwn(right, key) ? Reflect.get(right, key) : undefined,
          pointer + '/' + pointerKey(key)
        );
    } else output.push({ pointer: pointer || '/', before: json(left), after: json(right) });
  }
  compare(before, after, '');
  return output;
}

/** Find explicit references to a validation group across the current draft. */
export function validationGroupReference(draft: Draft, name: string): string | undefined {
  const quotes = ['"', "'", '`'];
  const mentionsGroup = (text: unknown) =>
    typeof text === 'string' && quotes.some(quote => text.includes(quote + name + quote));
  const includesGroup = (change: unknown) =>
    isObject(change) && [change['include'], change['exclude']].some(list => Array.isArray(list) && list.includes(name));
  function find(value: unknown, at: string): string | undefined {
    if (!isObject(value) && !Array.isArray(value)) return undefined;
    for (const [key, child] of Object.entries(value)) {
      const path = at + '/' + pointerKey(key);
      if (path === '/validationGroups') continue;
      if (key === 'enabledValidationGroups' && Array.isArray(child) && child.includes(name)) return path;
      if (key === 'groups' && includesGroup(child)) return path;
      if (
        isObject(child) &&
        child['target'] === 'form.enabledValidationGroups' &&
        (includesGroup(child['value']) ||
          [child['template'], child['condition'], child['valueTemplate']].some(mentionsGroup))
      )
        return path;
      const reference = find(child, path);
      if (reference) return reference;
    }
    return undefined;
  }
  return find(draft, '');
}
