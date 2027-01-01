import { formValueText } from './form-value-text.js';
import { checkboxTreeSelectionKeys, checkboxTreeStoredCode } from './checkbox-tree-selection.js';

export const requiredChoiceWithoutChoices = 'required-choice-without-choices';

export interface ChoiceOptionState {
  value?: unknown;
  disabled?: unknown;
}

export interface ChoiceTreeState extends ChoiceOptionState {
  notation?: unknown;
  hasChildren?: unknown;
  children?: unknown;
}

export function isChoiceOption(value: unknown): value is ChoiceOptionState {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasAvailableOption(options: unknown): boolean {
  return (
    Array.isArray(options) &&
    options.some(
      option => isChoiceOption(option) && option.disabled !== true && option.value != null && option.value !== ''
    )
  );
}

export function hasAvailableTreeOption(nodes: unknown, leafOnly: boolean, maxDepth: number, depth = 1): boolean {
  return (
    Array.isArray(nodes) &&
    nodes.some(node => {
      if (!isChoiceOption(node)) return false;
      const { children, hasChildren } = node as ChoiceTreeState;
      const branch = hasChildren === true || (Array.isArray(children) && children.length > 0);
      return (
        (node.disabled !== true && !!checkboxTreeStoredCode(node) && (!leafOnly || !branch)) ||
        ((maxDepth <= 0 || depth < maxDepth) && hasAvailableTreeOption(children, leafOnly, maxDepth, depth + 1))
      );
    })
  );
}

/** Keep retired codes in stored answers. Required needs at least one non-retired selection. */
export function choiceSelectionCodes(value: unknown, tree = false): unknown[] {
  return (Array.isArray(value) ? value : [value]).flatMap(item => {
    const code = tree && isChoiceOption(item) ? formValueText((item as ChoiceTreeState).notation).trim() : item;
    return code == null || code === '' ? [] : [code];
  });
}

export function disabledChoiceCodes(options: unknown, tree = false): unknown[] {
  if (!Array.isArray(options)) return [];
  return options.filter(isChoiceOption).flatMap(option => {
    const disabled =
      option.disabled === true
        ? tree
          ? checkboxTreeSelectionKeys(option.value, (option as ChoiceTreeState).notation)
          : [option.value]
        : [];
    return tree ? [...disabled, ...disabledChoiceCodes((option as ChoiceTreeState).children, true)] : disabled;
  });
}

export function hasOnlyDisabledChoices(value: unknown, options: unknown, tree = false): boolean {
  const selected = choiceSelectionCodes(value, tree);
  const retired = disabledChoiceCodes(options, tree);
  return (
    !!selected.length &&
    selected.every(code =>
      tree ? checkboxTreeSelectionKeys(code).some(key => retired.includes(key)) : retired.includes(code)
    )
  );
}
