import type {
  RecordValidationDiagnostic,
  RelatedMetadataRequest,
  ValidationOperationDefinition,
  ValidationOperationOverride,
  ValidationOperationPolicyOverride,
} from '@researchdatabox/sails-ng-common';

export const RECORD_VALIDATION_DIAGNOSTIC_CODES = {
  formReferenceMissing: 'record-validation-form-reference-missing',
  formReferenceMalformed: 'record-validation-form-reference-malformed',
  formNotFound: 'record-validation-form-not-found',
  formConfigurationMissing: 'record-validation-form-configuration-missing',
  formConfigurationMalformed: 'record-validation-form-configuration-malformed',
  formReferenceDivergence: 'record-validation-form-reference-divergence',
  recordTypeReferenceMissing: 'record-validation-record-type-reference-missing',
  recordTypeReferenceMalformed: 'record-validation-record-type-reference-malformed',
  recordTypeNotFound: 'record-validation-record-type-not-found',
  brandReferenceMissing: 'record-validation-brand-reference-missing',
  brandReferenceMalformed: 'record-validation-brand-reference-malformed',
  workflowStepReferenceMissing: 'record-validation-workflow-step-reference-missing',
  workflowStepReferenceMalformed: 'record-validation-workflow-step-reference-malformed',
  workflowStepNotFound: 'record-validation-workflow-step-not-found',
  workflowStepFormMissing: 'record-validation-workflow-step-form-missing',
  operationMalformed: 'record-validation-operation-malformed',
  operationUnknown: 'record-validation-operation-unknown',
  operationRoleUnauthorized: 'record-validation-operation-role-unauthorized',
  operationTargetUnauthorized: 'record-validation-operation-target-unauthorized',
  operationPolicyMalformed: 'record-validation-operation-policy-malformed',
  rolloutModeMalformed: 'record-validation-rollout-mode-malformed',
  expressionUnsupported: 'record-validation-expression-unsupported',
  expressionEvaluationFailed: 'record-validation-expression-evaluation-failed',
  expressionResultMalformed: 'record-validation-expression-result-malformed',
  expressionContextUnsupported: 'record-validation-expression-context-unsupported',
  transformationInapplicable: 'record-validation-transformation-inapplicable',
  validationGroupUnknown: 'record-validation-group-unknown',
  checkboxVocabularyMissing: 'record-validation-checkbox-vocabulary-missing',
  checkboxVocabularyUnavailable: 'record-validation-checkbox-vocabulary-unavailable',
  requestParameterDropped: 'record-validation-request-parameter-dropped',
  resolutionFailed: 'record-validation-resolution-failed',
  advisoryConfigurationMalformed: 'record-validation-advisory-configuration-malformed',
  advisoryGroupUnknown: 'record-validation-advisory-group-unknown',
  validationGroupOverlap: 'record-validation-group-overlap',
  blockingExecutionFailed: 'record-validation-execution-failed',
  advisoryExecutionFailed: 'record-validation-advisory-execution-failed',
  blockingTimeout: 'record-validation-timeout',
  advisoryTimeout: 'record-validation-advisory-timeout',
} as const;

export type RecordValidationDiagnosticCode =
  (typeof RECORD_VALIDATION_DIAGNOSTIC_CODES)[keyof typeof RECORD_VALIDATION_DIAGNOSTIC_CODES];

export interface EffectiveValidationOperationPolicy {
  readonly relatedMetadata?: RelatedMetadataRequest;
  readonly name: string;
  readonly enabledValidationGroups: readonly string[];
  readonly label?: string;
  readonly description?: string;
  readonly roles?: readonly string[];
  readonly allowedTargetSteps?: readonly string[];
}

export function normalizeUniqueStrings(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return undefined;
  return [...new Set(value.map(item => item.trim()).filter(Boolean))];
}

function intersectRestrictions(
  existing: readonly string[] | undefined,
  next: readonly string[] | undefined
): string[] | undefined {
  if (next === undefined) return existing === undefined ? undefined : [...existing];
  if (existing === undefined) return [...next];
  const allowed = new Set(next);
  return existing.filter(item => allowed.has(item));
}

