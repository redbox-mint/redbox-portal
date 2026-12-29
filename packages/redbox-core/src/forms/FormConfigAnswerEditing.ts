import { isDeepStrictEqual } from 'node:util';
import jsonata from 'jsonata';
import {
  ExpressionsConditionKind,
  formArrangementPath,
  toBoolean,
  type FormAnswerKind,
  type FormAnswerRepair,
} from '@researchdatabox/sails-ng-common';
import { formConfigComponents } from './FormConfigCatalog';
import { formObject, walkFormConfig, type FormConfigFinding } from './FormConfigLint';

const disabledTargets = ['field.disabled', 'model.disabled', 'component.disabled', 'layout.disabled'];
const layers = ['component', 'layout', 'model'] as const;
const containerClasses = new Set([
  'GroupComponent',
  'RepeatableComponent',
  'TabComponent',
  'TabContentComponent',
  'AccordionComponent',
  'AccordionPanelComponent',
  'QuestionTreeComponent',
]);
const displayClasses = new Set([
  'ContentComponent',
  'SaveButtonComponent',
  'CancelButtonComponent',
  'DeleteButtonComponent',
  'TabNavButtonComponent',
]);
const parentPointer = /\/component\/config\/(?:componentDefinitions\/\d+|tabs\/\d+|panels\/\d+|elementTemplate)$/;

type JsonObject = Record<string, unknown>;
type Change = FormAnswerRepair['changes'][number];
interface BehaviourWriter {
  pointer: string;
  config: JsonObject;
  mayDisable: boolean;
  instruction?: string;
}

interface Entry {
  definition: JsonObject;
  pointer: string;
  origin: string;
  parent?: Entry;
  name: string;
  className: string;
  label: string;
  dataPath: Array<string | null>;
  componentPath: Array<string | null>;
  model: boolean;
  edit: boolean;
  itemTemplate: boolean;
  kind?: FormAnswerKind;
  descendants: Entry[];
}

function object(value: unknown): JsonObject {
  return formObject(value) ? value : {};
}

function config(node: JsonObject, layer: (typeof layers)[number]): JsonObject {
  return object(object(node[layer]).config);
}

function collect(form: unknown, translate: (token: string) => string | undefined): Entry[] {
  if (!formObject(form)) return [];
  const entries = new Map<string, Entry>();
  walkFormConfig(form, (definition, pointer, slot) => {
    if (!slot) return;
    const parent = entries.get(pointer.replace(parentPointer, ''));
    const name = typeof definition.name === 'string' ? definition.name : '';
    const component = object(definition.component);
    const className = String(component.class ?? '');
    const label = config(definition, 'layout').label || config(definition, 'component').label;
    const caption = typeof label === 'string' ? (translate(label) ?? label) : name;
    const constraints = object(definition.constraints);
    const allowed = Array.isArray(constraints.allowModes) ? constraints.allowModes : [];
    const denied = Array.isArray(constraints.denyModes) ? constraints.denyModes : [];
    const model = !!definition.model && !displayClasses.has(className);
    const itemTemplate = slot === 'elementTemplate';
    const dataPath = formArrangementPath(
      parent?.dataPath ?? [],
      {
        name,
        component: { class: className },
        model: model || undefined,
      },
      itemTemplate,
    );
    const componentPath = [...(parent?.componentPath ?? []), itemTemplate ? null : name];
    const origin = object(definition.previewDefinition).pointer;
    const entry: Entry = {
      definition,
      pointer,
      parent,
      name,
      className,
      model,
      itemTemplate,
      dataPath,
      componentPath,
      origin: typeof origin === 'string' ? origin : pointer,
      label: [parent?.label, caption || (itemTemplate ? 'Repeatable item' : name)].filter(Boolean).join(' / '),
      edit: (parent?.edit ?? true) && (!allowed.length || allowed.includes('edit')) && !denied.includes('edit'),
      descendants: [],
    };
    entries.set(pointer, entry);
    for (let ancestor = parent; ancestor; ancestor = ancestor.parent) ancestor.descendants.push(entry);
  });
  return [...entries.values()];
}

function rules(entry: Entry) {
  const expressions = entry.definition.expressions;
  return (Array.isArray(expressions) ? expressions : []).flatMap((expression, index) =>
    formObject(expression) && formObject(expression.config) ? [{ expression, config: expression.config, index }] : [],
  );
}

