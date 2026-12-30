import { createHash } from 'node:crypto';
import type { SharedCatalogueField, SharedFieldCatalogue } from '../record-catalogue/types.js';
import { isReportingFieldPath, variantKey, viewPath } from './field-path.js';
import { reportingIdSchema } from './query.js';
import {
  ReportingError,
  type RecordTypeReportingConfig,
  type ReportingFieldDefinition,
  type ReportingFieldOverride,
} from './types.js';
import type { VisibilityByPath } from './visibility.js';

const envelope = new Map([
  ['record:createdOn', 'created'],
  ['record:workflowStep', 'workflowStage'],
  ['record:lastModified', 'lastModified'],
  ['record:form', 'form'],
]);
const envelopeAliases = new Set(envelope.values());

type FieldSemantics = Pick<ReportingFieldDefinition, 'type' | 'operations' | 'array'>;

function infer(field: SharedCatalogueField): FieldSemantics | undefined {
  if (field.repeatingSubfield || !field.selectable) return undefined;
  const controlled = field.controlledInAllVariants ?? Boolean(field.choices.length || field.vocabulary);
  if (field.cardinality === 'LIST') {
    if (field.scalarType !== 'STRING') return undefined;
    return { type: 'category', array: true, operations: controlled ? ['filter', 'group', 'read'] : ['read'] };
  }
  if (field.scalarType === 'BOOLEAN') return { type: 'boolean', operations: ['filter', 'group', 'read'] };
  if (field.scalarType === 'DATETIME') return { type: 'date', operations: ['filter', 'histogram', 'read'] };
  if (field.scalarType === 'NUMBER' || field.scalarType === 'INTEGER')
    return { type: 'number', operations: ['filter', 'read'] };
  if (field.scalarType !== 'STRING') return undefined;
  if (controlled || field.canonicalId === 'record:workflowStep' || field.canonicalId === 'record:form')
    return { type: 'category', operations: ['filter', 'group', 'read'] };
  return { type: 'text', operations: ['read'] };
}
function matchesSelector(id: string, selectors: readonly string[] = []): boolean {
  return selectors.some(
    selector => id === selector || (selector.startsWith('metadata:/') && id.startsWith(selector + '/'))
  );
}
export function validReportingOperations(field: FieldSemantics): boolean {
  return (
    (!field.array || field.type === 'category') &&
    (!field.operations.includes('histogram') || field.type === 'date') &&
    (!field.operations.some(op => op === 'sum' || op === 'average') || field.type === 'number') &&
    (!field.operations.includes('group') || ['category', 'boolean', 'number'].includes(field.type))
  );
}

function defaultFieldId(field: SharedCatalogueField): string {
  const alias = envelope.get(field.canonicalId);
  if (alias !== undefined) return alias;
  const key = field.tokens[1];
  if (
    field.canonicalId.startsWith('metadata:') &&
    field.tokens.length === 2 &&
    !envelopeAliases.has(key) &&
    reportingIdSchema.safeParse(key).success
  )
    return key;
  const base = field.tokens
    .slice(1)
    .map(token => token.replace(/[^A-Za-z0-9_-]/g, '_'))
    .join('__');
  const stem = /^[A-Za-z]/.test(base) ? base : `field_${base}`;
  return `${stem.slice(0, 71)}_${createHash('sha256').update(field.canonicalId).digest('hex').slice(0, 8)}`;
}

function allocateIds(
  fields: readonly { field: SharedCatalogueField; override?: ReportingFieldOverride }[]
): Map<string, string> {
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  const reserve = (key: string, id: string): void => {
    if (!reportingIdSchema.safeParse(id).success || taken.has(id)) throw new ReportingError('FORBIDDEN');
    taken.add(id);
    ids.set(key, id);
  };
  for (const { field, override } of fields) {
    if (override?.id !== undefined) reserve(field.canonicalId, override.id);
  }
  for (const { field } of fields) {
    if (!ids.has(field.canonicalId)) reserve(field.canonicalId, defaultFieldId(field));
  }
  return ids;
}

