import {
  checkboxTreeStoredCode,
  formVisibilityAccess,
  formVisibilityRules,
  readGeneratedRulePair,
  requiredPredicates,
  requiredSourceKind,
  requiredWhenFromRule,
  ruleValueKind,
  widensFormVisibility,
  type RequiredWhen,
} from '@researchdatabox/sails-ng-common';
import { formObject, hasExpressionChoices, type FormConfigFinding } from './FormConfigLint';
import type { FormRuleIndex } from './FormConfigRules';

type Node = Record<string, unknown>;
const object = (value: unknown): Node => (formObject(value) ? value : {});
const stateTarget = /^(?:field|component|layout|model)\.(?:visible|disabled|readonly|value)$/;
const visibleTarget = /^(?:field|component|layout)\.visible$/;

function blocked(node: Node): boolean {
  return (
    [node.component, node.layout, node.model].some((layer) => object(object(layer).config).disabled === true) ||
    (Array.isArray(node.expressions) &&
      node.expressions.some((rule) =>
        /^(?:field|component|layout|model)\.disabled$/.test(String(object(object(rule).config).target)),
      ))
  );
}

export interface RuleChoiceCheck {
  source: string;
  pointer: string;
  field: string;
  code: string;
  reference: string;
  tree: boolean;
  leafOnly: boolean;
  maxDepth: number;
}

export function unavailableRuleChoice(
  check: Pick<RuleChoiceCheck, 'field' | 'pointer' | 'code' | 'source'>,
  label?: string,
): FormConfigFinding {
  return {
    code: 'rule-answer-unavailable',
    pointer: check.pointer,
    severity: 'warning',
    message: `Answer option unavailable. “${label ?? check.code}” is unavailable for “${check.field}”. Choose an available answer. A record with the stored code can still match.`,
    related: check.source + '/component/config/options',
  };
}

