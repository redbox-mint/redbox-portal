import type { TranslationService } from '@researchdatabox/portal-ng-common';
import type { Definition } from './form-config-draft';

export function arrangementLabelToken({ component, layout }: Definition): string {
  const config = layout?.config;
  return config?.buttonLabel || config?.label || component.config?.label || '';
}

export function isSectionWrapper(componentClass: string): boolean {
  return componentClass === 'TabComponent' || componentClass === 'AccordionComponent';
}

export function previewFieldLabel(
  field: { name: string; label: string },
  translations: Record<string, string>,
  i18n: TranslationService
): string {
  const label =
    field.label && field.label !== field.name
      ? field.label
      : field.name && (field.name.startsWith('@') ? field.name : '@' + field.name);
  return label ? translateLabel(label, translations, i18n) : 'Item';
}

export function translateLabel(label: string, translations: Record<string, string>, i18n: TranslationService): string {
  return label.startsWith('@') ? (translation(label, translations, i18n) ?? readableLabel(label.slice(1))) : label;
}

export function readableLabel(label: string): string {
  const readable = label
    .replace(/^[\w.-]+:/, '')
    .replace(/^(?:(?:dmpt(?:-uon)?|fields?)[-_.])+/i, '')
    .replace(/_foaf[.:]Agent(?=_|$)/gi, '')
    .replace(/_[a-zA-Z][a-zA-Z\d-]*[.:]([A-Z]?)/g, (_, first: string) => '_' + first.toLowerCase())
    .replace(/(?<=[a-z\d])[A-Z](?=[a-z])/g, first => ' ' + first.toLowerCase())
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[-_.]+/g, ' ')
    .trim();
  return readable ? readable[0].toUpperCase() + readable.slice(1) : 'Item';
}

export function translation(
  key: string,
  translations: Record<string, string>,
  i18n: TranslationService
): string | undefined {
  const missing = '\u0000';
  const text = i18n.t(key, missing);
  if (text !== undefined && text !== missing && text !== key && text !== key.slice(1)) return text;
  return Object.hasOwn(translations, key) ? translations[key] : undefined;
}
