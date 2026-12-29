import type { GenerationExecuteRequest as Execution } from '@researchdatabox/sails-ng-common';
import { randomUUID } from 'node:crypto';
import type { GenerationConfig } from '../../config/generationDefaults';
import { canonicalHash, GenerationError, type GenerationActorContext } from '../../model/generation';
import type { GenerationRunAttributes as Run } from '../../model/generation/GenerationRuns';
import type { GenerationBindingAttributes } from '../../model/generation/GenerationProfiles';
import type { GenerationRunRepository } from '../../persistence/generation-run/GenerationRunRepository';
import { envelopeFromArtifact, type GenerationCrypto } from './Crypto';
import { prepareContext, type ContextInput } from './context';
import { editableDocuments, liveArtifact } from './documentChanges';
import { acceptedSelection, checkRunLimits, completionValues, withoutDefaults, type SubmissionPayload } from './launch';

function conflict(): never {
  throw new GenerationError('GENERATION_INVALID_STATE', 'Generation state changed');
}

export async function cancelRun(run: Run, store: GenerationRunRepository) {
  if (run.status === 'cancelled') return store.revokeCancelled(run);
  const next = run.status === 'draft' ? 'cancelled' : 'cancelRequested';
  if (!['draft', 'queued', 'running', 'validating'].includes(run.status)) return;
  if (!await store.transition({ brandId: run.brandId, id: run.id }, [run.status], next,
    { cancelRequestedAt: new Date().toISOString() }, run.attemptCount)) conflict();
}

export async function executeRun(run: Run, input: Execution, ports: {
  actor: GenerationActorContext;
  config: GenerationConfig;
  runs(): GenerationRunRepository;
  crypto(): Pick<GenerationCrypto, 'encrypt' | 'decrypt'>;
  signal: AbortSignal;
  authorize(oid?: string): Promise<{
    binding: GenerationBindingAttributes;
    definition: ContextInput['definition'];
    metadata: Record<string, unknown>;
  }>;
  enqueue(name: string, payload: { brandId: string; runId: string; attemptCount: number }): Promise<unknown>;
}) {
  if (['completed', 'committing', 'committed'].includes(run.status))
    throw new GenerationError('GENERATION_ALREADY_COMPLETED', 'Generation already completed');
  const { config, signal } = ports;
  editableDocuments(run, config.provider.maxRetries + 1);
  if (run.targetDescriptor.recordType !== input.targetForm.recordType || run.targetDescriptor.formName !== input.targetForm.formName ||
      input.targetForm.mode !== 'create' || run.targetDescriptor.targetOid)
    throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target changed');
  const { brandId, id, attemptCount: previous } = run;
  const store = ports.runs();
  const token = randomUUID();
  signal.throwIfAborted();
  if (!await store.reserve(run, token, true)) conflict();
  try {
    if (run.status === 'failed') await checkRunLimits(ports.runs, config, ports.actor, false);
    const oid = input.sourceOid === undefined ? run.sourceRefs[0]?.oid : input.sourceOid ?? undefined;
    const selection = await ports.authorize(oid);
    const { binding, definition, metadata } = selection;
    const selectionHash = canonicalHash(selection);
    const sourceRefs: ContextInput['sourceRefs'] = [];
    if (oid) {
      const slotId = binding.sourceRelationship?.sourceSlotId;
      if (typeof slotId !== 'string' || !slotId || !binding.sourceRecordType) conflict();
      sourceRefs.push({ slotId, recordType: binding.sourceRecordType, oid });
    }
    const artifact = await store.artifact({ brandId, runId: id });
    liveArtifact(run, artifact, true);
    const crypto = ports.crypto();
    const payload = await crypto.decrypt<SubmissionPayload>(brandId, id, envelopeFromArtifact(artifact));
    const ids = input.documentIds ?? [];
    if (new Set(ids).size !== ids.length)
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Duplicate document');
    const documents = ids.map(key => {
      const document = payload.documents?.find(item => item.id === key);
      if (!document) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Document unavailable');
      return document;
    });
    if (documents.length && input.documentsReviewed !== true)
      throw new GenerationError('GENERATION_DOCUMENT_REVIEW_REQUIRED', 'Review documents');
    const frozenInput = await prepareContext({
      definition, sourceRefs, answers: input.answers, targetDraft: input.targetDraft, targetForm: input.targetForm,
      documents, documentNotes: input.documentNotes,
    }, { maxFiles: () => config.documents.maxFiles, metadata: async () => metadata });
    const accepted = acceptedSelection(run, payload);
    const original = run.sourceRefs[0]?.oid;
    const changed = oid !== original;
    const attemptCount = previous + 1;
    const proposal: SubmissionPayload = {
      ...payload, frozenInput,
      questions: changed ? withoutDefaults(accepted.questions) : accepted.questions,
      completionValues: !oid ? [] : changed ? completionValues(binding, metadata) : accepted.completionValues,
      selection: {
        attempt: attemptCount, oid: oid ?? null,
        prior: changed ? { oid: original ?? null, ...accepted } : undefined,
      },
    };
    const envelope = await crypto.encrypt(brandId, id, proposal);
    const verify = async () => {
      const current = await ports.authorize(oid);
      if (canonicalHash(current) !== selectionHash) conflict();
      liveArtifact(run, artifact, true);
      signal.throwIfAborted();
    };
    await verify();
    if (!await store.ownsSubmission(run, token)) conflict();
    liveArtifact(run, artifact, true);
    signal.throwIfAborted();
    if (!await store.replace(artifact, {
      ...envelope, contentKinds: ['questionDefaults', 'frozenInput', 'completionValues', ...(payload.documents?.length ? ['documents'] : [])],
    }, token)) conflict();
    await verify();
    signal.throwIfAborted();
    if (!await store.transition({ brandId, id }, [run.status], 'queued', {
      phase: 'context', attemptCount, retryable: false, admissionPending: false, errorCode: '', errorSummary: '',
      inputDigest: canonicalHash(frozenInput), queuedAt: new Date().toISOString(),
      sourceRefs: frozenInput.sources.map(({ slotId, recordType, oid, values }) => ({ slotId, recordType, oid, payloadHash: canonicalHash(values) })),
      targetDescriptor: { ...run.targetDescriptor, initialTargetHash: frozenInput.baseTargetDigest },
    }, previous, token)) conflict();

    // Once accepted, dispatch even if the HTTP client has gone away. Fence every later write by attempt.
    let job: unknown;
    try {
      job = await ports.enqueue(config.queue.executeJobName, { brandId, runId: id, attemptCount });
    } catch {
      await store.transition({ brandId, id }, ['queued'], 'failed', {
        phase: 'context', retryable: true, errorCode: 'GENERATION_PROVIDER_UNAVAILABLE', errorSummary: 'Generation could not be queued',
      }, attemptCount);
      return;
    }
    // A resolved submission is accepted even when Agenda supplies no ID or acknowledgement fails.
    try {
      const attrs = job && typeof job === 'object' && Reflect.get(job, 'attrs');
      const jobId = attrs ? String(attrs._id ?? attrs.id ?? '') : '';
      if (jobId) await store.acknowledge({ brandId, id, attemptCount }, jobId);
    } catch {
      // The worker claims by run and attempt, independently of the optional queue ID.
    }
  } finally {
    await store.release(run, token);
  }
}