function disableFlags(entry: Entry) {
  // Repeatable rows take these flags from the instantiated repeatable.
  return entry.itemTemplate ? [] : layers.filter((layer) => config(entry.definition, layer).disabled === true);
}

function isProvenFalse(value: unknown, truthy: (value: unknown) => boolean = toBoolean): boolean {
  if (typeof value !== 'string') return false;
  try {
    return !truthy(JSON.parse(value));
  } catch {
    return false;
  }
}

function canDisable(rule: JsonObject) {
  return (
    !!rule.operation ||
    (!isProvenFalse(rule.template) &&
      !(rule.conditionKind === ExpressionsConditionKind.JSONata && isProvenFalse(rule.condition, Boolean)))
  );
}

function disabledWriter(entry: Entry, target: unknown): boolean {
  return (
    typeof target === 'string' &&
    disabledTargets.includes(target) &&
    entry.model &&
    (target !== 'layout.disabled' || !!entry.definition.layout)
  );
}

function isComputed(entry: Entry): boolean {
  if (
    !entry.model ||
    entry.itemTemplate ||
    !entry.edit ||
    entry.descendants.some((child) => child.model) ||
    config(entry.definition, 'model').defaultValue !== undefined
  )
    return false;
  if (!readonlySupported(entry)) return false;
  const fieldRules = rules(entry);
  const lockedReadOnly =
    config(entry.definition, 'component').readonly === true &&
    !fieldRules.some((rule) => rule.config.target === 'component.readonly');
  const lockedModel =
    config(entry.definition, 'model').disabled === true &&
    !fieldRules.some((rule) => disabledWriter(entry, rule.config.target));
  const locked = lockedReadOnly || lockedModel;
  const writers = fieldRules.filter((rule) => rule.config.target === 'model.value');
  const expression = writers[0]?.config;
  return (
    locked &&
    writers.length === 1 &&
    expression.condition == null &&
    expression.runOnFormReady !== false &&
    typeof expression.template === 'string' &&
    !!expression.template.trim() &&
    !expression.operation
  );
}

export function hasCalculatedAnswerCandidate(effective: unknown): boolean {
  return collect(effective, () => undefined).some(isComputed);
}

function relevantBehaviours(form: JsonObject, entries: Entry[]) {
  const resolved = new Map<Entry, BehaviourWriter[]>();
  const review: string[] = [];
  const behaviours = Array.isArray(form.behaviours) ? form.behaviours : [];
  function record(pointer: string, rule: JsonObject, defaults = rule, instruction?: string): void {
    if (!disabledTargets.includes(String(rule.target))) return;
    const explicit = Object.hasOwn(rule, 'fieldPath') || rule.hasFieldPathTemplate;
    const { fieldPath, fieldPathKind, hasFieldPathTemplate } = explicit ? rule : defaults;
    if (
      typeof fieldPath !== 'string' ||
      !fieldPath.startsWith('/') ||
      hasFieldPathTemplate ||
      (fieldPathKind && fieldPathKind !== 'componentJsonPointer')
    ) {
      review.push(pointer);
      return;
    }
    const segments = fieldPath
      .slice(1)
      .split('/')
      .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
    const matches = entries.filter(
      (entry) =>
        entry.edit &&
        entry.kind === 'stored' &&
        disabledWriter(entry, rule.target) &&
        entry.componentPath.length === segments.length &&
        entry.componentPath.every((part, index) =>
          part === null ? /^\d+$/.test(segments[index]) : part === segments[index],
        ),
    );
    if (matches.length !== 1) {
      if (
        !entries.some(
          (entry) =>
            entry.componentPath.length === segments.length &&
            entry.componentPath.every((part, index) => part === segments[index]),
        )
      )
        review.push(pointer);
      return;
    }
    const entry = matches[0];
    const items = resolved.get(entry) ?? [];
    const mayDisable =
      rule.valueTemplate !== undefined
        ? !isProvenFalse(rule.valueTemplate)
        : !Object.hasOwn(rule, 'value') || toBoolean(rule.value);
    items.push({ pointer, config: rule, mayDisable, instruction });
    resolved.set(entry, items);
  }
  behaviours.forEach((behaviour, index) => {
    if (!formObject(behaviour)) return;
    for (const key of ['actions', 'onError']) {
      const actions = behaviour[key];
      if (!Array.isArray(actions)) continue;
      actions.forEach((action, offset) => {
        if (!formObject(action) || !formObject(action.config)) return;
        const pointer = `/behaviours/${index}/${key}/${offset}/config`;
        if (action.type === 'setUIProperty') record(pointer, action.config);
        if (action.type === 'setUIProperties' && Array.isArray(action.config.properties)) {
          const defaults = action.config;
          action.config.properties.forEach((property, slot) => {
            if (formObject(property)) record(`${pointer}/properties/${slot}`, property, defaults);
          });
        }
        if (action.type === 'runTemplate' && action.config.applyResults === true) {
          const templatePointer = pointer + '/template';
          const instructions = literalBehaviourInstructions(action.config.template);
          if (!instructions) review.push(templatePointer);
          else
            instructions.forEach((instruction, slot) => {
              if (!instruction) review.push(templatePointer);
              else
                record(
                  templatePointer,
                  instruction,
                  instruction,
                  instructions.length > 1 ? `Instruction ${slot + 1}` : 'Instruction',
                );
            });
        }
      });
    }
  });
  return { resolved, review };
}