/** The view projection grants modeled leaves their saved value. The catalogue supplies
 * the declared keys inside such values. Structural containers never register a leaf at their root.
 */
function declaredFieldVisibility(paths: VisibilityByPath | undefined, tokens: readonly string[]) {
  for (let length = tokens.length; length >= 2; length--) {
    const visibility = paths?.get(viewPath(tokens.slice(0, length)));
    if (visibility) return visibility;
  }
  return undefined;
}

export function deriveReportingFieldsFromCatalogue(
  catalogue: SharedFieldCatalogue,
  visibilityByVariant: ReadonlyMap<string, VisibilityByPath>,
  config: RecordTypeReportingConfig,
  callerRoleNames: readonly string[]
): ReportingFieldDefinition[] {
  const overrides = config.overrides ?? {};
  // Resolve the configured ID namespace before applying caller-specific visibility.
  const supported = catalogue.fields
    .flatMap(field => {
      const id = field.canonicalId;
      if (!id.startsWith('metadata:') && !envelope.has(id)) return [];
      if (
        (config.exposure !== 'all-safe' && !matchesSelector(id, config.include)) ||
        matchesSelector(id, config.exclude)
      )
        return [];
      const override = Object.hasOwn(overrides, id) ? overrides[id] : undefined;
      if (override?.enabled === false) return [];
      const semantics = infer(field);
      const path = field.tokens.join('.');
      return semantics && isReportingFieldPath({ path, tokens: field.tokens })
        ? [{ field, semantics, path, override }]
        : [];
    })
    .sort((left, right) => (left.field.canonicalId < right.field.canonicalId ? -1 : 1));
  const ids = allocateIds(supported);
  const result: ReportingFieldDefinition[] = [];
  for (const { field, semantics, path, override } of supported) {
    const id = field.canonicalId;
    if (override?.allowedRoles && !override.allowedRoles.some(role => callerRoleNames.includes(role))) continue;
    const visibility = id.startsWith('metadata:')
      ? field.presentInVariants.map(variant =>
          declaredFieldVisibility(visibilityByVariant.get(variantKey(variant)), field.tokens)
        )
      : [];
    if (visibility.includes(undefined)) continue;
    const unverified =
      visibility.includes('unverified-conditional') ||
      field.conditional.reasons.some(reason => reason !== 'question-tree-rule');
    if (unverified) {
      if (override?.operations?.some(operation => operation !== 'read')) throw new ReportingError('FORBIDDEN');
      continue;
    }
    const conditional = field.conditional.isConditional || visibility.includes('record-conditional');
    const readOnly = conditional || !field.availableInAllVariants || field.isRelatedDisplayTarget;
    if (readOnly && override?.operations?.some(operation => operation !== 'read'))
      throw new ReportingError('FORBIDDEN');
    if (conditional && !config.includeConditionalReadFields) continue;
    const type = override?.type ?? semantics.type;
    const operations = override?.operations ?? (readOnly ? ['read'] : semantics.operations);
    const description = override?.description;
    const reported: ReportingFieldDefinition = {
      id: ids.get(id)!,
      catalogueId: id,
      path,
      tokens: field.tokens,
      label: override?.label ?? field.displayLabel.slice(0, 200),
      ...(description !== undefined ? { description } : {}),
      type,
      operations,
      ...(semantics.array ? { array: true } : {}),
    };
    if (
      !validReportingOperations(reported) ||
      (type !== semantics.type &&
        !(!semantics.array && field.scalarType === 'STRING' && ['text', 'category', 'date'].includes(type)))
    )
      throw new ReportingError('FORBIDDEN');
    result.push(reported);
  }
  if (result.length > 200) throw new ReportingError('LIMIT_EXCEEDED');
  return result;
}
