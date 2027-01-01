import { z } from 'zod';
import type { CatalogueVariant } from '../record-catalogue/types.js';
import type { ReportingFieldDefinition } from './types.js';

const blockedKeys = new Set(['__proto__', 'prototype', 'constructor']);
const envelopePaths = new Set(['metaMetadata.createdOn', 'metaMetadata.form', 'lastSaveDate', 'workflow.stage']);
export const reportingTokensSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(1024)
      .refine(token => !blockedKeys.has(token) && !token.includes('\0'))
  )
  .min(1)
  .max(64);

export function fieldTokens(field: Pick<ReportingFieldDefinition, 'path' | 'tokens'>): readonly string[] {
  return field.tokens ?? field.path.split('.');
}

export function isMetadataField(field: Pick<ReportingFieldDefinition, 'path' | 'tokens'>): boolean {
  return fieldTokens(field)[0] === 'metadata';
}

export function isReportingFieldPath(field: Pick<ReportingFieldDefinition, 'path' | 'tokens'>): boolean {
  const tokens = fieldTokens(field);
  if (!reportingTokensSchema.safeParse(tokens).success || tokens.join('.') !== field.path) return false;
  if (tokens[0] === 'metadata')
    return tokens.length > 1 && (!!field.tokens || tokens.slice(1).every(token => /^[A-Za-z0-9_:-]+$/.test(token)));
  return envelopePaths.has(field.path) && tokens.length === field.path.split('.').length;
}

export function readByTokens(value: unknown, tokens: readonly string[]): unknown {
  for (const token of tokens) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, token))
      return undefined;
    value = Reflect.get(value, token);
  }
  return value;
}

export const viewPath = (tokens: readonly string[]): string => JSON.stringify(tokens);
export const variantKey = (variant: CatalogueVariant): string => JSON.stringify([variant.workflowStage, variant.form]);
