import { Value, object } from './static-config';

export const fieldFlags = [
  'indexed', 'stored', 'multiValued', 'required', 'docValues', 'uninvertible', 'omitNorms',
  'omitTermFreqAndPositions', 'omitPositions', 'termVectors', 'termPositions', 'termOffsets',
  'termPayloads', 'storeOffsetsWithPositions', 'useDocValuesAsStored', 'large', 'sortMissingFirst',
  'sortMissingLast',
];

// Normalize only field options. A default value of "false" can be literal text.
export function normalizeField(entry: Value): Value {
  if (!object(entry)) return entry;
  const field = { ...entry };
  for (const flag of fieldFlags) {
    if (field[flag] === 'true' || field[flag] === 'false') field[flag] = field[flag] === 'true';
  }
  return field;
}
