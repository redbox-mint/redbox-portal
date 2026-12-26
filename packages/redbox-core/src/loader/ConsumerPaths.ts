import type { Document } from 'mongodb';
import type { ConsumerPatch } from './ReviewedUpgrade';

type Move = Pick<ConsumerPatch, 'source' | 'target'>;

export function moveSort(value: unknown, moves: Move | Move[]) {
  const targets = new Map((Array.isArray(moves) ? moves : [moves]).map(({ source, target }) => [source, target]));
  const sort = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(sort)) throw Error('CONSUMER_REVIEW');
  const seen = new Set<string>();
  const moved = sort.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('CONSUMER_REVIEW');
    return Object.fromEntries(
      Object.entries(entry).map(([path, direction]) => {
        const parts = path.split('.');
        const target = targets.get(parts[1]);
        if (parts[0] === 'metadata' && target !== undefined) parts[1] = target;
        const key = parts.join('.');
        if (seen.has(key) || (direction !== 'ASC' && direction !== 'DESC')) throw Error('CONSUMER_REVIEW');
        seen.add(key);
        return [key, direction];
      })
    );
  });
  return typeof value === 'string' ? JSON.stringify(moved) : moved;
}

// Audit all fields, including unknown extension settings and JSON stored as text.
// Only report output paths may refer to an unchanged result alias.
export function auditPaths(definition: Document, source: string, alias = false) {
  const name = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const path = new RegExp('(?:^|[^\\w-])metadata(?:\\.|\\[\\s*["\\x27]?)' + name + '(?![\\w-])');
  function visit(value: unknown, metadata = false, column = false) {
    if (typeof value === 'string') {
      if (path.test(value)) throw Error('CONSUMER_REVIEW');
      if (/^\s*[\[{]/.test(value)) {
        let decoded;
        try {
          decoded = JSON.parse(value);
        } catch {
          return;
        }
        visit(decoded, metadata);
      }
    } else if (Array.isArray(value)) {
      for (const child of value) visit(child, metadata, column);
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (metadata && key === source) throw Error('CONSUMER_REVIEW');
        visit(key);
        if (alias && column && ['property', 'template', 'exportTemplate'].includes(key)) continue;
        visit(child, key === 'metadata', value === definition && key === 'columns');
      }
    }
  }
  visit(definition);
}
