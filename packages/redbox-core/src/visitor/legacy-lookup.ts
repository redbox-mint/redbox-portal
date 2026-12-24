export function resolveTypeaheadSourceType(
  definition: Record<string, unknown>
): 'namedQuery' | 'vocabulary' | 'static' | 'external' | 'service' {
  const legacySourceType = String(definition.sourceType ?? '')
    .trim()
    .toLowerCase();
  if (legacySourceType === 'query' || legacySourceType === 'namedquery') {
    return 'namedQuery';
  }
  if (legacySourceType === 'service') {
    return 'service';
  }
  if (legacySourceType === 'external') {
    return 'external';
  }
  if (legacySourceType === 'vocabulary') {
    return 'vocabulary';
  }
  if (Array.isArray(definition.options) || Array.isArray(definition.staticOptions)) {
    return 'static';
  }
  if (definition.vocabQueryId || definition.queryId) {
    return 'namedQuery';
  }
  if (definition.vocabRef || definition.vocabId) {
    return 'vocabulary';
  }
  if (definition.serviceId) {
    return 'service';
  }
  if (definition.provider) {
    return 'external';
  }
  return 'namedQuery';
}

export function legacyLookupId(definition: Record<string, unknown>, source: ReturnType<typeof resolveTypeaheadSourceType>): string {
  switch (source) {
    case 'vocabulary': return String(definition.vocabRef ?? definition.vocabId ?? '').trim();
    case 'namedQuery': return String(definition.vocabQueryId ?? definition.queryId ?? '').trim();
    case 'external': return String(definition.provider ?? '').trim();
    case 'service': return String(definition.serviceId ?? '').trim();
    case 'static': return '';
  }
}
