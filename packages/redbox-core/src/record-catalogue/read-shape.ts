import type { ContractNode } from '../record-contract/types';
import { mergeReadNodes } from '../record-contract/read-visibility';

export type ReadShape =
  | { readonly kind: 'string' | 'number' | 'integer' | 'boolean' }
  | { readonly kind: 'object'; readonly properties: Readonly<Record<string, ReadShape>> }
  | { readonly kind: 'array'; readonly items: ReadShape }
  | { readonly kind: 'json'; readonly reason: string };

export function fromTree(node: ContractNode): ReadShape {
  if (node.annotations?.writeOnly) return { kind: 'json', reason: 'restricted-shape' };
  switch (node.kind) {
    case 'scalar':
      return { kind: node.scalarType };
    case 'object': {
      const properties = Object.fromEntries(
        Object.entries(node.properties)
          .map(([key, child]): [string, ReadShape] => [key, fromTree(child)])
          .filter(([, shape]) => shape.kind !== 'json' || shape.reason !== 'restricted-shape')
      );
      return Object.keys(properties).length
        ? { kind: 'object', properties }
        : { kind: 'json', reason: Object.keys(node.properties).length ? 'restricted-shape' : 'empty-object' };
    }
    case 'array':
      return { kind: 'array', items: fromTree(node.items) };
    case 'conditional':
      // Merge contract declarations before removing private fields, so a public
      // branch cannot reintroduce a path excluded by another branch.
      return fromTree(node.elseNode ? mergeReadNodes(node.thenNode, node.elseNode) : node.thenNode);
    case 'any':
      return { kind: 'json', reason: node.reason ?? 'unconstrained' };
  }
}