/** Inspect literal instructions without running a behaviour's template. */
function literalBehaviourInstructions(template: unknown): Array<JsonObject | undefined> | undefined {
  if (typeof template !== 'string') return undefined;
  try {
    const ast = object(jsonata(template).ast());
    const instructions =
      ast.type === 'unary' && ast.value === '[' && Array.isArray(ast.expressions) ? ast.expressions : [ast];
    return instructions.map((node) => {
      const instruction = object(node);
      if (instruction.type !== 'unary' || instruction.value !== '{' || !Array.isArray(instruction.lhs))
        return undefined;
      const values: JsonObject = {};
      for (const pair of instruction.lhs) {
        if (!Array.isArray(pair) || object(pair[0]).type !== 'string') return undefined;
        const key = object(pair[0]).value;
        const value = object(pair[1]);
        if (key === 'target' && value.type !== 'string') return undefined;
        if ((key === 'target' || key === 'fieldPath') && value.type === 'string') values[key] = value.value;
        if (key === 'value' && ['value', 'number', 'string'].includes(String(value.type))) values[key] = value.value;
      }
      return values;
    });
  } catch {
    return undefined;
  }
}

function readonlySupported(entry: Entry): boolean {
  return [entry, ...entry.descendants].every(
    (item) =>
      (!item.model && item !== entry) ||
      containerClasses.has(item.className) ||
      (object(item.definition).module !== 'custom' &&
        formConfigComponents.get(item.className)?.settings?.readOnly === true),
  );
}

