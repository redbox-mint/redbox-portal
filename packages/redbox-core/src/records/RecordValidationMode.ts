import type { ValidationMode } from '@researchdatabox/sails-ng-common';
import type { RecordValidationConfig } from '../config/recordValidation.config';
import type { RecordTypeValidationConfig } from '../config/recordtype.config';

export interface RecordValidationModeResolution {
  readonly mode: ValidationMode;
  /** Number only: malformed configuration values must not enter diagnostics. */
  readonly malformedModeCount: number;
}

type ValidationModeConfigLike = {
  readonly mode?: unknown;
  readonly operations?: unknown;
};

function operationMode(config: ValidationModeConfigLike | null | undefined, operation: string | undefined): unknown {
  if (!operation) return undefined;
  const operations = config?.operations;
  if (!operations || typeof operations !== 'object' || Array.isArray(operations)) return undefined;
  if (!Object.hasOwn(operations, operation)) return undefined;
  const override = (operations as Record<string, unknown>)[operation];
  return override && typeof override === 'object' && !Array.isArray(override)
    ? (override as Record<string, unknown>).mode
    : undefined;
}

/**
 * Resolve rollout mode with one shared precedence rule:
 * global -> global operation -> record type -> record-type operation.
 */
export function resolveValidationMode(
  globalConfig: Pick<RecordValidationConfig, 'mode' | 'operations'> | ValidationModeConfigLike | null | undefined,
  recordTypeConfig: RecordTypeValidationConfig | ValidationModeConfigLike | null | undefined,
  operation?: string
): RecordValidationModeResolution {
  const configuredValues = [
    globalConfig?.mode,
    operationMode(globalConfig, operation),
    recordTypeConfig?.mode,
    operationMode(recordTypeConfig, operation),
  ];
  let mode: ValidationMode = 'shadow';
  let malformedModeCount = 0;
  for (const configured of configuredValues) {
    if (configured === undefined) continue;
    if (configured === 'shadow' || configured === 'enforce') {
      mode = configured;
    } else {
      malformedModeCount += 1;
    }
  }
  return { mode, malformedModeCount };
}