export function lintRequiredRules(
  nodes: ReadonlyMap<string, Node>,
  lineages: ReadonlyMap<string, readonly Node[]>,
  rules: FormRuleIndex,
  label: (node: Node) => string,
  findings: FormConfigFinding[],
  checkVocabulary?: (check: RuleChoiceCheck) => void,
): Map<string, { condition: RequiredWhen; rule: string; stillRestricted: boolean }> {
  const suggestions = new Map<string, { condition: RequiredWhen; rule: string; stillRestricted: boolean }>();
  const paths = new Map<string, string[]>();
  for (const [pointer, source] of Object.entries(rules.sources)) {
    if (!source.data) continue;
    const key = JSON.stringify(source.data);
    const matching = paths.get(key) ?? [];
    matching.push(pointer);
    paths.set(key, matching);
  }
  const editLineage = (pointer: string) =>
    (lineages.get(pointer) ?? []).every((node) => !formVisibilityRules(node, false).denyModes.includes('edit'));
  // The condition runs on Edit. Preserve the actual role restrictions while comparing access implication.
  const editPolicy = (pointer: string) =>
    formVisibilityAccess(
      (lineages.get(pointer) ?? []).map((node) => ({
        constraints: { ...object(node.constraints), allowModes: ['edit'], denyModes: [] },
      })),
    );
  const checkChoices = (source: string, pointer: string, answer: unknown, warning: boolean) => {
    const node = nodes.get(source);
    if (!node || typeof answer !== 'string' || hasExpressionChoices(node)) return;
    const component = object(node.component);
    const config = object(component.config);
    const tree = component.class === 'CheckboxTreeComponent';
    if (
      !tree &&
      !['CheckboxInputComponent', 'RadioInputComponent', 'DropdownInputComponent'].includes(String(component.class))
    )
      return;
    const base = { source, pointer, code: answer, field: label(node) };
    if (typeof config.vocabRef === 'string' && config.vocabRef) {
      if (warning)
        checkVocabulary?.({
          ...base,
          reference: config.vocabRef,
          tree,
          leafOnly: config.leafOnly !== false,
          maxDepth: Number(config.maxDepth) || 0,
        });
      return;
    }
    const options = tree ? config.treeData : config.options;
    // An absent options array can be supplied by custom runtime code.
    if (!Array.isArray(options)) return;
    let knownLabel: string | undefined;
    const match = (items: unknown[], depth: number, disabled = false): boolean =>
      items.some((raw) => {
        const option = object(raw);
        const children = Array.isArray(option.children) ? option.children : [];
        const unavailable = disabled || option.disabled === true;
        if ((tree ? checkboxTreeStoredCode(option) : option.value) === answer) {
          if (typeof option.label === 'string') knownLabel = option.label;
          if (!unavailable && (!tree || config.leafOnly === false || !children.length)) return true;
        }
        return (
          tree &&
          (Number(config.maxDepth) <= 0 || !config.maxDepth || depth < Number(config.maxDepth)) &&
          match(children, depth + 1, unavailable)
        );
      });
    if (!match(options, 1)) {
      if (warning)
        findings.push(
          unavailableRuleChoice(
            base,
            knownLabel ? label({ layout: { config: { label: knownLabel } }, name: answer }) : undefined,
          ),
        );
      return false;
    }
    return true;
  };
  const sourceFor = (path: string[]) =>
    paths.get(JSON.stringify(path))?.filter((pointer) => editLineage(pointer) && editPolicy(pointer) !== 'hidden') ??
    [];
  const valid = (owner: string, condition: unknown, pointer?: string): condition is RequiredWhen => {
    const predicates = requiredPredicates(condition);
    if (!predicates || owner.includes('/elementTemplate')) return false;
    return predicates.every((predicate) => {
      const candidates = sourceFor(predicate.sourcePath);
      const source = candidates[0];
      if (
        candidates.length !== 1 ||
        source === owner ||
        requiredSourceKind(nodes.get(source)) !== predicate.valueKind ||
        (lineages.get(source) ?? []).some(blocked) ||
        widensFormVisibility(editPolicy(source), editPolicy(owner))
      )
        return false;
      if (pointer) checkChoices(source, pointer, predicate.value, true);
      return true;
    });
  };
  for (const [owner, node] of nodes) {
    const expressions = Array.isArray(node.expressions) ? node.expressions : [];
    const pair = (i: number) =>
      readGeneratedRulePair(expressions, i, (path) => {
        const matches = paths.get(JSON.stringify(path)) ?? [];
        const kinds = [...new Set(matches.map((at) => ruleValueKind(nodes.get(at))).filter(Boolean))];
        return kinds.length === 1 ? kinds[0] : undefined;
      });
    const writes = expressions.flatMap((rule, index) =>
      visibleTarget.test(String(object(object(rule).config).target)) ? [index] : [],
    );
    for (const index of writes) {
      const first = object(expressions[index]);
      if (
        typeof first.name !== 'string' ||
        !/^(show|hide)-when(?:-|$)/.test(first.name) ||
        first.name.endsWith('-otherwise')
      )
        continue;
      const partner = expressions.findIndex((rule) => object(rule).name === first.name + '-otherwise');
      const pointer = owner + '/expressions/' + index;
      const identified = pair(index);
      if (identified) {
        for (const condition of identified.conditions) {
          const sources = paths.get(JSON.stringify(condition.path));
          if (sources?.length) checkChoices(sources[0], pointer, condition.answer, true);
        }
      } else if (partner >= 0) {
        const a = object(first.config);
        const b = object(object(expressions[partner]).config);
        if (
          a.target !== b.target ||
          a.template === b.template ||
          b.condition !== `$not(${a.condition})` ||
          a.conditionKind !== b.conditionKind ||
          a.runOnFormReady !== b.runOnFormReady
        )
          findings.push({
            severity: 'warning',
            code: 'rule-visibility-disagreement',
            owner,
            pointer,
            related: owner + '/expressions/' + partner,
            message: `Show and hide rules disagree on “${label(node)}”. Review the two conditions and what each rule does.`,
          });
      }
    }
    const first = writes.length === 2 && writes[1] === writes[0] + 1 ? pair(writes[0]) : undefined;
    const condition = first?.effect === 'show-when' ? requiredWhenFromRule(first.conditions) : undefined;
    if (
      condition &&
      valid(owner, condition) &&
      requiredPredicates(condition)?.every(
        (predicate) => checkChoices(sourceFor(predicate.sourcePath)[0], '', predicate.value, false) !== false,
      )
    ) {
      const others = (lineages.get(owner) ?? []).some(
        (ancestor) =>
          [ancestor.component, ancestor.layout, ancestor.model].some((layer) => {
            const settings = object(object(layer).config);
            return (
              settings.visible === false ||
              settings.disabled === true ||
              settings.readonly === true ||
              settings.type === 'hidden'
            );
          }) ||
          (Array.isArray(ancestor.expressions) &&
            ancestor.expressions.some(
              (rule, i) =>
                (ancestor !== node || !writes.includes(i)) &&
                stateTarget.test(String(object(object(rule).config).target)),
            )),
      );
      suggestions.set(owner, { condition, rule: owner + '/expressions/' + writes[0], stillRestricted: others });
    }
    const validators = object(object(node.model).config).validators;
    if (!Array.isArray(validators)) continue;
    validators.forEach((value, i) => {
      const rule = object(value);
      if (!Object.hasOwn(rule, 'requiredWhen') || rule.class !== 'required') return;
      const pointer = owner + '/model/config/validators/' + i;
      if (!valid(owner, rule.requiredWhen, pointer))
        findings.push({
          owner,
          pointer,
          severity: 'error',
          code: 'invalid-required-condition',
          message: `Check the Required condition for “${label(node)}”. Choose a supported stored answer that everyone who edits this field can read.`,
        });
    });
  }
  return suggestions;
}
