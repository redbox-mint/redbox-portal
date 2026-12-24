/** Shared grammar for external vocabulary URL placeholders. */
export function parseExternalTemplatePath(rawPath: string) {
  const [propertyPath, modifier, ...extra] = rawPath.split('|').map(part => part.trim());
  if (extra.length || (modifier !== undefined && modifier !== 'solr') ||
      !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.(?:[A-Za-z_$][A-Za-z0-9_$]*|\d+))*$/.test(propertyPath) ||
      propertyPath.split('.').some(segment => ['__proto__', 'constructor', 'prototype'].includes(segment))) {
    return undefined;
  }
  return { propertyPath, modifier };
}