export function analyseFormAnswerEditing(
  authored: unknown,
  effective: unknown,
  previous: unknown,
  translate: (token: string) => string | undefined,
): { answerKinds: Record<string, FormAnswerKind>; findings: FormConfigFinding[] } {
  const answerKinds: Record<string, FormAnswerKind> = {};
  const findings: FormConfigFinding[] = [];
  if (!formObject(authored)) return { answerKinds, findings };
  const source = new Map<string, JsonObject>();
  walkFormConfig(authored, (definition, pointer, slot) => {
    if (slot) source.set(pointer, definition);
  });
  const entries = collect(effective, translate);
  const storedPaths = new Set(
    collect(previous, translate)
      .filter((entry) => entry.model && entry.edit && !isComputed(entry))
      .map((entry) => JSON.stringify(entry.dataPath)),
  );

  const bindings = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.edit || !entry.model) continue;
    const path = JSON.stringify(entry.dataPath);
    bindings.set(path, (bindings.get(path) ?? 0) + 1);
  }

  for (const entry of entries) {
    if (!entry.edit || (!entry.model && !entry.descendants.some((child) => child.edit && child.model))) continue;
    const path = JSON.stringify(entry.dataPath);
    entry.kind =
      previous !== undefined && !storedPaths.has(path) && bindings.get(path) === 1 && isComputed(entry)
        ? 'calculated'
        : 'stored';
    if (source.get(entry.origin)?.component && object(source.get(entry.origin)?.component).class === entry.className)
      answerKinds[entry.origin] = answerKinds[entry.origin] === 'stored' ? 'stored' : entry.kind;
  }

  const behaviours = relevantBehaviours(authored, entries);
  for (const pointer of new Set(behaviours.review))
    findings.push({
      severity: 'warning',
      code: 'review-disabled-target',
      pointer,
      message: 'Review this behaviour. It may disable a stored answer and leave it out when the form saves.',
    });
  for (const entry of entries) {
    if (entry.kind !== 'stored' || !entry.model) continue;
    const flags = disableFlags(entry);
    const writers = rules(entry).filter((rule) => disabledWriter(entry, rule.config.target));
    const actions = behaviours.resolved.get(entry) ?? [];
    if (!flags.length && !writers.some((rule) => canDisable(rule.config)) && !actions.some((rule) => rule.mayDisable))
      continue;
    const raw = source.get(entry.origin);
    const reusable = findReusable(entry.origin, source);
    const direct =
      raw &&
      object(raw.component).class === entry.className &&
      (object(raw.overrides).replaceName ?? raw.name) === entry.definition.name;
    const repair =
      raw && readonlySupported(entry) && !actions.some((rule) => rule.instruction)
        ? planRepair(entry, raw, !!direct, reusable, flags, writers, actions)
        : undefined;
    const children = entry.descendants.filter((child) => child.kind === 'stored' && child.model).length;
    const warning = (pointer: string, instruction?: string) =>
      findings.push({
        severity: 'warning',
        code: 'disabled-stored-answer',
        pointer,
        owner: entry.origin,
        message:
          `${entry.label}${instruction ? ` / ${instruction}` : ''}: This field is disabled. Disabled values are left out when the form saves, so an existing answer could be lost.` +
          (children ? ' Changing this section also protects answers inside it.' : '') +
          (!repair && reusable ? ` Make this change in the reusable source “${reusable.name}”.` : ''),
        ...(repair ? { fix: 'make-read-only', repair } : {}),
      });
    for (const layer of flags)
      warning(
        direct && config(raw, layer).disabled === true ? `${entry.origin}/${layer}/config/disabled` : entry.origin,
      );
    for (const rule of writers.filter((rule) => canDisable(rule.config))) {
      const authoredRules = raw?.expressions;
      const index = Array.isArray(authoredRules)
        ? authoredRules.findIndex(
            (item) =>
              isDeepStrictEqual(item, rule.expression) ||
              (formObject(item) && item.name === rule.expression.name && isDeepStrictEqual(item.config, rule.config)),
          )
        : -1;
      warning(index >= 0 ? `${entry.origin}/expressions/${index}/config/target` : entry.origin);
    }
    for (const rule of actions.filter((rule) => rule.mayDisable))
      warning(rule.instruction ? rule.pointer : rule.pointer + '/target', rule.instruction);
  }
  return {
    answerKinds,
    findings: [
      ...new Map(findings.map((finding) => [JSON.stringify([finding.pointer, finding.message]), finding])).values(),
    ],
  };
}

function findReusable(pointer: string, source: Map<string, JsonObject>) {
  for (let at = pointer; at; at = at.replace(parentPointer, '') === at ? '' : at.replace(parentPointer, '')) {
    const wrapper = source.get(at);
    const name = object(wrapper?.overrides).reusableFormName;
    if (wrapper && typeof name === 'string') return { wrapper, pointer: at, name };
  }
  return undefined;
}

