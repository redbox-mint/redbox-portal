import { inspectFormValidator } from '@researchdatabox/sails-ng-common';
import { readableLabel } from './form-config-labels';

export function treeValidatorLabel(
  validator: Record<string, unknown>,
  index: number,
  translate: (key: string, fallback: string) => string
): string {
  const { name, label, message } = validator;
  for (const value of [label, name, message]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const fallback =
      value === '@validator-error-jcu-missing-privacy-data-information'
        ? 'Missing privacy and data sensitivity information'
        : value.startsWith('@')
          ? readableLabel(value.replace(/^@(?:validator-error-)?(?:jcu-)?/, ''))
          : value;
    return translate(value, fallback);
  }
  return `${inspectFormValidator(validator).name} ${index + 1}`;
}
