import { GraphQLError } from 'graphql';
import { buildSharedCatalogue, ReadCatalogueLimitError } from '../record-catalogue/catalogue';
import type { RecordContract } from '../record-contract';
import { fieldName, hash, metadataTypeName, type ReadShape } from './renderer';
import {
  GRID_LIMITS,
  type GridCatalogue,
  type GridCardinality,
  type GridField,
  type GridScalar,
  type GridEnvironment,
  type GridSelection,
} from './grid-types';
import { applyReadPresentationHints } from './read-contract';
import { formatRecordGridFingerprint } from '../RecordFormFingerprint';

export function isGridQueryError(error: unknown): boolean {
  return error instanceof GraphQLError && typeof error.extensions.code === 'string';
}

export function gridError(code: string, message: string): never {
  throw new GraphQLError(message, { extensions: { code } });
}
export { metadataFieldId } from '../record-catalogue/catalogue';

export interface CatalogueSnapshot {
  catalogue: GridCatalogue;
  bindings: Map<string, { tokens: string[]; type: GridScalar; cardinality: GridCardinality }>;
}

export function scopedContracts(
  contracts: readonly RecordContract[],
  recordType: string,
  stages: readonly string[] = []
): readonly RecordContract[] {
  if (typeof recordType !== 'string' || !recordType || recordType.length > 200)
    gridError('INVALID_SCOPE', 'Choose a registered record type.');
  if (
    !Array.isArray(stages) ||
    stages.length > GRID_LIMITS.stages ||
    stages.some(stage => typeof stage !== 'string' || !stage || stage.length > 200) ||
    new Set(stages).size !== stages.length
  )
    gridError('INVALID_SCOPE', 'Workflow scope is invalid or exceeds its bound.');
  const types = contracts.filter(contract => contract.context.recordType === recordType);
  if (!types.length) gridError('UNKNOWN_RECORD_TYPE', 'No readable contracts are registered for this record type.');
  for (const stage of stages)
    if (!types.some(contract => contract.context.workflowStep === stage))
      gridError('UNKNOWN_WORKFLOW_STAGE', 'Workflow stage has no registered read contract.');
  return types.filter(contract => !stages.length || stages.includes(contract.context.workflowStep));
}

// Only declared shapes can be projected in collection reads; opaque JSON remains unavailable.
function declaredSelection(shape: ReadShape): string | null {
  if (shape.kind === 'json') return null;
  if (shape.kind === 'array') return declaredSelection(shape.items);
  if (shape.kind !== 'object') return '';
  const children = Object.entries(shape.properties).map(([name, child]) => {
    const nested = declaredSelection(child);
    return nested === null ? null : `${fieldName(name)}${nested ? ` { ${nested} }` : ''}`;
  });
  return children.some(child => child === null) ? null : children.join(' ');
}
function selection(contract: RecordContract, tokens: readonly (string | null)[], shape: ReadShape): GridSelection {
  const names = tokens.filter((token): token is string => token !== null);
  const aliases = names.map((_, index) => `g_${hash(JSON.stringify([contract.context, names.slice(0, index + 1)]))}`);
  // Keep whole-object results separate from aliases used by selected child columns.
  if (shape.kind === 'object') aliases[aliases.length - 1] += '_object';
  let result = shape.kind === 'array' || shape.kind === 'object' ? (declaredSelection(shape) ?? '') : '';
  for (let index = names.length - 1; index >= 0; index--)
    result = `${aliases[index]}: ${fieldName(names[index])}${result ? ` { ${result} }` : ''}`;
  return {
    variant: metadataTypeName(contract),
    workflowStage: contract.context.workflowStep,
    form: contract.context.form,
    selection: `... on ${metadataTypeName(contract)} { ${result} }`,
    responsePath: ['metadata', ...aliases],
  };
}
export function buildCatalogue(
  contracts: readonly RecordContract[],
  recordType: string,
  stages: readonly string[],
  environment: Pick<GridEnvironment, 'recordTypeLabel' | 'workflowLabels'> = {}
): CatalogueSnapshot {
  const scoped = scopedContracts(contracts, recordType, stages);
  const selections = new Map<string, GridSelection[]>();
  const shared = (() => {
    try {
      return buildSharedCatalogue(scoped, recordType, [], {
        ...environment,
        onMetadataField: (contract, id, tokens, shape) => {
          const entries = selections.get(id) ?? [];
          entries.push(selection(contract, tokens, shape));
          selections.set(id, entries);
        },
      });
    } catch (error) {
      if (error instanceof ReadCatalogueLimitError) gridError('CATALOGUE_LIMIT', error.message);
      throw error;
    }
  })();
  const bindings: CatalogueSnapshot['bindings'] = new Map();
  const fields: GridField[] = [];
  for (const sharedField of shared.fields) {
    const {
      canonicalId: id,
      path,
      label,
      labelKey,
      displayLabel,
      displayLabelKey,
      group,
      groupKey,
      groupPath,
      repeatingSubfield,
      repeatingGroupId,
      scalarType,
      selectable,
      availableInAllVariants,
      nullable,
      nested,
      repeating,
      cardinality,
      choices,
      vocabulary,
      unavailableReason,
    } = sharedField;
    const field: GridField = {
      id,
      path,
      label,
      labelKey,
      displayLabel,
      displayLabelKey,
      group,
      groupKey,
      groupPath,
      repeatingSubfield,
      repeatingGroupId,
      scalarType,
      selectable,
      availableInAllVariants,
      nullable,
      nested,
      repeating,
      cardinality,
      choices,
      ...(vocabulary ? { vocabulary } : {}),
      unavailableReason,
      selections: selections.get(id) ?? [
        { variant: '', workflowStage: '', form: '', selection: path, responsePath: [path] },
      ],
      operators: [],
      filterable: false,
      sortable: false,
    };
    fields.push(field);
    if (unavailableReason) continue;
    field.operators =
      field.scalarType === 'STRING'
        ? ['EQ', 'CONTAINS', 'IPREFIX', 'IN', 'EXISTS']
        : field.scalarType === 'BOOLEAN'
          ? ['EQ', 'IN', 'EXISTS']
          : ['EQ', 'IN', 'GT', 'LT', 'BETWEEN', 'EXISTS'];
    field.filterable = true;
    field.sortable = true;
    bindings.set(field.id, { tokens: [...sharedField.tokens], type: field.scalarType, cardinality: field.cardinality });
  }
  const catalogue: GridCatalogue = {
    recordType,
    recordTypeLabel: shared.recordTypeLabel,
    recordTypeLabelKey: shared.recordTypeLabelKey,
    fields,
    variants: scoped.map(contract => ({
      typeName: metadataTypeName(contract),
      workflowStage: contract.context.workflowStep,
      form: contract.context.form,
    })),
    revision: '',
  };
  applyReadPresentationHints(catalogue, scoped);
  const revision = formatRecordGridFingerprint([
    { ...catalogue, fields: undefined },
    { semantics: 'mongo-record-collection/2' },
    ...catalogue.fields,
    ...scoped,
  ]);
  if (!revision) gridError('CATALOGUE_LIMIT', 'Field catalogue fingerprint exceeds its bound.');
  catalogue.revision = revision;
  return { catalogue, bindings };
}