function planRepair(
  entry: Entry,
  raw: JsonObject,
  direct: boolean,
  reusable: ReturnType<typeof findReusable>,
  flags: ReturnType<typeof disableFlags>,
  writers: ReturnType<typeof rules>,
  actions: BehaviourWriter[],
): FormAnswerRepair | undefined {
  const changes: Change[] = [];
  const dynamic = writers.length > 0 || actions.length > 0;
  const independentWriter = rules(entry).some((rule) => rule.config.target === 'component.readonly');
  if (rules(entry).some((rule) => rule.config.target === 'field.readonly')) return undefined;
  const independentLock = config(entry.definition, 'component').readonly === true || independentWriter;
  // The seed belongs to the converted expression state and must not overwrite any authored read-only state.
  const useSeparateState = dynamic && independentLock;
  const target = useSeparateState ? 'field.readonly' : 'component.readonly';
  const expressionList = raw.expressions;
  let instance: JsonObject | undefined;
  let instanceList: unknown[] | undefined;
  const prefix = entry.origin + '/component/config/componentDefinitions';

  if (!direct) {
    // Only immediate reusable entries can be addressed by the instance override contract.
    if (
      !reusable ||
      reusable.pointer !== entry.origin ||
      !entry.name ||
      entry.parent?.origin === entry.origin ||
      (Array.isArray(raw.expressions) && writers.length > 0)
    )
      return undefined;
    const children = config(raw, 'component').componentDefinitions;
    if (children !== undefined && !Array.isArray(children)) return undefined;
    instanceList = Array.isArray(children) ? children : undefined;
    if (instanceList?.some((child) => object(child).name === entry.name)) return undefined;
    instance = { name: entry.name, component: { class: entry.className } };
  }

  const fix = instance ?? raw;
  function fieldChange(layer: (typeof layers)[number], key: string, value: boolean | undefined) {
    const existing = fix[layer];
    if (!formObject(existing)) {
      const className = object(entry.definition[layer]).class;
      if (typeof className !== 'string') return;
      const definition = { class: className, config: { [key]: value } };
      if (instance) instance[layer] = definition;
      else changes.push({ pointer: `${entry.origin}/${layer}`, before: existing, after: definition });
    } else if (!formObject(existing.config)) {
      if (instance) existing.config = { [key]: value };
      else {
        const pointer = `${entry.origin}/${layer}/config`;
        const pending = changes.find((change) => change.pointer === pointer);
        if (pending) pending.after = { ...object(pending.after), [key]: value };
        else changes.push({ pointer, before: existing.config, after: { [key]: value } });
      }
    } else if (instance) {
      existing.config[key] = value;
    } else {
      changes.push({ pointer: `${entry.origin}/${layer}/config/${key}`, before: existing.config[key], after: value });
    }
  }

  for (const layer of flags) {
    if (!reusable && config(raw, layer).disabled !== true) return undefined;
    fieldChange(layer, 'disabled', reusable ? false : undefined);
  }
  if (!dynamic || (flags.length && !useSeparateState)) fieldChange('component', 'readonly', true);
  if (useSeparateState && flags.length && !writers.length) return undefined;

  if (!dynamic && independentWriter) {
    if (!direct || !Array.isArray(expressionList)) return undefined;
    const names = new Set(rules(entry).map((rule) => rule.expression.name));
    const baseName = 'preserve-read-only';
    let name = baseName;
    for (let suffix = 2; names.has(name); suffix++) name = baseName + '-' + suffix;
    changes.push({
      pointer: entry.origin + '/expressions',
      before: expressionList,
      after: [
        ...expressionList,
        { name, config: { target: 'field.readonly', initialReadonly: true, template: 'true' } },
      ],
    });
  }

  if (writers.length) {
    const converted = new Map(writers.map((rule) => [rule.index, rule]));
    const effectiveRules = rules(entry);
    const authored =
      Array.isArray(expressionList) &&
      expressionList.length === effectiveRules.length &&
      effectiveRules.every((rule) => {
        const candidate = object(expressionList[rule.index]);
        return candidate.name === rule.expression.name && isDeepStrictEqual(candidate.config, rule.config);
      });
    if (authored && direct) {
      for (const rule of writers) {
        const at = `${entry.origin}/expressions/${rule.index}/config`;
        changes.push({ pointer: at + '/target', before: rule.config.target, after: target });
        if (useSeparateState && flags.length && rule === writers[0])
          changes.push({ pointer: at + '/initialReadonly', before: rule.config.initialReadonly, after: true });
      }
    } else {
      if (!reusable || (!instance && expressionList !== undefined)) return undefined;
      const after = effectiveRules.map((rule) => ({
        ...rule.expression,
        config: converted.has(rule.index)
          ? {
              ...rule.config,
              target,
              ...(useSeparateState && flags.length && rule === writers[0] ? { initialReadonly: true } : {}),
            }
          : rule.config,
      }));
      if (instance) instance.expressions = after;
      else changes.push({ pointer: entry.origin + '/expressions', after });
    }
  }
  for (const writer of actions)
    changes.push({ pointer: writer.pointer + '/target', before: writer.config.target, after: 'field.readonly' });
  if (instance) {
    const wrapperComponent = object(raw.component);
    if (!formObject(wrapperComponent.config))
      changes.push({ pointer: entry.origin + '/component/config', after: { componentDefinitions: [instance] } });
    else changes.push({ pointer: prefix, before: instanceList, after: [...(instanceList ?? []), instance] });
  }
  return changes.length ? { owner: entry.origin, changes } : undefined;
}
