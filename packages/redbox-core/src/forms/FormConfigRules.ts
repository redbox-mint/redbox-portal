import { configText } from './config-text.js';
import jsonata from 'jsonata';
import type { FormBehaviourIndex } from './FormConfigBehaviours.js';
import {
  ExpressionsConditionKind,
  formAnswerSegment,
  getJSONPointerByArrayPaths,
  readGeneratedRulePair,
  requiredPredicates,
} from '@researchdatabox/sails-ng-common';
import { formConfigComponents } from './FormConfigCatalog.js';
import { formObject, type FormConfigFinding } from './FormConfigLint.js';

// Carries exact authored-pair recognition through construction and View transforms.
export const generatedRulePairStart = Symbol('generatedRulePairStart');

export interface FormRuleIndex {
  sources: Record<string, { event: string; layout: string; data?: string[]; repeatable?: boolean }>;
  uses: Record<string, string[]>;
  unresolved: number;
  behaviours?: FormBehaviourIndex;
}

type RuleProperty = 'condition' | 'template';
export interface RuleLocation {
  owner: string;
  pointer: string;
  field: string;
  name: string;
  property: RuleProperty;
}

export function ruleCompileFinding({ owner, pointer, field, name, property }: RuleLocation): FormConfigFinding {
  return {
    owner,
    pointer,
    severity: 'error',
    code: 'rule-cannot-compile',
    message: `Rule cannot compile. “${name}” on “${field}” has an invalid JSONata ${property}.`,
  };
}

export function isRuleDataCondition(kind: unknown): boolean {
  return kind === ExpressionsConditionKind.JSONata || kind === ExpressionsConditionKind.JSONataQuery;
}

