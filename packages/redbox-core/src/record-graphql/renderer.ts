import { createHash } from 'node:crypto';
import {
  GraphQLError,
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLList,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLString,
  type GraphQLOutputType,
} from 'graphql';
import type { ContractScalarType, RecordContract } from '../record-contract/types.js';
import type { ReadShape } from '../record-catalogue/read-shape.js';
export { fromTree, type ReadShape } from '../record-catalogue/read-shape.js';

export function hash(value: string): string {
  return createHash('sha256').update(value, 'utf16le').digest('hex');
}

/** Reserve rb_ so encoded names cannot collide with unchanged names. */
export function fieldName(name: string): string {
  return /^[_A-Za-z][_0-9A-Za-z]*$/.test(name) && !name.startsWith('__') && !name.startsWith('rb_')
    ? name
    : `rb_${Buffer.from(name, 'utf16le').toString('hex')}`;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export interface CoverageEntry {
  readonly pointer: string;
  readonly kind: ReadShape['kind'];
  readonly reason?: string;
}

function pointerChild(pointer: string, key: string): string {
  return `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

export function coverage(shape: ReadShape, pointer = ''): CoverageEntry[] {
  const entries: CoverageEntry[] = [
    { pointer, kind: shape.kind, ...(shape.kind === 'json' ? { reason: shape.reason } : {}) },
  ];
  if (shape.kind === 'object') {
    for (const key of Object.keys(shape.properties).sort())
      entries.push(...coverage(shape.properties[key], pointerChild(pointer, key)));
  } else if (shape.kind === 'array') {
    entries.push(...coverage(shape.items, `${pointer}/*`));
  }
  return entries;
}

function historicalValueError(): never {
  throw new GraphQLError('Stored value does not match the current field type.', {
    extensions: { code: 'HISTORICAL_VALUE_TYPE' },
  });
}

export const JsonScalar = new GraphQLScalarType({
  name: 'MetadataJSON',
  description: 'An opaque stored JSON region. Its children cannot be selected as typed fields.',
  serialize: value => value,
});

const IntegerScalar = new GraphQLScalarType({
  name: 'MetadataInteger',
  description: 'A JSON safe integer, including values outside GraphQL Int’s signed 32-bit range.',
  serialize: value => (typeof value === 'number' && Number.isSafeInteger(value) ? value : historicalValueError()),
});

export interface WorkBudget {
  readonly consumeUnits: (count: number) => void;
  readonly consumeBytes: (count: number) => void;
  /** Request-local sources whose opaque regions must not expose undeclared children. */
  readonly declaredOnlySources?: WeakSet<object>;
}

function matchesScalar(kind: ContractScalarType, value: unknown): boolean {
  if (kind === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (kind === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === kind;
}

function assertJsonDepth(depth: number): void {
  if (depth > 64)
    throw new GraphQLError('Stored JSON exceeds the depth bound.', { extensions: { code: 'QUERY_LIMIT' } });
}

function assertListBound(value: readonly unknown[]): void {
  if (value.length > 1_000)
    throw new GraphQLError('Stored list exceeds the item bound.', { extensions: { code: 'QUERY_LIMIT' } });
}

function matchingShapes(shapes: readonly ReadShape[], value: unknown, budget: WorkBudget, depth: number): ReadShape[] {
  assertJsonDepth(depth);
  return shapes.flatMap(shape => {
    budget.consumeUnits(1);
    switch (shape.kind) {
      case 'json':
        if (shape.alternatives) return matchingShapes(shape.alternatives, value, budget, depth);
        // Empty open objects use JSON for their properties but still require an object.
        return shape.reason !== 'empty-object' || isPlainObject(value) ? [shape] : [];
      case 'object':
        if (!isPlainObject(value)) return [];
        // Match all present declared properties before combining projections.
        for (const [key, child] of Object.entries(shape.properties)) {
          budget.consumeUnits(1);
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (!descriptor?.enumerable) continue;
          if (!('value' in descriptor)) return [];
          const matches =
            descriptor.value === null
              ? child.nullable
              : matchingShapes([child], descriptor.value, budget, depth + 1).length > 0;
          if (!matches) return [];
        }
        return [shape];
      case 'array':
        if (!Array.isArray(value)) return [];
        assertListBound(value);
        // Keep the same alternative for all items in this array.
        return value.every(
          item =>
            (item === null && shape.nullableItems) || matchingShapes([shape.items], item, budget, depth + 1).length > 0
        )
          ? [shape]
          : [];
      default:
        return matchesScalar(shape.kind, value) ? [shape] : [];
    }
  });
}

/** Validate and project JSON scalar values with the same request budget. */
function boundedJson(
  value: unknown,
  budget: WorkBudget,
  shapes?: readonly ReadShape[],
  ancestors = new Set<object>()
): unknown {
  budget.consumeUnits(1);
  assertJsonDepth(ancestors.size);
  if (value === null) return value;
  const matches = shapes && matchingShapes(shapes, value, budget, ancestors.size);
  if (matches?.length === 0) return historicalValueError();
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    budget.consumeBytes(Buffer.byteLength(value));
    return value;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : historicalValueError();
  if (!Array.isArray(value) && !isPlainObject(value)) return historicalValueError();
  if (ancestors.has(value)) return historicalValueError();
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      assertListBound(value);
      const items = matches?.flatMap(shape => (shape.kind === 'array' ? [shape.items] : []));
      return value.map(item => boundedJson(item, budget, items?.length ? items : undefined, ancestors));
    }
    // Read variants can declare different properties of the same stored object.
    // Prefer their combined declarations over an opaque fallback.
    let properties: Map<string, ReadShape[]> | undefined;
    for (const shape of matches ?? []) {
      if (shape.kind !== 'object') continue;
      properties ??= new Map();
      for (const [key, child] of Object.entries(shape.properties)) {
        budget.consumeUnits(1);
        const declarations = properties.get(key);
        if (declarations) declarations.push(child);
        else properties.set(key, [child]);
      }
    }
    const result: Record<string, unknown> = Object.create(null);
    for (const key of properties?.keys() ?? Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable) continue;
      budget.consumeBytes(Buffer.byteLength(key));
      if (!('value' in descriptor)) return historicalValueError();
      result[key] = boundedJson(descriptor.value, budget, properties?.get(key), ancestors);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function checkValue(shape: ReadShape, value: unknown, budget: WorkBudget, declaredOnly = false): unknown {
  budget.consumeUnits(1);
  if (value === undefined || value === null) return null;
  if (shape.kind === 'json') {
    if (shape.reason === 'restricted-shape') return null;
    if (declaredOnly)
      throw new GraphQLError('Collection columns require declared metadata fields.', {
        extensions: { code: 'UNDECLARED_METADATA' },
      });
    return boundedJson(value, budget, shape.reason === 'empty-object' ? [shape] : shape.alternatives);
  }
  if (shape.kind === 'object') {
    if (!isObject(value)) return historicalValueError();
    if (!declaredOnly) return value;
    const source = { ...value };
    budget.declaredOnlySources?.add(source);
    return source;
  }
  if (shape.kind === 'array') {
    if (!Array.isArray(value)) return historicalValueError();
    assertListBound(value);
    // GraphQL completes each promise at its list index, preserving nullable
    // siblings and reporting historical errors at the item rather than the field.
    return value.map(async item => checkValue(shape.items, item, budget, declaredOnly));
  }
  if (!matchesScalar(shape.kind, value)) return historicalValueError();
  if (typeof value === 'string') budget.consumeBytes(Buffer.byteLength(value));
  return value;
}

export function metadataTypeName(contract: RecordContract): string {
  const context = contract.context;
  return `M_${fieldName(context.recordType).slice(0, 40)}_${fieldName(context.workflowStep).slice(0, 40)}_${hash(
    JSON.stringify([context.brand, context.portal, context.recordType, context.workflowStep, context.form])
  )}`;
}

export interface RenderedMetadata {
  readonly type: GraphQLObjectType;
  readonly coverage: readonly CoverageEntry[];
  readonly mappings: readonly { pointer: string; name: string }[];
}

export function renderMetadata(shape: ReadShape, name: string): RenderedMetadata {
  const mappings: { pointer: string; name: string }[] = [];
  const render = (node: ReadShape, pointer: string): GraphQLOutputType => {
    switch (node.kind) {
      case 'string':
        return GraphQLString;
      case 'number':
        return GraphQLFloat;
      case 'integer':
        return IntegerScalar;
      case 'boolean':
        return GraphQLBoolean;
      case 'json':
        return JsonScalar;
      case 'array':
        return new GraphQLList(render(node.items, `${pointer}/*`));
      case 'object': {
        if (Object.keys(node.properties).length === 0) return JsonScalar;
        return new GraphQLObjectType({
          name: pointer ? `${name}_O_${hash(pointer)}` : name,
          fields: Object.fromEntries(
            Object.keys(node.properties)
              .sort()
              .map(key => {
                const child = node.properties[key];
                const childPointer = pointerChild(pointer, key);
                const mapped = fieldName(key);
                mappings.push({ pointer: childPointer, name: mapped });
                return [
                  mapped,
                  {
                    type: render(child, childPointer),
                    // JSON quoting keeps descriptions valid SDL even for stored
                    // keys containing control characters or lone surrogates.
                    description: `Stored metadata pointer (JSON string): ${JSON.stringify(childPointer)}`,
                    resolve: (source: unknown, _args, context: WorkBudget) =>
                      checkValue(
                        child,
                        isObject(source) && Object.hasOwn(source, key) ? source[key] : null,
                        context,
                        isObject(source) && context.declaredOnlySources?.has(source)
                      ),
                  },
                ];
              })
          ),
        });
      }
    }
  };
  const type = render(shape, '');
  if (!(type instanceof GraphQLObjectType)) {
    return {
      type: new GraphQLObjectType({
        name,
        fields: {
          value: {
            type: JsonScalar,
            description: 'Opaque metadata for a form with no declared fields.',
            resolve: (source: unknown, _args, context: WorkBudget) =>
              shape.kind === 'json' ? checkValue(shape, source, context) : boundedJson(source, context),
          },
        },
      }),
      coverage: coverage(shape),
      mappings,
    };
  }
  return { type, coverage: coverage(shape), mappings };
}
