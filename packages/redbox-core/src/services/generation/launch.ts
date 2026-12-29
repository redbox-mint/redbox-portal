import type { GenerationCandidatePatch, FormRuntimeAction, GenerationLaunchResult, GenerationQuestion, GenerationRunView, GenerationRuntimeSession, GenerationRuntimeInitialValue } from '@researchdatabox/sails-ng-common';
import type { GenerationConfig } from '../../config/generationDefaults';
import { decodeJsonPointer, getJsonPointer, GENERATION_ERROR_CODES, GenerationError,
  type GenerationActorContext, type GenerationArtifactPayload, type GenerationProfileDefinitionV1 } from '../../model/generation';
import type { GenerationBindingAttributes, GenerationProfileVersionAttributes } from '../../model/generation/GenerationProfiles';
import type { GenerationRunAttributes } from '../../model/generation/GenerationRuns';
import type { GenerationRunRepository } from '../../persistence/generation-run/GenerationRunRepository';
import { envelopeFromArtifact, type GenerationCrypto } from './Crypto';

interface RunPorts {
  config: GenerationConfig;
  runs(): GenerationRunRepository;
  crypto(): Pick<GenerationCrypto, 'encrypt' | 'decrypt'>;
}

export async function checkRunLimits(runs: RunPorts['runs'], config: GenerationConfig, actor: GenerationActorContext, daily = true) {
  const userActive = await runs().count(actor.brandId, actor.userId);
  const brandActive = await runs().count(actor.brandId);
  if (userActive > config.limits.perUserConcurrentRuns || brandActive > config.limits.perBrandConcurrentRuns) {
    throw new GenerationError('GENERATION_RATE_LIMITED', 'Too many generation runs are active', true);
  }
  if (!daily) return;
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const userDaily = await runs().count(actor.brandId, actor.userId, startOfDay.toISOString());
  const brandDaily = await runs().count(actor.brandId, undefined, startOfDay.toISOString());
  if (userDaily > config.limits.perUserDailyRuns || brandDaily > config.limits.perBrandDailyRuns) {
    throw new GenerationError('GENERATION_RATE_LIMITED', 'The daily generation limit has been reached', true);
  }
}

