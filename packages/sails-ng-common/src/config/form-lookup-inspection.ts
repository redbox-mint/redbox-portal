import { formValueText } from './form-value-text.js';
import { TypeaheadSourceTypes, type TypeaheadSourceType } from './component/typeahead-input.outline.js';
import { typeaheadCanStoreFreeText, typeaheadObjectFields } from './typeahead-answer-entry.js';

export interface LookupProvider {
  name: string;
  fields: Record<string, string>;
  resultPath?: string;
  available?: false;
  vocabularySearch?: { maxLabelLength: number | null; example?: { label: string; value: string } };
}

export type LookupProviders = Record<Exclude<TypeaheadSourceType, 'static'>, Record<string, LookupProvider>>;

export function vocabularyLookupIssue(search: LookupProvider['vocabularySearch'], minimum: number): string | undefined {
  if (!search) return undefined;
  if (search.maxLabelLength === null)
    return 'This vocabulary has no usable suggestions. Choose a vocabulary with entries or allow free text.';
  if (minimum > search.maxLabelLength)
    return (
      'The minimum search length is longer than every usable vocabulary label (' +
      search.maxLabelLength +
      ' characters). Shorten it so people can find an answer.'
    );
  return undefined;
}

const sourceKeys = {
  vocabulary: ['vocabRef', 'Vocabulary'],
  namedQuery: ['queryId', 'Named query'],
  external: ['provider', 'External provider'],
  service: ['serviceId', 'Lookup service'],
} as const;

export function lookupSource(config: Record<string, unknown>) {
  const source = config.sourceType === undefined ? 'static' : config.sourceType;
  const type = TypeaheadSourceTypes.find(candidate => candidate === source);
  if (!type || type === 'static') return { type };
  const [key, label] = sourceKeys[type];
  const value = config[key];
  return { type, key, label, id: typeof value === 'string' ? value.trim() : '' };
}

export function inspectLookup(
  config: Record<string, unknown>,
  providers?: LookupProviders
): {
  source?: string;
  shown?: string;
  stored?: string;
  storedValue?: string;
  selection?: string;
  selectionNote?: string;
  mapping?: Array<{ key: string; field?: string }>;
  advanced?: string;
  unavailable?: string;
} {
  const { type, label, id } = lookupSource(config);
  const mode = config.valueMode === undefined ? 'value' : config.valueMode;
  const mapping = config.optionObjectFields;
  const normalized = typeaheadObjectFields(mapping);
  const objectFields = mode === 'optionObject' ? Object.entries(normalized) : [];
  const labelPath = formValueText(config.labelField).trim() || 'label';
  const canStoreText = typeaheadCanStoreFreeText(mode, labelPath, normalized);
  const entry = {
    selection: config.requireSelection === true || !canStoreText ? 'Choose a suggestion' : 'Suggestions or free text',
    selectionNote:
      config.requireSelection !== true && !canStoreText
        ? 'Unlisted text is discarded. Leaving the field restores any previously selected suggestion.'
        : undefined,
  };
  const fixed = type === 'static';
  const available = type && !fixed ? providers?.[type] : undefined;
  const provider = id && available && Object.hasOwn(available, id) ? available[id] : undefined;
  const source = fixed ? 'Fixed suggestions' : provider ? `${label} · ${provider.name}` : label;
  if (!source) return { advanced: 'This lookup uses an unrecognised source type. See Advanced for its settings.' };
  if (!fixed && !provider)
    return {
      ...entry,
      source,
      unavailable: id
        ? 'The selected source is unavailable. See Advanced for the saved settings.'
        : 'This lookup has no source selected. See Advanced for the saved settings.',
    };

  const mapped = type === 'namedQuery' || type === 'external';
  const fields = fixed ? { label: 'Option label', value: 'Option code' } : (provider?.fields ?? {});
  const field = (path: string) => (Object.hasOwn(fields, path) ? fields[path] : undefined);
  const path = (key: string, fallback: string) =>
    typeof config[key] === 'string' ? config[key].trim() || fallback : fallback;
  const shown = field(mapped ? path('labelField', 'label') : 'label');
  const stored = field(mapped ? path('valueField', 'value') : 'value');
  const objectField = (path: string) =>
    path === 'label' ? shown : path === 'value' ? stored : path === 'sourceType' ? 'Source type' : field(path);
  const result = {
    source,
    shown: typeof config.labelTemplate === 'string' && config.labelTemplate.trim() ? 'Custom display template' : shown,
    stored:
      mode === 'optionObject'
        ? objectFields.length
          ? 'Object with configured fields'
          : 'Object with label, value and source'
        : stored,
    ...(mode === 'optionObject' && !objectFields.length && { storedValue: stored }),
    mapping: objectFields.map(([key, value]) => ({
      key,
      field: typeof value === 'string' ? objectField(value.trim()) : undefined,
    })),
    ...entry,
  };
  const custom =
    !shown ||
    !stored ||
    result.shown !== shown ||
    result.mapping.some(row => !row.field) ||
    (type === 'external' && path('resultArrayProperty', '') !== (provider?.resultPath ?? '')) ||
    (mode !== 'value' && mode !== 'optionObject') ||
    config.multiSelect === true ||
    (mode === 'optionObject' && mapping != null && (typeof mapping !== 'object' || Array.isArray(mapping)));
  return {
    ...result,
    ...(provider?.available === false ? { unavailable: 'The named query is unavailable on this portal.' } : {}),
    ...(custom ? { advanced: 'This lookup uses custom result settings. See Advanced for the original mapping.' } : {}),
  };
}