export function createDiagnostic(
  code: RecordValidationDiagnosticCode,
  message: string,
  extras: Partial<RecordValidationDiagnostic> = {}
): RecordValidationDiagnostic {
  return { code, severity: 'error', message, ...extras };
}

function applyPolicyLayer(
  policy: EffectiveValidationOperationPolicy,
  layer: ValidationOperationOverride | undefined,
  diagnostics: RecordValidationDiagnostic[]
): EffectiveValidationOperationPolicy {
  if (!layer) return policy;
  const groups =
    layer.enabledValidationGroups === undefined
      ? [...policy.enabledValidationGroups]
      : normalizeUniqueStrings(layer.enabledValidationGroups);
  const roles = normalizeUniqueStrings(layer.roles);
  const targetSteps = normalizeUniqueStrings(layer.allowedTargetSteps);
  if (
    groups === undefined ||
    (layer.roles !== undefined && roles === undefined) ||
    (layer.allowedTargetSteps !== undefined && targetSteps === undefined)
  ) {
    diagnostics.push(
      createDiagnostic(
        RECORD_VALIDATION_DIAGNOSTIC_CODES.operationPolicyMalformed,
        'A validation operation policy layer is malformed.',
        { operation: policy.name }
      )
    );
    return policy;
  }
  return {
    name: policy.name,
    relatedMetadata: layer.relatedMetadata ?? policy.relatedMetadata,
    enabledValidationGroups: groups,
    label: layer.label ?? policy.label,
    description: layer.description ?? policy.description,
    roles: intersectRestrictions(policy.roles, roles),
    allowedTargetSteps: intersectRestrictions(policy.allowedTargetSteps, targetSteps),
  };
}

export function resolveOperationPolicy(
  operation: string | undefined,
  formOperations: Readonly<Record<string, ValidationOperationDefinition>> | undefined,
  recordTypeOperations: Readonly<Record<string, ValidationOperationOverride>> | undefined,
  workflowOperations: Readonly<Record<string, ValidationOperationPolicyOverride>> | undefined
): { policy?: EffectiveValidationOperationPolicy; diagnostics: RecordValidationDiagnostic[] } {
  const diagnostics: RecordValidationDiagnostic[] = [];
  if (!operation) return { diagnostics };
  const formPolicy = formOperations && Object.hasOwn(formOperations, operation) ? formOperations[operation] : undefined;
  if (!formPolicy) {
    diagnostics.push(
      createDiagnostic(
        RECORD_VALIDATION_DIAGNOSTIC_CODES.operationUnknown,
        'The validation operation is not defined by the exact resolved form.',
        { operation }
      )
    );
    return { diagnostics };
  }
  const groups = normalizeUniqueStrings(formPolicy.enabledValidationGroups);
  const roles = normalizeUniqueStrings(formPolicy.roles);
  const targetSteps = normalizeUniqueStrings(formPolicy.allowedTargetSteps);
  if (
    groups === undefined ||
    (formPolicy.roles !== undefined && roles === undefined) ||
    (formPolicy.allowedTargetSteps !== undefined && targetSteps === undefined)
  ) {
    diagnostics.push(
      createDiagnostic(
        RECORD_VALIDATION_DIAGNOSTIC_CODES.operationPolicyMalformed,
        'The form validation operation policy is malformed.',
        { operation }
      )
    );
    return { diagnostics };
  }
  let policy: EffectiveValidationOperationPolicy = {
    name: operation,
    relatedMetadata: formPolicy.relatedMetadata,
    enabledValidationGroups: groups,
    label: formPolicy.label,
    description: formPolicy.description,
    roles,
    allowedTargetSteps: targetSteps,
  };
  policy = applyPolicyLayer(
    policy,
    recordTypeOperations && Object.hasOwn(recordTypeOperations, operation)
      ? recordTypeOperations[operation]
      : undefined,
    diagnostics
  );
  policy = applyPolicyLayer(
    policy,
    workflowOperations && Object.hasOwn(workflowOperations, operation) ? workflowOperations[operation] : undefined,
    diagnostics
  );
  return { policy, diagnostics };
}
