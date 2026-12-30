import { sanitizeTranslationHtml } from '../utilities/TranslationHtml.js';
import { formObject, walkFormConfig } from './FormConfigLint.js';

/** Apply the portal HTML policy to changed static strings while retaining legacy and moved blocks. */
export function sanitizeNewFormContent(configuration: unknown, installed: unknown): unknown {
  if (!formObject(configuration)) return configuration;
  const legacy = new Set<string>();
  const content = (definition: Record<string, unknown>) => {
    const component = definition.component;
    if (!formObject(component) || component.class !== 'ContentComponent' || !formObject(component.config)) return;
    const config = component.config;
    if (!config.template && config.contentIsTranslationCode !== true && typeof config.content === 'string')
      return config;
    return undefined;
  };
  if (formObject(installed)) {
    walkFormConfig(installed, definition => {
      const config = content(definition);
      if (config) legacy.add(config.content as string);
    });
  }
  let result = configuration;
  walkFormConfig(configuration, (definition, pointer) => {
    const config = content(definition);
    if (!config) return;
    const value = config.content as string;
    if (legacy.has(value) || !value.includes('<')) return;
    const sanitized = sanitizeTranslationHtml(value);
    if (value === sanitized) return;
    if (result === configuration) result = structuredClone(configuration);
    const keys = (pointer + '/component/config').slice(1).split('/');
    const target = keys.reduce((node, key) => (node as Record<string, unknown>)[key], result as unknown);
    if (formObject(target)) target.content = sanitized;
  });
  return result;
}