type FormNode = Record<string, unknown>;
type RuleSource = FormRuleIndex['sources'][string];
const childPath = /\/component\/config\/(?:componentDefinitions\/\d+|tabs\/\d+|panels\/\d+|elementTemplate)$/;
const safeProperties = (target: string) =>
  !target.split(/[.[\]'"]+/).some(part => part === '__proto__' || part === 'prototype' || part === 'constructor');
const fixedTargets = new Set([
  'field.visible',
  'field.readonly',
  'field.disabled',
  'model.value',
  'model.disabled',
  'form.enabledValidationGroups',
]);
const commonProperties = new Set([
  'label',
  'visible',
  'readonly',
  'disabled',
  'tooltip',
  'description',
  'showValidIndicator',
]);

function supportedTarget(target: string, node: FormNode): boolean {
  if (!safeProperties(target)) return false;
  if (target === 'form.enabledValidationGroups') return true;
  const component = formObject(node.component) ? node.component : {};
  const componentClass = configText(component.class, '');
  if (target.startsWith('model.'))
    return (
      fixedTargets.has(target) &&
      (!!node.model || !!formConfigComponents.get(componentClass)?.modelClass || componentClass === 'ReusableComponent')
    );
  if (fixedTargets.has(target)) return !!node.component;
  const match = /^(component|layout)\.([\w$]+)(?:[.[]|$)/.exec(target);
  if (!match) return false;
  const layer = node[match[1]];
  const config = formObject(layer) && formObject(layer.config) ? layer.config : {};
  return (
    commonProperties.has(match[2]) ||
    Object.hasOwn(config, match[2]) ||
    componentClass === 'ReusableComponent' ||
    (match[1] === 'component' && !!formConfigComponents.get(componentClass)?.configKeys.includes(match[2]))
  );
}

function namedPath(ast: FormNode): string[] | undefined {
  if (ast.type === 'path' && Array.isArray(ast.steps)) {
    const steps = [...ast.steps];
    if (steps[0]?.type === 'variable' && steps[0].value === '') steps.shift();
    const [root, ...suffix] = steps;
    const plainName = (step: FormNode) =>
      step.type === 'name' &&
      typeof step.value === 'string' &&
      !step.stages &&
      !step.predicate &&
      !step.focus &&
      !step.index;
    if (!formObject(root) || !suffix.every(plainName)) return undefined;
    const base = plainName(root) && root.value === 'formData' ? [] : namedPath(root);
    return base ? [...base, ...suffix.map(step => step.value)] : undefined;
  }
  if (
    ast.type === 'function' &&
    formObject(ast.procedure) &&
    ast.procedure.type === 'variable' &&
    ast.procedure.value === 'lookup' &&
    Array.isArray(ast.arguments)
  ) {
    const [source, key] = ast.arguments;
    const prefix = formObject(source) ? namedPath(source) : undefined;
    if (prefix && formObject(key) && key.type === 'string' && typeof key.value === 'string')
      return [...prefix, key.value];
  }
  return undefined;
}

function dataReferences(ast: unknown, paths: string[][]): boolean {
  if (!formObject(ast)) return false;
  const path = namedPath(ast);
  if (path?.length) {
    paths.push(path);
    return false;
  }
  let dynamic =
    ast.type === 'wildcard' ||
    ast.type === 'descendant' ||
    ast.type === 'parent' ||
    (ast.type === 'name' && ['formData', 'querySource', 'runtimeContext', 'event'].includes(String(ast.value))) ||
    (ast.type === 'variable' && (ast.value === '' || ast.value === '$')) ||
    (ast.type === 'function' && formObject(ast.procedure) && ['eval', 'lookup'].includes(String(ast.procedure.value)));
  for (const value of Object.values(ast)) {
    for (const child of Array.isArray(value) ? value : [value]) dynamic = dataReferences(child, paths) || dynamic;
  }
  return dynamic;
}

export function ruleDataReferences(expression: string): { paths: string[][]; dynamic: boolean } {
  const paths: string[][] = [];
  const dynamic = dataReferences(jsonata(expression).ast(), paths);
  return { paths, dynamic };
}

export function analyseFormRules(
  nodes: ReadonlyMap<string, FormNode>,
  label: (node: FormNode) => string,
  findings: FormConfigFinding[],
  expanded: Array<[string, RuleSource]> = []
): FormRuleIndex {
  const index: FormRuleIndex = { sources: {}, uses: {}, unresolved: 0 };
  const eventPaths = new Map<string, string[]>();
  const dataPaths = new Map<string, string[]>();
  const paths = new Map<string, { event: string[]; layout: string[]; data: string[]; repeatable: boolean }>();
  const add = (map: Map<string, string[]>, path: string, pointer: string) => {
    if (!map.has(path)) map.set(path, []);
    map.get(path)!.push(pointer);
  };
  for (const [at, node] of nodes) {
    if (!at) continue;
    const parent = paths.get(at.replace(childPath, ''));
    const name = configText((formObject(node.overrides) ? node.overrides.replaceName : undefined) ?? node.name, '');
    const component = formObject(node.component) ? node.component : {};
    const className = configText(component.class, '');
    const hasModel = !!node.model || !!formConfigComponents.get(className)?.modelClass;
    const data = formAnswerSegment({ name, model: hasModel ? true : undefined, component: { class: className } });
    const repeatable = !!parent?.repeatable || at.endsWith('/elementTemplate');
    const source = {
      event: repeatable ? (parent?.event ?? []) : [...(parent?.event ?? []), ...(name ? [name] : [])],
      layout: repeatable ? (parent?.layout ?? []) : [...(parent?.layout ?? []), ...(name ? [name + '-layout'] : [])],
      data: [...(parent?.data ?? []), ...data],
      repeatable,
    };
    paths.set(at, source);
    const entry: RuleSource = {
      event: getJSONPointerByArrayPaths(source.event),
      layout: getJSONPointerByArrayPaths(source.layout),
      ...(data.length && !source.repeatable ? { data: source.data } : {}),
      ...(source.repeatable ? { repeatable: true } : {}),
    };
    index.sources[at] = entry;
    if (name && !repeatable) {
      add(eventPaths, entry.event, at);
      add(eventPaths, entry.layout, at);
    }
    if (entry.data) add(dataPaths, JSON.stringify(entry.data), at);
  }
  for (const [owner, source] of expanded) {
    if (!source.repeatable) {
      add(eventPaths, source.event, owner);
      add(eventPaths, source.layout, owner);
    }
    if (source.data) add(dataPaths, JSON.stringify(source.data), owner);
  }
  for (const [owner, node] of nodes) {
    const validators =
      formObject(node.model) && formObject(node.model.config) ? node.model.config.validators : undefined;
    if (Array.isArray(validators)) {
      for (const [position, validator] of validators.entries()) {
        if (!formObject(validator) || validator.class !== 'required') continue;
        for (const predicate of requiredPredicates(validator.requiredWhen) ?? []) {
          for (const source of new Set(dataPaths.get(JSON.stringify(predicate.sourcePath)))) {
            const pointer = owner + '/model/config/validators/' + position;
            const uses = (index.uses[source] ??= []);
            if (!uses.includes(pointer)) uses.push(pointer);
          }
        }
      }
    }
    if (!Array.isArray(node.expressions)) continue;
    for (const [position, rule] of node.expressions.entries()) {
      if (!formObject(rule) || typeof rule.name !== 'string' || !formObject(rule.config)) continue;
      const ruleName = rule.name;
      const first = readGeneratedRulePair(node.expressions, position);
      const pair = first ?? readGeneratedRulePair(node.expressions, position - 1);
      const pointer = owner + '/expressions/' + position;
      const field = label(node);
      const { condition, conditionKind, template, target, operation } = rule.config;
      const uses = new Set<string>();
      let dynamic = !!operation;
      let missingSource = '';
      const reportMissingSource = (property: string, detail: string) => {
        if (pair) missing(property, detail, property === 'condition' && !!first && first.effect !== 'read-only-when');
        else missingSource ||= property;
      };
      const missing = (property: string, detail: string, brokenVisibility?: boolean) =>
        findings.push({
          owner,
          pointer: pointer + '/config/' + property,
          code: 'rule-reference-missing',
          severity: 'warning',
          message: `Rule source or target is missing. “${ruleName}” on “${field}”. ${detail}`,
          ...(brokenVisibility && { brokenVisibility: { field, editOnly: first?.editOnly } }),
        });
      if (typeof target === 'string' && target && !supportedTarget(target, node))
        missing('target', `Choose a property supported by this field instead of “${target}”.`);
      if (typeof condition === 'string' && !isRuleDataCondition(conditionKind)) {
        const [path] = condition.split('::');
        const matches = eventPaths.get(path);
        if (matches) matches.forEach(source => uses.add(source));
        else if (
          !path ||
          path.includes('*') ||
          [...eventPaths.keys()].some(
            prefix =>
              path.startsWith(prefix + '/') &&
              (paths.get(eventPaths.get(prefix)![0])?.repeatable || /\/\d+(?:\/|$)/.test(path.slice(prefix.length)))
          )
        )
          dynamic = true;
        else reportMissingSource('condition', `Choose a field event source instead of “${path}”.`);
      }
      for (const property of ['condition', 'template'] as const) {
        const expression = property === 'condition' ? condition : template;
        if (
          expression === undefined ||
          expression === null ||
          (property === 'condition' && !isRuleDataCondition(conditionKind))
        )
          continue;
        try {
          if (typeof expression !== 'string' || !expression.trim()) throw new Error('Missing JSONata source');
          const { paths: references, dynamic: dynamicPath } = ruleDataReferences(expression);
          dynamic = dynamicPath || dynamic;
          const unknown = new Set<string>();
          for (const path of references) {
            let match = dataPaths.get(JSON.stringify(path));
            for (let length = path.length - 1; !pair && !match && length > 0; length--) {
              match = dataPaths.get(JSON.stringify(path.slice(0, length)))?.filter(source => {
                const definition = nodes.get(source);
                return (
                  definition && formObject(definition.component) && definition.component.class !== 'GroupComponent'
                );
              });
              if (!match?.length) match = undefined;
            }
            if (match) match.forEach(source => uses.add(source));
            else unknown.add(path.join(' / '));
          }
          if (unknown.size)
            reportMissingSource(
              property,
              `Check the stored answer path ${[...unknown].map(path => '“' + path + '”').join(', ')}.`
            );
        } catch {
          findings.push(
            ruleCompileFinding({ owner, pointer: pointer + '/config/' + property, field, name: ruleName, property })
          );
        }
      }
      if (missingSource)
        findings.push({
          owner,
          pointer: pointer + '/config/' + missingSource,
          code: 'rule-reference-missing',
          severity: 'warning',
          message: `An Advanced rule on “${field}” refers to a field that is missing. Review its source.`,
        });
      for (const source of uses) (index.uses[source] ??= []).push(pointer);
      if (dynamic) index.unresolved++;
    }
  }
  return index;
}
