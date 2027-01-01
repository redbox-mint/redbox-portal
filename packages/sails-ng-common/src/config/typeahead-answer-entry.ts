import lodash from 'lodash';
import type { TypeaheadInputModelOptionValue, TypeaheadOption } from './component/typeahead-input.outline.js';
import { formValueText } from './form-value-text.js';

export function typeaheadObjectFields(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.entries(value).reduce<Record<string, string>>((fields, [key, value]) => {
    const name = key.trim();
    const path = formValueText(value).trim();
    if (name && path) fields[name] = path;
    return fields;
  }, {});
}

export function typeaheadLabelMapping(label: string, name: string, path: string): boolean {
  return name === label || path === label || name === 'label' || path === 'label';
}

export function typeaheadCanStoreFreeText(mode: unknown, label: string, fields: Record<string, string>): boolean {
  const mappings = Object.entries(fields);
  return (
    mode !== 'optionObject' ||
    !mappings.length ||
    mappings.some(([name, path]) => typeaheadLabelMapping(label, name, path))
  );
}

export function typeaheadMinChars(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 2;
}

export function typeaheadMaxResults(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 25;
}

export function normalizeStaticTypeaheadOption(option: Partial<TypeaheadOption> | null | undefined): TypeaheadOption {
  return {
    label: String(option?.label ?? ''),
    value: String(option?.value ?? ''),
    sourceType: option?.sourceType ?? 'static',
    historical: option?.historical === true,
    disabled: option?.disabled === true,
    raw: option?.raw,
  };
}

export function matchingStaticTypeaheadOptions(
  term: string,
  options: TypeaheadOption[],
  limit: number
): TypeaheadOption[] {
  const query = term.trim().toLowerCase();
  const matches = query
    ? options.filter(option => option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query))
    : options;
  return matches.slice(0, limit);
}

export function typeaheadSelectedObject(
  option: TypeaheadOption,
  fields: Record<string, string>
): TypeaheadInputModelOptionValue {
  if (!Object.keys(fields).length) return { label: option.label, value: option.value, sourceType: option.sourceType };
  const source = option.raw ?? option;
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, path]) => {
      const value =
        path === 'label' || path === 'value' || path === 'sourceType' ? option[path] : lodash.get(source, path);
      return value === undefined ? [] : [[name, value]];
    })
  );
}

export function typeaheadValueMapping(value: string, name: string, path: string): boolean {
  return name === value || path === value || name === 'value' || path === 'value';
}

export function typeaheadStoredField(
  answer: Record<string, unknown>,
  fields: Record<string, string>,
  source: string,
  matches: (field: string, name: string, path: string) => boolean
): unknown {
  const entries = Object.entries(fields).filter(([name]) => answer[name] !== undefined);
  const field =
    entries.find(([, path]) => path === source) ?? entries.find(([name, path]) => matches(source, name, path));
  return field && answer[field[0]];
}

export function typeaheadStoredLabel(
  answer: Record<string, unknown>,
  fields: Record<string, string>,
  label: string,
  value: string
): string {
  return formValueText(
    answer.label ??
      typeaheadStoredField(answer, fields, label, typeaheadLabelMapping) ??
      answer[label] ??
      typeaheadStoredField(answer, fields, value, typeaheadValueMapping) ??
      answer[value] ??
      answer.value
  );
}
