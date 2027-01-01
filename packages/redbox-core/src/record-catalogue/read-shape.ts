import type { ContractNode, ContractScalarType } from '../record-contract/types.js';
import { hasWriteOnlyFields, mergeReadNodes } from '../record-contract/read-visibility.js';

export type ReadShape = { readonly nullable?: true } & (
  | { readonly kind: ContractScalarType }
  | { readonly kind: 'object'; readonly properties: Readonly<Record<string, ReadShape>> }
  | { readonly kind: 'array'; readonly items: ReadShape; readonly nullableItems?: true }
  | { readonly kind: 'json'; readonly reason: string; readonly alternatives?: readonly ReadShape[] }
);

export function fromTree(node: ContractNode): ReadShape {
  return toReadShape(node);
}

function toReadShape(node: ContractNode, projectJson = false): ReadShape {
  if (node.annotations?.writeOnly) return { kind: 'json', reason: 'restricted-shape' };
  switch (node.kind) {
    case 'scalar':
      return { kind: node.scalarType };
    case 'object': {
      const properties = Object.fromEntries(
        Object.entries(node.properties)
          .map(([key, child]): [string, ReadShape] => {
            const shape = toReadShape(child, projectJson);
            return [key, projectJson && child.nullable ? { ...shape, nullable: true } : shape];
          })
          .filter(([, shape]) => shape.kind !== 'json' || shape.reason !== 'restricted-shape')
      );
      return Object.keys(properties).length || (projectJson && node.unknownProperties === 'declared')
        ? { kind: 'object', properties }
        : { kind: 'json', reason: Object.keys(node.properties).length ? 'restricted-shape' : 'empty-object' };
    }
    case 'array':
      return {
        kind: 'array',
        items: toReadShape(node.items, projectJson),
        ...(projectJson && node.items.nullable ? { nullableItems: true } : {}),
      };
    case 'conditional':
      // Merge contract declarations before removing private fields, so a public
      // branch cannot reintroduce a path excluded by another branch.
      return toReadShape(node.elseNode ? mergeReadNodes(node.thenNode, node.elseNode) : node.thenNode, projectJson);
    case 'union':
      if (hasWriteOnlyFields(node)) return { kind: 'json', reason: 'restricted-shape' };
      // GraphQL unions cannot contain scalars or lists, so project the
      // applicable alternatives before serializing the MetadataJSON scalar.
      return {
        kind: 'json',
        reason: 'mixed-value-types',
        alternatives: node.alternatives.map(alternative => toReadShape(alternative, true)),
      };
    case 'any':
      return { kind: 'json', reason: node.reason ?? 'unconstrained' };
  }
}
