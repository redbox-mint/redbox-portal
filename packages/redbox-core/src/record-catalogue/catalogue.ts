import type { ContractNode, RecordContract } from '../record-contract/index.js';
import { formatRecordGridFingerprint } from '../RecordFormFingerprint.js';
import { fromTree, type ReadShape } from './read-shape.js';
import type {
  CatalogueCardinality,
  CatalogueChoice,
  CatalogueScalar,
  CatalogueVariant,
  ConditionalReason,
  SharedCatalogueField,
  SharedFieldCatalogue,
} from './types.js';

export const READ_CATALOGUE_FIELD_LIMIT = 1_000;
export class ReadCatalogueLimitError extends Error {}
const scalarShapes = ['string', 'number', 'integer', 'boolean'];
const queryScalars: readonly CatalogueScalar[] = ['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'DATETIME'];

const recordFields = [
  ['oid', 'OID', 'STRING', 'redboxOid'],
  ['recordType', 'Record type', 'STRING', 'metaMetadata.type'],
  ['workflowStep', 'Workflow stage', 'STRING', 'workflow.stage'],
  ['form', 'Form', 'STRING', 'metaMetadata.form'],
  ['createdOn', 'Created on', 'DATETIME', 'metaMetadata.createdOn'],
  ['lastModified', 'Last modified', 'DATETIME', 'lastSaveDate'],
] as const;
function pointer(tokens: readonly (string | null)[]): string {
  return '/' + tokens.map(token => (token === null ? '*' : token.replace(/~/g, '~0').replace(/\//g, '~1'))).join('/');
}
export function metadataFieldId(tokens: readonly (string | null)[]): string {
  return tokens.includes(null) ? `metadata-list:${JSON.stringify(tokens)}` : `metadata:${pointer(tokens)}`;
}
function nodeHints(
  node: ContractNode,
  shape: ReadShape,
  tokens: readonly (string | null)[] = [],
  output = new Map<
    string,
    {
      label?: string;
      shortLabel?: string;
      groups?: string[];
      vocabulary?: string;
      scalarTypes: Set<CatalogueScalar | 'DATE'>;
      choices: CatalogueChoice[];
      configuredChoices: CatalogueChoice[];
    }
  >(),
  groups: string[] = []
) {
  if (node.annotations?.writeOnly || (shape.kind === 'json' && shape.reason === 'restricted-shape')) return output;
  const id = metadataFieldId(tokens);
  const hint = output.get(id) ?? {
    choices: [],
    configuredChoices: [],
    scalarTypes: new Set<CatalogueScalar | 'DATE'>(),
  };
  const configuredGroups = node.annotations?.extensions?.['x-redbox-group-path'];
  const currentGroups = [
    ...groups,
    ...(Array.isArray(configuredGroups)
      ? configuredGroups.filter((group): group is string => typeof group === 'string')
      : []),
  ];
  hint.groups ??= [...new Set(currentGroups)];
  const shortLabel = node.annotations?.extensions?.['x-redbox-short-label'];
  if (typeof shortLabel === 'string') hint.shortLabel ??= shortLabel;
  if (node.kind === 'scalar') {
    const format = node.annotations?.extensions?.['x-redbox-format'];
    hint.scalarTypes.add(
      node.annotations?.extensions?.['x-redbox-format-conflict'] === true
        ? 'MIXED'
        : node.scalarType === 'string' && format === 'date'
          ? 'DATE'
          : node.scalarType === 'string' && format === 'date-time'
            ? 'DATETIME'
            : scalarType(fromTree(node))
    );
  }
  const label = node.annotations?.extensions?.['x-redbox-label'] ?? node.annotations?.description;
  if (typeof label === 'string' && !hint.label) hint.label = label;
  const vocabulary = node.annotations?.extensions?.['x-redbox-vocabulary'];
  if (typeof vocabulary === 'string') hint.vocabulary ??= vocabulary;
  if (node.kind === 'scalar')
    hint.choices.push(
      ...(node.enum ?? []).filter(value => value !== null).map(value => ({ label: String(value), value }))
    );
  const choices = node.annotations?.extensions?.['x-redbox-choice-labels'];
  if (Array.isArray(choices))
    for (const choice of choices)
      if (
        choice &&
        typeof choice === 'object' &&
        !Array.isArray(choice) &&
        typeof choice.label === 'string' &&
        ['string', 'number', 'boolean'].includes(typeof choice.value)
      ) {
        const configured = { label: choice.label, value: choice.value as string | number | boolean };
        hint.choices.push(configured);
        hint.configuredChoices.push(configured);
      }
  output.set(id, hint);
  if (node.kind === 'object' && shape.kind === 'object')
    for (const [key, child] of Object.entries(node.properties))
      if (Object.hasOwn(shape.properties, key))
        nodeHints(
          child,
          shape.properties[key],
          [...tokens, key],
          output,
          typeof label === 'string' && tokens.length ? [...currentGroups, label] : currentGroups
        );
  if (node.kind === 'array' && shape.kind === 'array')
    nodeHints(
      node.items,
      shape.items,
      [...tokens, null],
      output,
      typeof label === 'string' ? [...currentGroups, label] : currentGroups
    );
  if (node.kind === 'conditional') {
    nodeHints(node.thenNode, shape, tokens, output, groups);
    if (node.elseNode) nodeHints(node.elseNode, shape, tokens, output, groups);
  }
  return output;
}
// Only declared shapes can be projected in collection reads.
function hasDeclaredSelection(shape: ReadShape): boolean {
  if (shape.kind === 'json') return false;
  if (shape.kind === 'array') return hasDeclaredSelection(shape.items);
  return shape.kind !== 'object' || Object.values(shape.properties).every(hasDeclaredSelection);
}
function scalarType(shape: ReadShape): CatalogueScalar {
  if (shape.kind === 'array' && ['string', 'number', 'integer', 'boolean'].includes(shape.items.kind))
    return scalarType(shape.items);
  switch (shape.kind) {
    case 'string':
      return 'STRING';
    case 'number':
      return 'NUMBER';
    case 'integer':
      return 'INTEGER';
    case 'boolean':
      return 'BOOLEAN';
    case 'object':
      return 'OBJECT';
    default:
      return 'JSON';
  }
}

function variantOf(contract: RecordContract): CatalogueVariant {
  return { workflowStage: contract.context.workflowStep, form: contract.context.form };
}

export function readPresentationHints(
  name: string,
  contracts: readonly RecordContract[]
): { identity?: boolean; defaultColumn?: number } {
  const nodes = contracts.map(contract => contract.root.properties[name]);
  if (!nodes.length) return {};
  const order = nodes[0]?.annotations?.extensions?.['x-redbox-default-column'];
  return {
    identity: nodes.every(node => node?.annotations?.extensions?.['x-redbox-identity'] === true),
    ...(typeof order === 'number' &&
    nodes.every(node => node?.annotations?.extensions?.['x-redbox-default-column'] === order)
      ? { defaultColumn: order }
      : {}),
  };
}

interface FieldProvenance {
  reasons: Set<ConditionalReason>;
  componentTypes: string[];
  isRelatedDisplayTarget: boolean;
}

/** Read branch and owner information before the read shape flattens conditional nodes. */
function readProvenance(contract: RecordContract): Map<string, FieldProvenance> {
  const result = new Map<string, FieldProvenance>();
  const diagnostics = new Map<string, typeof contract.diagnostics>();
  for (const diagnostic of contract.diagnostics) {
    if (diagnostic.code !== 'record-contract.unrepresentable-condition' || diagnostic.pointer === undefined) continue;
    diagnostics.set(diagnostic.pointer, [...(diagnostics.get(diagnostic.pointer) ?? []), diagnostic]);
  }
  const visit = (
    node: ContractNode,
    tokens: readonly (string | null)[],
    inherited: FieldProvenance,
    questionTreeChildren = false
  ): void => {
    if (node.annotations?.writeOnly) return;
    const storagePointer = tokens.length ? pointer(tokens.filter(token => token !== null)) : '';
    const owner = tokens.at(-1) === null ? undefined : contract.fieldOwners[storagePointer];
    const atPath = tokens.at(-1) === null ? [] : (diagnostics.get(storagePointer) ?? []);
    const id = metadataFieldId(tokens);
    const current = result.get(id) ?? {
      reasons: new Set<ConditionalReason>(),
      componentTypes: [],
      isRelatedDisplayTarget: false,
    };
    inherited.reasons.forEach(reason => current.reasons.add(reason));
    if (node.kind === 'conditional') current.reasons.add('question-tree-rule');
    if (questionTreeChildren && owner?.kind === 'component') {
      current.reasons.add('question-tree-child');
      current.reasons.add('unrepresentable-condition');
    }
    for (const diagnostic of atPath) {
      if (diagnostic.message.startsWith('Question-tree child fields')) continue;
      current.reasons.add('unrepresentable-condition');
      if (diagnostic.message.startsWith('Runtime component expressions')) current.reasons.add('component-expression');
      else if (diagnostic.componentType === 'QuestionTreeComponent') current.reasons.add('question-tree-rule');
    }
    current.componentTypes = [
      ...new Set([
        ...current.componentTypes,
        ...(owner?.kind === 'component' ? [owner.key] : inherited.componentTypes),
      ]),
    ];
    current.isRelatedDisplayTarget ||=
      inherited.isRelatedDisplayTarget || node.annotations?.extensions?.['x-redbox-related-display'] !== undefined;
    result.set(id, current);
    if (node.kind === 'object') {
      const hasTreeChildren = atPath.some(diagnostic => diagnostic.message.startsWith('Question-tree child fields'));
      for (const [name, child] of Object.entries(node.properties))
        visit(child, [...tokens, name], current, hasTreeChildren);
    }
    if (node.kind === 'array') visit(node.items, [...tokens, null], current);
    if (node.kind === 'conditional') {
      visit(node.thenNode, tokens, current);
      if (node.elseNode) visit(node.elseNode, tokens, current);
    }
  };
  visit(contract.root, [], { reasons: new Set(), componentTypes: [], isRelatedDisplayTarget: false });
  return result;
}

interface CatalogueEnvironment {
  recordTypeLabel?: string;
  workflowLabels?: CatalogueChoice[];
  onMetadataField?: (
    contract: RecordContract,
    id: string,
    tokens: readonly (string | null)[],
    shape: ReadShape
  ) => void;
}

export function buildSharedCatalogue(
  contracts: readonly RecordContract[],
  recordType: string,
  stages: readonly string[],
  environment: CatalogueEnvironment = {}
): SharedFieldCatalogue {
  const scoped = contracts.filter(
    contract =>
      contract.context.recordType === recordType && (!stages.length || stages.includes(contract.context.workflowStep))
  );
  const fields = new Map<string, SharedCatalogueField>();
  const configuredChoices = new Map<string, CatalogueChoice[]>();
  const variants = scoped.map(variantOf);
  const variantIdentities = new Map(
    variants.map((variant, index) => [
      variant,
      JSON.stringify([scoped[index].context.brand, scoped[index].context.portal, variant.workflowStage, variant.form]),
    ])
  );
  for (const [name, label, type, storagePath] of recordFields)
    fields.set(`record:${name}`, {
      canonicalId: `record:${name}`,
      tokens: storagePath.split('.'),
      ...(type === 'DATETIME' ? { dateFormat: 'date-time' as const } : {}),
      presentInVariants: variants,
      componentTypes: [],
      conditional: { isConditional: false, reasons: [] },
      isRelatedDisplayTarget: false,
      path: name,
      label,
      labelKey: null,
      displayLabel: label,
      displayLabelKey: null,
      group: 'Record',
      groupKey: '@data-grids-field-group-record',
      groupPath: ['@data-grids-field-group-record'],
      repeatingSubfield: false,
      repeatingGroupId: null,
      scalarType: type,
      selectable: true,
      availableInAllVariants: true,
      nullable: name !== 'oid',
      nested: false,
      repeating: false,
      cardinality: 'SCALAR',
      choices: name === 'workflowStep' ? (environment.workflowLabels ?? []) : [],
      unavailableReason: null,
    });
  for (const [index, contract] of scoped.entries()) {
    const variant = variants[index];
    const provenance = readProvenance(contract);
    const readShape = fromTree(contract.root);
    const hints = nodeHints(contract.root, readShape);
    const visit = (shape: ReadShape, tokens: readonly (string | null)[], repeating: boolean): void => {
      if (shape.kind === 'json' && shape.reason === 'restricted-shape') return;
      repeating ||= shape.kind === 'array';
      if (tokens.length) {
        const id = metadataFieldId(tokens);
        const hint = hints.get(id);
        const rawLabel = hint?.label;
        const label =
          rawLabel && !rawLabel.startsWith('@')
            ? rawLabel
            : String(tokens.at(-1) ?? tokens.at(-2))
                .replace(/[_-]/g, ' ')
                .replace(/([a-z])([A-Z])/g, '$1 $2');
        const fallbackLabel = String(tokens.at(-1) ?? tokens.at(-2))
          .split(':')
          .at(-1)!
          .replace(/^dmpt[-_]/i, '')
          .replace(/[_-]/g, ' ')
          .replace(/([a-z])([A-Z])/g, '$1 $2');
        const property = String(tokens.at(-1) ?? tokens.at(-2));
        const short =
          hint?.shortLabel ??
          (rawLabel?.startsWith('@') ||
          (rawLabel && rawLabel !== property && rawLabel.length <= 80 && !/[?\n<>]/.test(rawLabel))
            ? rawLabel
            : undefined);
        const displayLabel =
          short && !short.startsWith('@')
            ? short
            : fallbackLabel.charAt(0).toUpperCase() + fallbackLabel.slice(1).toLowerCase();
        // A declared homogeneous scalar list outside any repeating ancestor takes
        // its value semantics (date formats, choices) from its item declaration.
        const scalarList = shape.kind === 'array' && scalarShapes.includes(shape.items.kind) && !tokens.includes(null);
        const cardinality: CatalogueCardinality = shape.kind === 'array' ? 'LIST' : 'SCALAR';
        const itemHint = scalarList ? hints.get(metadataFieldId([...tokens, null])) : undefined;
        const typeHint = scalarList ? itemHint : hint;
        const valueShape = shape.kind === 'array' && scalarList ? shape.items : shape;
        const groupPath = hint?.groups?.length ? hint.groups : ['@data-grids-field-group-metadata'];
        const rawGroup = groupPath.at(-1)!;
        const group = rawGroup.startsWith('@')
          ? rawGroup === '@data-grids-field-group-metadata'
            ? 'Metadata'
            : rawGroup.slice(1)
          : rawGroup;
        const type =
          typeHint && (typeHint.scalarTypes.size > 1 || typeHint.scalarTypes.has('MIXED'))
            ? 'MIXED'
            : valueShape.kind === 'string' &&
                (typeHint?.scalarTypes.has('DATE') || typeHint?.scalarTypes.has('DATETIME'))
              ? 'DATETIME'
              : scalarType(shape);
        // Later duplicates win: configured labels on the list override item enum values.
        const choices = [...(itemHint?.choices ?? []), ...(hint?.choices ?? [])];
        configuredChoices.set(id, [
          ...(configuredChoices.get(id) ?? []),
          ...(itemHint?.configuredChoices ?? []),
          ...(hint?.configuredChoices ?? []),
        ]);
        const vocabulary = hint?.vocabulary ?? itemHint?.vocabulary;
        const dateFormat = type === 'DATETIME' ? (typeHint?.scalarTypes.has('DATE') ? 'date' : 'date-time') : undefined;
        const source = provenance.get(id);
        const reasons = [
          ...new Set([
            ...(source?.reasons ?? []),
            ...(itemHint ? (provenance.get(metadataFieldId([...tokens, null]))?.reasons ?? []) : []),
          ]),
        ];
        const componentTypes = source?.componentTypes ?? [];
        const isRelatedDisplayTarget = source?.isRelatedDisplayTarget ?? false;
        environment.onMetadataField?.(contract, id, tokens, shape);
        const controlled = Boolean(choices.length || vocabulary);
        const existing = fields.get(id);
        if (existing) {
          if (existing.repeating !== repeating || existing.cardinality !== cardinality) existing.scalarType = 'MIXED';
          if (cardinality === 'LIST') existing.cardinality = 'LIST';
          existing.repeating ||= repeating;
          existing.selectable &&=
            !tokens.includes(null) &&
            (shape.kind === 'array' || shape.kind === 'object'
              ? hasDeclaredSelection(shape)
              : !['OBJECT', 'JSON'].includes(type));
          if (existing.scalarType !== type) existing.scalarType = 'MIXED';
          // Calendar dates and instants use the same query input, but distinct
          // persisted meanings must not silently replace one another across forms.
          if (type === 'DATETIME' && existing.dateFormat !== dateFormat) existing.scalarType = 'MIXED';
          if (existing.scalarType === 'MIXED') delete existing.dateFormat;
          existing.presentInVariants = [...existing.presentInVariants, variant];
          existing.componentTypes = [...new Set([...existing.componentTypes, ...componentTypes])];
          const mergedReasons = [...new Set([...existing.conditional.reasons, ...reasons])];
          existing.conditional = { isConditional: mergedReasons.length > 0, reasons: mergedReasons };
          existing.isRelatedDisplayTarget ||= isRelatedDisplayTarget;
          existing.choices.push(...choices);
          existing.controlledInAllVariants &&= controlled;
          if (vocabulary) existing.vocabulary ??= vocabulary;
        } else {
          fields.set(id, {
            canonicalId: id,
            tokens: ['metadata', ...tokens.filter((token): token is string => token !== null)],
            ...(dateFormat ? { dateFormat } : {}),
            presentInVariants: [variant],
            componentTypes,
            conditional: { isConditional: reasons.length > 0, reasons },
            isRelatedDisplayTarget,
            path: pointer(tokens),
            label,
            displayLabel,
            displayLabelKey: short?.startsWith('@') ? short : null,
            group,
            groupKey: rawGroup.startsWith('@') ? rawGroup : null,
            groupPath,
            repeatingSubfield: tokens.includes(null),
            repeatingGroupId: tokens.includes(null) ? metadataFieldId(tokens.slice(0, tokens.indexOf(null))) : null,
            labelKey: rawLabel?.startsWith('@') ? rawLabel : null,
            scalarType: type,
            availableInAllVariants: false,
            selectable:
              !tokens.includes(null) &&
              (shape.kind === 'array' || shape.kind === 'object'
                ? hasDeclaredSelection(shape)
                : !['OBJECT', 'JSON'].includes(type)),
            nullable: true,
            nested: tokens.length > 1,
            repeating,
            cardinality,
            choices,
            controlledInAllVariants: controlled,
            ...(vocabulary ? { vocabulary } : {}),
            unavailableReason: null,
          });
        }
        if (fields.size > READ_CATALOGUE_FIELD_LIMIT)
          throw new ReadCatalogueLimitError('Field catalogue exceeds its bound; narrow the workflow scope.');
      }
      if (shape.kind === 'object')
        for (const [key, child] of Object.entries(shape.properties)) visit(child, [...tokens, key], repeating);
      if (shape.kind === 'array') visit(shape.items, [...tokens, null], true);
    };
    visit(readShape, [], false);
  }
  for (const field of fields.values()) {
    field.availableInAllVariants =
      field.canonicalId.startsWith('record:') ||
      new Set(field.presentInVariants.map(variant => variantIdentities.get(variant))).size === scoped.length;
    field.choices = [
      ...new Map(
        [...field.choices, ...(configuredChoices.get(field.canonicalId) ?? [])].map(choice => [
          JSON.stringify(choice.value),
          choice,
        ])
      ).values(),
    ];
    if (field.scalarType === 'MIXED') field.selectable = false;
    // Only declared scalar lists that are not themselves inside a list support
    // element predicates; object lists and their children remain unavailable.
    const scalarList =
      field.cardinality === 'LIST' && !field.repeatingSubfield && queryScalars.includes(field.scalarType);
    if (!field.selectable || (field.repeating && !scalarList) || !queryScalars.includes(field.scalarType)) {
      field.unavailableReason = field.repeating && !scalarList ? 'REPEATING_FIELD' : 'NON_SCALAR_FIELD';
      continue;
    }
    if (!field.availableInAllVariants) {
      field.unavailableReason = 'VARIANT_SCOPE_REQUIRED';
      continue;
    }
  }
  const ordered = [...fields.values()].sort((a, b) => a.canonicalId.localeCompare(b.canonicalId));
  for (const field of ordered) {
    if (
      !field.selectable ||
      !field.availableInAllVariants ||
      !field.canonicalId.startsWith('metadata:') ||
      field.nested
    )
      continue;
    Object.assign(field, readPresentationHints(field.tokens[1], scoped));
  }
  const catalogue = {
    recordType,
    recordTypeLabel: environment.recordTypeLabel?.startsWith('@')
      ? recordType
      : environment.recordTypeLabel || recordType,
    recordTypeLabelKey: environment.recordTypeLabel?.startsWith('@') ? environment.recordTypeLabel : null,
    variants,
    fields: ordered,
  };
  const revision = formatRecordGridFingerprint([{ ...catalogue, fields: undefined }, ...ordered, ...scoped]);
  if (!revision) throw new ReadCatalogueLimitError('Field catalogue fingerprint exceeds its bound.');
  return { ...catalogue, revision, contracts: scoped };
}
