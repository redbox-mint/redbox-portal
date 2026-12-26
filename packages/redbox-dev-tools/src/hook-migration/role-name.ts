import { z } from 'zod';
import { sensitive } from './static-config';

// Also embedded in the standalone mongosh inventory. Preserve internal spaces
// and punctuation because portal role lookups compare the exact name.
export function validRoleName(value: unknown, credentials: RegExp): value is string {
  return (
    typeof value === 'string' &&
    !!value &&
    value === value.trim() &&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(value) &&
    !value.split('.').some(part => ['__proto__', 'prototype', 'constructor'].includes(part)) &&
    !value.split(/[\\/]/).some(part => part === '.' || part === '..') &&
    !credentials.test(value)
  );
}

export const isRoleName = (value: unknown) => validRoleName(value, sensitive);
export const roleName = z.string().refine(isRoleName);