export async function reserveLaunch(input: { actor: GenerationActorContext; sourceOid?: string },
  authorized: { binding: GenerationBindingAttributes; profileVersion: GenerationProfileVersionAttributes; source?: { metadata?: Record<string, unknown> } },
  targetFormName: string, ports: RunPorts & {
    signal?: AbortSignal;
    defaults: typeof questionDefaults;
    completion: typeof completionValues;
    url: typeof targetUrl;
  }): Promise<GenerationLaunchResult> {
  ports.signal?.throwIfAborted();
  const expiresAt = new Date(Date.now() + ports.config.artifacts.operationalExpiryMinutes * 60_000).toISOString();
  const run = await ports.runs().draft({
    brandId: input.actor.brandId,
    bindingId: authorized.binding.id,
    profileVersionId: authorized.profileVersion.id,
    modelDeploymentId: authorized.profileVersion.definition.modelDeploymentId,
    knowledgeCollectionVersionIds: authorized.profileVersion.definition.knowledgeCollectionVersionIds,
    initiatedByUserId: input.actor.userId,
    initiatedByUsername: input.actor.username,
    sourceRefs: input.sourceOid ? [{
      slotId: String(authorized.binding.sourceRelationship?.sourceSlotId ?? ''),
      recordType: String(authorized.binding.sourceRecordType),
      oid: input.sourceOid,
    }] : [],
    targetDescriptor: {
      recordType: authorized.binding.targetRecordType,
      formName: targetFormName,
      mode: 'create',
    },
    artifactExpiresAt: expiresAt,
    diagnosticRetentionDays: ports.config.artifacts.diagnosticRetentionDays,
  });
  if (ports.signal && (!run.id || run.brandId !== input.actor.brandId || run.initiatedByUserId !== input.actor.userId ||
      run.bindingId !== authorized.binding.id || run.profileVersionId !== authorized.profileVersion.id ||
      run.status !== 'draft' || run.attemptCount !== 0)) throw new GenerationError('GENERATION_INVALID_STATE', 'Invalid draft');
  // Reserve the draft before counting, so concurrent admissions see each other.
  try {
    ports.signal?.throwIfAborted();
    await checkRunLimits(ports.runs, ports.config, input.actor);
    ports.signal?.throwIfAborted();
    const defaults = ports.defaults(authorized.profileVersion.definition, authorized.source?.metadata ?? {});
    const questions: GenerationQuestion[] = authorized.profileVersion.definition.questions.map((question) => ({
      id: question.id, label: question.label, helpText: question.helpText,
      labelKey: question.labelKey, helpTextKey: question.helpTextKey, type: question.type,
      required: question.required, options: question.options, maxLength: question.maxLength,
      defaultValue: defaults.find((item) => item.id === question.id)?.value as GenerationQuestion['defaultValue'],
    }));
    const completionValues = ports.completion(
      authorized.binding,
      authorized.source?.metadata ?? {},
    );
    const crypto = ports.crypto();
    const envelope = await crypto.encrypt(input.actor.brandId, run.id, {
      questions,
      completionValues,
    } satisfies GenerationArtifactPayload & { questions: GenerationQuestion[] });
    ports.signal?.throwIfAborted();
    await ports.runs().createArtifact({
      brandId: input.actor.brandId,
      runId: run.id,
      expiresAt,
      ...envelope,
      contentKinds: ['questionDefaults', 'completionValues'],
    });
    ports.signal?.throwIfAborted();
    if (ports.signal && !(Date.parse(expiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Draft expired');
    return {
      runId: run.id,
      targetUrl: ports.url({ ...authorized.binding, targetFormName }, input.actor, run.id),
    };
  } catch (error) {
    await ports.runs().abandon(run);
    throw error;
  }
}

// Encrypted only. Artifact replacement precedes the run transition, so one prior
// selection must survive until the committed attempt identifies the winning write.
export type SubmissionPayload = GenerationArtifactPayload & {
  questions?: GenerationQuestion[];
  selection?: {
    attempt: number;
    oid: string | null;
    prior?: {
      oid: string | null;
      completionValues: GenerationRuntimeInitialValue[];
      questions: GenerationQuestion[];
    };
  };
};

export function withoutDefaults(questions: GenerationQuestion[]) {
  return questions.map(question => {
    const copy = { ...question };
    delete copy.defaultValue;
    return copy;
  });
}

export function acceptedSelection(run: GenerationRunAttributes, payload: SubmissionPayload) {
  const oid = run.sourceRefs[0]?.oid ?? null;
  const { selection, frozenInput, questions = [], completionValues = [] } = payload;
  if (selection) {
    if (selection.attempt === run.attemptCount && selection.oid === oid)
      return { questions, completionValues };
    if (selection.attempt === run.attemptCount + 1 && selection.prior?.oid === oid)
      return { questions: selection.prior.questions, completionValues: selection.prior.completionValues };
    // An unchanged submission needs no backup, even if acceptance lost its race.
    if (selection.attempt === run.attemptCount + 1 && selection.oid === oid && !selection.prior)
      return { questions, completionValues };
    return { questions: withoutDefaults(questions), completionValues: [] };
  }
  if (!frozenInput) return { questions, completionValues };
  // Legacy executions carried launch defaults even after reselection. Their
  // original source cannot be proven. Only retain copies for a matching source.
  return { questions: withoutDefaults(questions),
    completionValues: oid && frozenInput.sources.length === 1 && frozenInput.sources[0].oid === oid ? completionValues : [] };
}

// Preserve absent legacy fields. Only generated values may contain structured
// data. Evidence is a reference, never the underlying source or provider output.
function referenceFields<T extends object, K extends keyof T>(source: T, keys: K[]): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of keys) {
    if (!Object.hasOwn(source, key)) continue;
    const value = source[key];
    if (value != null && typeof value !== 'string' && typeof value !== 'boolean')
      throw new GenerationError('GENERATION_INVALID_STATE', 'Invalid candidate reference');
    result[key] = value;
  }
  return result;
}

export function compactCandidate(candidate: GenerationCandidatePatch): GenerationCandidatePatch {
  return {
    ...referenceFields(candidate, ['runId', 'candidateDigest', 'baseTargetDigest']),
    items: candidate.items.map(item => ({
      ...referenceFields(item, ['fieldId', 'label', 'metadataPointer', 'operation', 'valueHash',
        'groundingState', 'reviewRequired', 'reviewReasonCode', 'rationale']),
      value: item.value,
      evidence: item.evidence.map(entry => referenceFields(entry, ['id', 'label', 'kind'])),
    })),
  };
}

export async function runView(actor: GenerationActorContext, runId: string, run: GenerationRunAttributes,
  ports: RunPorts & { scoped?: boolean; profile(): Promise<GenerationProfileVersionAttributes | null> }): Promise<GenerationRunView> {
  const artifact = await ports.runs().artifact({ brandId: actor.brandId, runId });
  if (ports.scoped && artifact && (artifact.brandId !== actor.brandId || artifact.runId !== runId))
    throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid artifact scope');
  let payload: SubmissionPayload | undefined;
  if ((!ports.scoped || (run.status !== 'expired' && run.status !== 'cancelled')) && artifact && Date.parse(artifact.expiresAt) > Date.now() &&
      (run.status === 'committed' || Date.parse(run.artifactExpiresAt) > Date.now())) {
    const crypto = ports.crypto();
    payload = await crypto.decrypt(actor.brandId, runId, envelopeFromArtifact(artifact));
  }
  if (ports.scoped && payload && artifact && (!(Date.parse(artifact.expiresAt) > Date.now()) ||
    (run.status !== 'committed' && !(Date.parse(run.artifactExpiresAt) > Date.now())))) payload = undefined;
  if (ports.scoped && payload) payload = { ...payload, ...acceptedSelection(run, payload) };
  const result = run.status === 'completed' || run.status === 'committing' || run.status === 'committed'
    ? payload?.candidate ?? null : null;
  const profile = await ports.profile();
  const code = run.errorCode && (!ports.scoped || GENERATION_ERROR_CODES.some(value => value === run.errorCode)) ? run.errorCode : undefined;
  const retryable = run.retryable && run.attemptCount < ports.config.provider.maxRetries + 1;
  return {
    runId: run.id, status: run.status, phase: run.phase, attemptCount: run.attemptCount,
    retryable, purpose: profile?.definition.purpose, questions: payload?.questions ?? [],
    result: ports.scoped && result ? compactCandidate(result) : result,
    ...(result ? { completionValues: payload?.completionValues ?? [] } : {}),
    ...(code ? { error: { code, messageKey: `generation-error-${code.toLowerCase().replaceAll('_', '-')}`, retryable } } : {}),
    artifactExpiresAt: run.artifactExpiresAt,
    ...(profile?.definition.documentSources ? {
      documentPolicy: profile.definition.documentSources,
      documents: ['draft', 'failed'].includes(run.status) ? payload?.documents ?? [] : [],
    } : {}),
  };
}

export function initialValues(binding: GenerationBindingAttributes, sourceOid: string): GenerationRuntimeSession['initialValues'] {
  if (!sourceOid) return [];
  const pointer = String(binding.sourceRelationship?.metadataPointer ?? '');
  if (!pointer.startsWith('/')) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation relationship mapping is invalid');
  decodeJsonPointer(pointer);
  return [{ metadataPointer: pointer, value: sourceOid }];
}

export function completionValues(
  binding: GenerationBindingAttributes,
  sourceMetadata: Record<string, unknown>,
): GenerationRuntimeInitialValue[] {
  const values = (binding.sourceValueMappings ?? []).flatMap((mapping) => {
    decodeJsonPointer(mapping.targetMetadataPointer);
    const value = getJsonPointer(sourceMetadata, mapping.sourceMetadataPointer);
    return value === undefined
      ? []
      : [{ metadataPointer: mapping.targetMetadataPointer, value: structuredClone(value) }];
  });
  if (Buffer.byteLength(JSON.stringify(values), 'utf8') > 256 * 1024) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation completion values exceed the configured size limit');
  }
  return values;
}

