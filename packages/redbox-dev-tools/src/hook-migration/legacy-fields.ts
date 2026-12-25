import { sampler } from './value-domain';
import type { LegacyField, LegacyFormGraph } from '@researchdatabox/redbox-core';
import { credentialPath } from './static-config';
import { hash, json } from './files';

export const safeFieldKey = (key: string) =>
  /^[a-zA-Z_][\w-]*(?::[\w-]+)*$/.test(key) &&
  !['__proto__', 'prototype', 'constructor'].includes(key) &&
  !credentialPath([key], 'field');

const controls = new Set([
  'ButtonBarContainer',
  'Spacer',
  'EventHandler',
  'SaveButton',
  'CancelButton',
  'DeleteButton',
  'TabNavButton',
  'TabOrAccordionContainer',
  'TabContentContainer',
  'HtmlRaw',
  'AnchorOrButton',
]);

function layout(field: LegacyField, parent?: LegacyField) {
  const { raw } = field;
  const d = raw.definition;
  if (
    controls.has(raw.class) ||
    raw.compClass === 'SpacerComponent' ||
    (['Container', 'NotInFormField'].includes(raw.class) && raw.compClass === 'TextBlockComponent')
  )
    return true;
  if (raw.class !== 'Container') return false;
  if (
    raw.compClass === 'GenericGroupComponent' &&
    !(d?.name ?? d?.id) &&
    [d?.cssClasses, d?.cssClass].some(css => typeof css === 'string' && css.split(/\s+/).includes('form-inline'))
  )
    return true;
  // The visitor rewrites direct children of a tab to TabContentContainer.
  if (parent?.raw.class === 'TabOrAccordionContainer') return true;
  // Match the marker intentionally omitted by the v4 migration visitor.
  return (
    d?.id === 'form-render-complete' &&
    d.label === 'Test' &&
    Array.isArray(d.fields) &&
    d.fields.some(
      (child: any) =>
        (child?.class === 'TextBlock' || child?.compClass === 'TextBlockComponent') &&
        child?.definition?.value === 'will be empty'
    )
  );
}

// The graph is in pre-order. A repeatable row is the item at index zero,
// even when the template itself has a name.
export function legacyPaths(graph: LegacyFormGraph) {
  const entries = new Map<string, { source: string[]; presentation: boolean }>();
  const prefixes = new Map<string, string[]>();
  for (const field of graph.fields.values()) {
    const parentPath = field.path.replace(/\/definition\/fields\/\d+$/, '');
    const parent = parentPath === field.path ? undefined : graph.fields.get(parentPath);
    const prefix = prefixes.get(parentPath) ?? [];
    const presentation = layout(field, parent);
    const name = field.name ?? field.raw.definition?.path ?? field.raw.definition?.fieldName ?? field.raw.name;
    const tokens = typeof name === 'string' ? name.split('.') : [];
    const source = field.rowTemplate
      ? [...prefix, '0']
      : !presentation && tokens.every(safeFieldKey)
        ? [...prefix, ...tokens]
        : prefix;
    prefixes.set(field.path, field.rowTemplate || ['array', 'object'].includes(field.shape) ? source : prefix);
    entries.set(field.path, { source, presentation });
  }
  return entries;
}

export function summaryFields(graph: LegacyFormGraph, files?: Map<string, string | Buffer>) {
  const register = sampler(files);
  const paths = legacyPaths(graph);
  const covered = new Set<string>();
  for (const field of graph.fields.values()) {
    const { source, presentation } = paths.get(field.path)!;
    if (
      !presentation &&
      field.raw.class !== 'LinkValueComponent' &&
      source.length &&
      field.bindings.some(b => !b.companion && json(b.dataModel.map(String)) === json(source))
    )
      covered.add(json(source));
  }
  return [...graph.fields.values()].map(
    ({ path, shape, bindings, name, raw, repeatableDescendant, rowTemplate, vocabKeys }) => {
      const { source, presentation } = paths.get(path)!;
      const summary = {
        path,
        shape,
        ...(vocabKeys
          ? { vocabKeys: vocabKeys.filter(key => typeof key === 'string' && key.split('.').every(safeFieldKey)) }
          : {}),
        bindings,
        repeatableDescendant,
        rowTemplate,
        source,
        checkbox: raw.class === 'SelectionField' && raw.definition?.controlType === 'checkbox',
        presentation: presentation || (raw.class === 'LinkValueComponent' && !!name && covered.has(json(source))),
        name: typeof name === 'string' && name.split('.').every(safeFieldKey) ? name : undefined,
        component: typeof raw.class === 'string' && /^\w+$/.test(raw.class) ? raw.class : undefined,
        required: raw.definition?.required === true,
        options: Array.isArray(raw.definition?.options)
          ? (raw.definition.options as unknown[]).map(option =>
              hash(json(option && typeof option === 'object' && 'value' in option ? option.value : option))
            )
          : undefined,
      };
      register(summary, graph.fields.get(path)!);
      return summary;
    }
  );
}
