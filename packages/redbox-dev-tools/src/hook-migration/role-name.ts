import { z } from 'zod';
import { sensitive, unsafe } from './static-config';

// Also embedded in the standalone mongosh inventory. Preserve internal spaces
// and punctuation because portal role lookups compare the exact name.
export function validRoleName(value: unknown, unsafe: ReadonlySet<string>, credentials?: RegExp): value is string {
  return (
    typeof value === 'string' &&
    !!value &&
    value === value.trim() &&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(value) &&
    !value.split('.').some(part => unsafe.has(part)) &&
    (!credentials || (
      !value.split(/[\\/]/).some(part => part === '.' || part === '..') &&
      !credentials.test(value)
    ))
  );
}

export const isRoleName = (value: unknown) => validRoleName(value, unsafe, sensitive);
export const roleName = z.string().refine(isRoleName);
