import type { RecordContract, RecordContractEffectiveForm } from '../record-contract/index.js';

export interface ReadContractCandidate {
  readonly recordType: string;
  readonly workflowStep: string;
  readonly form: string;
  readonly configuration: RecordContractEffectiveForm;
}

export type ConditionalReason =
  'question-tree-rule' | 'question-tree-child' | 'component-expression' | 'unrepresentable-condition';

export type CatalogueScalar = 'STRING' | 'NUMBER' | 'INTEGER' | 'BOOLEAN' | 'DATETIME' | 'OBJECT' | 'JSON' | 'MIXED';
export type CatalogueCardinality = 'SCALAR' | 'LIST';
export interface CatalogueVariant {
  workflowStage: string;
  form: string;
}
export interface CatalogueChoice {
  label: string;
  value: string | number | boolean;
}
export interface SharedCatalogueField {
  canonicalId: string;
  path: string;
  tokens: readonly string[];
  scalarType: CatalogueScalar;
  dateFormat?: 'date' | 'date-time';
  cardinality: CatalogueCardinality;
  repeating: boolean;
  nested: boolean;
  repeatingSubfield: boolean;
  repeatingGroupId: string | null;
  nullable: boolean;
  selectable: boolean;
  availableInAllVariants: boolean;
  presentInVariants: readonly CatalogueVariant[];
  componentTypes: readonly string[];
  choices: CatalogueChoice[];
  controlledInAllVariants?: boolean;
  vocabulary?: string;
  label: string;
  labelKey: string | null;
  displayLabel: string;
  displayLabelKey: string | null;
  group: string;
  groupKey: string | null;
  groupPath: string[];
  identity?: boolean;
  defaultColumn?: number;
  conditional: { isConditional: boolean; reasons: readonly ConditionalReason[] };
  isRelatedDisplayTarget: boolean;
  unavailableReason: string | null;
}

export interface SharedFieldCatalogue {
  recordType: string;
  recordTypeLabel: string;
  recordTypeLabelKey: string | null;
  variants: readonly CatalogueVariant[];
  fields: readonly SharedCatalogueField[];
  revision: string;
  contracts: readonly RecordContract[];
}
