const unsafe = new Set(['__proto__', 'constructor', 'prototype']);

/** Shared grammar for external vocabulary URL placeholders. */
export function parseExternalTemplatePath(rawPath: string) {
  const [propertyPath, modifier, ...extra] = rawPath.split('|').map(part => part.trim());
  if (extra.length || (modifier !== undefined && modifier !== 'solr') ||
      !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.(?:[A-Za-z_$][A-Za-z0-9_$]*|\d+))*$/.test(propertyPath) ||
      propertyPath.split('.').some(segment => unsafe.has(segment))) {
    return undefined;
  }
  return { propertyPath, modifier };
}
