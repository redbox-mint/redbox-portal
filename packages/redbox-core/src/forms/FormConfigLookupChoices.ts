import { configText } from './config-text.js';
import {
  matchingStaticTypeaheadOptions,
  normalizeStaticTypeaheadOption,
  typeaheadCanStoreFreeText,
  typeaheadMaxResults,
  typeaheadMinChars,
  typeaheadObjectFields,
  typeaheadSelectedObject,
  typeaheadStoredLabel,
  type LookupProvider,
  type TypeaheadOption,
} from '@researchdatabox/sails-ng-common';
import type { InlineVocabularyInput } from './VocabInlineFormConfigVisitor.js';

export async function vocabularyLookupSearch(
  input: InlineVocabularyInput,
  brand: string,
  reference: string,
  config: Record<string, unknown> = {}
): Promise<LookupProvider['vocabularySearch']> {
  const objectMode = config.valueMode === 'optionObject';
  const mappings = typeaheadObjectFields(config.optionObjectFields);
  const label = configText(config.labelField, 'label').trim() || 'label';
  const value = configText(config.valueField, 'value').trim() || 'value';
  let maxLabelLength: number | null = null;
  let example: { label: string; value: string } | undefined;
  let offset = 0;
  // Match the vocabulary endpoint's active entries and its labelLower containment search.
  while (true) {
    const page = await input.getEntries(brand, reference, { offset, limit: 1000 });
    if (!page) return undefined;
    for (const entry of page.entries) {
      if (entry.historical || !(entry.label || entry.value)) continue;
      if (objectMode) {
        const answer = typeaheadSelectedObject(
          { label: entry.label, value: entry.value, sourceType: 'vocabulary', raw: entry },
          mappings
        );
        if (
          !Object.keys(answer).length ||
          (!config.labelTemplate && !typeaheadStoredLabel(answer, mappings, label, value).trim())
        )
          continue;
      } else if (!entry.value?.trim()) continue;
      if (!example && entry.label?.trim() && entry.value?.trim()) example = { label: entry.label, value: entry.value };
      const length = (entry.labelLower ?? entry.label?.toLowerCase() ?? '').trim().length;
      maxLabelLength = Math.max(maxLabelLength ?? 0, length);
    }
    offset += page.entries.length;
    if (!page.entries.length || offset >= page.meta.total) return { maxLabelLength, ...(example && { example }) };
  }
}

export function inspectFixedLookupChoices(config: Record<string, unknown>) {
  const objectMode = config.valueMode === 'optionObject';
  const label = configText(config.labelField, 'label').trim() || 'label';
  const value = configText(config.valueField, 'value').trim() || 'value';
  const mappings = typeaheadObjectFields(config.optionObjectFields);
  const minimum = typeaheadMinChars(config.minChars);
  const limit = typeaheadMaxResults(config.maxResults);
  const options = Array.isArray(config.staticOptions)
    ? (config.staticOptions as TypeaheadOption[]).map(normalizeStaticTypeaheadOption)
    : [];
  const enabled = options.filter(option => !option.disabled);
  const terms = (option: TypeaheadOption) => {
    const values = [option.label.trim(), option.value.trim()];
    if (minimum === 0) values.push('');
    return [...values, ...values.map(value => value.toLowerCase())].filter(term => term.length >= minimum);
  };
  // A choice's full label or code is its most specific search. If all those
  // searches are too short or the result limit hides it, shorter searches cannot help.
  const reachable = (option: TypeaheadOption) =>
    terms(option).some(term => matchingStaticTypeaheadOptions(term, options, limit).includes(option));
  const storesAnswer = (option: TypeaheadOption) => {
    if (!objectMode) return !!option.value.trim();
    const answer = typeaheadSelectedObject(option, mappings);
    // A label template can supply a display value using record data. Confirm
    // the mapping itself is empty, otherwise let the record form evaluate it.
    return (
      Object.keys(answer).length > 0 &&
      (!!config.labelTemplate || !!typeaheadStoredLabel(answer, mappings, label, value).trim())
    );
  };
  const usable = enabled.filter(storesAnswer);
  const invalidMappings =
    objectMode && options.length
      ? Object.entries(mappings).flatMap(([name, path]) =>
          options.some(option => Object.hasOwn(typeaheadSelectedObject(option, { [name]: path }), name)) ? [] : [name]
        )
      : [];
  return {
    canType: config.requireSelection !== true && typeaheadCanStoreFreeText(config.valueMode, label, mappings),
    available: usable.some(reachable),
    blockedBySearch: usable.length
      ? usable.some(option => terms(option).length)
        ? 'maxResults'
        : 'minChars'
      : undefined,
    invalidMappings,
    emptyValues: objectMode ? [] : options.flatMap((option, index) => (option.value.trim() ? [] : [index])),
  };
}