export function targetUrl(binding: GenerationBindingAttributes, actor: GenerationActorContext, runId: string): string {
  const base = `/${encodeURIComponent(actor.branding)}/${encodeURIComponent(actor.portal)}/record/${encodeURIComponent(binding.targetRecordType)}/edit`;
  const params = new URLSearchParams({ generationRunId: runId });
  if (binding.targetFormName) params.set('formName', binding.targetFormName);
  return `${base}?${params.toString()}`;
}

export function questionDefaults(definition: GenerationProfileDefinitionV1, sources: Record<string, unknown>): Array<{ id: string; value: unknown }> {
  return definition.questions.map((question) => ({
    id: question.id,
    value: question.sourceDefaultExpression?.startsWith('/')
      ? getJsonPointer(sources, question.sourceDefaultExpression)
      : null,
  }));
}

export function sourceAction(binding: GenerationBindingAttributes, oid: string): FormRuntimeAction {
  const action = binding.action;
  return {
    id: binding.key,
    bindingKey: binding.key,
    kind: 'generation.launch',
    labelKey: String(action.labelKey ?? 'generation-action-create'),
    helpTextKey: typeof action.helpTextKey === 'string' ? action.helpTextKey : undefined,
    icon: typeof action.icon === 'string' ? action.icon : undefined,
    placement: typeof action.placement === 'string' ? action.placement : undefined,
    order: Number(action.order ?? 0),
    sourceOid: oid,
  };
}
