import { GENERATION_RUN_PHASES } from '@researchdatabox/sails-ng-common';
import { GenerationError } from '../../model/generation';
import type { Draft, RunChanges, Envelope } from './GenerationRunRepository';

export function invalid(): never {
  throw new GenerationError('GENERATION_INVALID_STATE', 'Invalid generation persistence input');
}
export function required(...values: unknown[]) {
  if (values.some(v => typeof v !== 'string' || !v.trim())) invalid();
}
export function strings(values: string[]) {
  if (!Array.isArray(values)) invalid();
  required(...values);
}
export function deadline(value: string) {
  required(value);
  const date = new Date(value);
  if (!(date.getTime() > Date.now()) || date.toISOString() !== value) invalid();
  return date;
}
function only(row: object, keys: string) {
  if (
    !row ||
    Object.getPrototypeOf(row) !== Object.prototype ||
    Object.keys(row).some(key => !keys.split(' ').includes(key))
  )
    invalid();
}
function references(input: RunChanges) {
  if (input.sourceRefs !== undefined) {
    if (!Array.isArray(input.sourceRefs)) invalid();
    for (const source of input.sourceRefs) {
      only(source, 'slotId recordType oid revision payloadHash');
      required(source.slotId, source.recordType, source.oid);
      if (Object.values(source).some(v => typeof v !== 'string')) invalid();
    }
  }
  const target = input.targetDescriptor;
  if (target !== undefined) {
    only(target, 'recordType formName mode initialTargetHash targetOid');
    required(target.recordType);
    if (target.mode !== 'create' || Object.values(target).some(v => typeof v !== 'string')) invalid();
  }
}
export function validateDraft(input: Draft) {
  only(
    input,
    'brandId bindingId profileVersionId modelDeploymentId initiatedByUserId initiatedByUsername knowledgeCollectionVersionIds sourceRefs targetDescriptor artifactExpiresAt diagnosticRetentionDays'
  );
  required(
    input.brandId,
    input.bindingId,
    input.profileVersionId,
    input.modelDeploymentId,
    input.initiatedByUserId,
    input.initiatedByUsername
  );
  strings(input.knowledgeCollectionVersionIds);
  if (
    !input.targetDescriptor ||
    !input.sourceRefs ||
    !Number.isInteger(input.diagnosticRetentionDays) ||
    input.diagnosticRetentionDays < 0 ||
    input.diagnosticRetentionDays > 30
  )
    invalid();
  references(input);
  deadline(input.artifactExpiresAt);
}
export function validateChanges(input: RunChanges) {
  only(
    input,
    'phase attemptCount retryable admissionPending errorCode errorSummary inputDigest queuedAt sourceRefs targetDescriptor cancelRequestedAt startedAt lastHeartbeatAt candidateDigest candidateSummary requestedProvider requestedModel actualProvider actualModel routerMetadata usage completedAt'
  );
  references(input);
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'targetDescriptor':
      case 'sourceRefs':
        break;
      case 'attemptCount':
        if (!Number.isSafeInteger(value) || Number(value) < 0) invalid();
        break;
      case 'admissionPending':
      case 'retryable':
        if (typeof value !== 'boolean') invalid();
        break;
      case 'candidateSummary':
      case 'usage':
      case 'routerMetadata':
        if (!value || Object.getPrototypeOf(value) !== Object.prototype) invalid();
        for (const [name, entry] of Object.entries(value)) {
          if (
            /^(prompt|secret|candidate|rawResponse|sourceMetadata|payload|response|source)$/i.test(name) ||
            name.startsWith('$') ||
            name.includes('.')
          )
            invalid();
          if (key === 'usage' && entry === undefined) continue;
          if (!Number.isFinite(entry) && !(key === 'routerMetadata' && ['string', 'boolean'].includes(typeof entry)))
            invalid();
        }
        break;
      default:
        if (typeof value !== 'string') invalid();
    }
  }
  if (input.phase !== undefined && !GENERATION_RUN_PHASES.includes(input.phase)) invalid();
  if (input.errorSummary && input.errorSummary.length > 300) invalid();
  // SDKs include optional metrics as undefined. Never coerce missing cost to zero.
  return input.usage
    ? { ...input, usage: Object.fromEntries(Object.entries(input.usage).filter(([, v]) => v !== undefined)) }
    : input;
}
export function validateEnvelope(input: Envelope, create: boolean) {
  only(
    input,
    'payloadVersion encryptionKeyId ciphertext iv authTag contentKinds expiresAt' + (create ? ' brandId runId' : '')
  );
  required(input.encryptionKeyId, input.ciphertext, input.iv, input.authTag);
  strings(input.contentKinds);
  if (input.payloadVersion !== 1) invalid();
}
