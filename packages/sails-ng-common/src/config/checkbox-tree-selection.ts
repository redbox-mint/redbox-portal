import { formValueText } from './form-value-text.js';

/** Resolve the code stored for a checkbox tree option. Vocabulary terms may carry a full URI as notation. */
export function checkboxTreeStoredCode(option: { notation?: unknown; value?: unknown }): string {
  const notation = formValueText(option.notation).trim();
  const value = formValueText(option.value).trim();
  return !notation ||
    (value && (notation.includes('://') || notation.endsWith('/' + value) || notation.endsWith('#' + value)))
    ? value
    : notation;
}

/** Older metadata can use the complete notation or the value at the end of it. */
export function checkboxTreeSelectionKeys(...values: unknown[]): string[] {
  const keys = new Set<string>();
  for (const value of values) {
    const candidate = formValueText(value).trim();
    if (!candidate) continue;
    keys.add(candidate);
    const suffixIndex = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('#'));
    if (suffixIndex >= 0 && suffixIndex < candidate.length - 1) keys.add(candidate.slice(suffixIndex + 1));
  }
  return [...keys];
}
