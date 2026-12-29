import { isDeepStrictEqual } from 'node:util';
import { compactCandidate } from './launch';
import { randomUUID } from 'node:crypto';
import type { GenerationCommitRequest, GenerationCommitResult } from '@researchdatabox/sails-ng-common';
import { GenerationError, type GenerationActorContext, type GenerationArtifactPayload } from '../../model/generation';
import type { GenerationRunAttributes as Run } from '../../model/generation/GenerationRuns';
import type { GenerationRunRepository } from '../../persistence/generation-run/GenerationRunRepository';
import type { GenerationProvenanceRepository } from '../../persistence/generation-provenance/GenerationProvenanceRepository';
import { envelopeFromArtifact, type GenerationCrypto } from './Crypto';
import { liveArtifact } from './documentChanges';
import { appliedFields, immutableReceipt, receiptField } from './provenance';

interface Ports {
  runs: GenerationRunRepository;
  fields: GenerationProvenanceRepository;
  crypto(): Pick<GenerationCrypto, 'encrypt' | 'decrypt'>;
  signal: AbortSignal;
  target(run: Run): Promise<void>;
  authorize(run: Run): Promise<readonly { id: string; metadataPointer: string }[]>;
}

function invalid(): never {
  throw new GenerationError('GENERATION_COMMIT_INVALID', 'Invalid generation receipt');
}
function conflict(): never {
  throw new GenerationError('GENERATION_INVALID_STATE', 'Generation receipt changed concurrently', true);
}

function same(left: string[] | undefined, right: string[]) {
  return !!left && left.length === right.length && new Set(left).size === left.length && left.every(id => right.includes(id));
}

async function cleanup(run: Run, ports: Ports) {
  const { runs } = ports;
  const read = async () => {
    const row = await runs.artifact({ brandId: run.brandId, runId: run.id });
    if (row && (!row.id || row.brandId !== run.brandId || row.runId !== run.id)) invalid();
    return row;
  };
  const artifact = await read();
  if (!artifact) return;
  const deadline = Date.parse(run.committedAt ?? '') + Math.min(run.diagnosticRetentionDays, 30) * 86_400_000;
  if (!(deadline > Date.now()) || !Number.isFinite(deadline) || !(run.diagnosticRetentionDays > 0)) {
    await runs.remove(artifact);
    if (await read()) conflict();
    return;
  }
  const expiresAt = new Date(deadline).toISOString();
  const crypto = ports.crypto();
  const decrypt = (row: typeof artifact) =>
    crypto.decrypt<GenerationArtifactPayload>(run.brandId, run.id, envelopeFromArtifact(row));
  const payload = await decrypt(artifact);
  const { candidate } = payload;
  if (!candidate || (candidate.runId !== undefined && candidate.runId !== run.id) || candidate.candidateDigest !== run.candidateDigest) invalid();
  const diagnostic = { candidate: compactCandidate(candidate) };
  // Older writers marked the artifact reduced even when evidence carried private data.
  const reduced = (row: typeof artifact, contents: GenerationArtifactPayload) => row.expiresAt === expiresAt &&
    row.contentKinds.length === 1 && row.contentKinds[0] === 'candidate' && isDeepStrictEqual(contents, diagnostic);
  if (reduced(artifact, payload)) return;
  const envelope = await crypto.encrypt(run.brandId, run.id, diagnostic);
  if (deadline <= Date.now()) {
    await runs.remove(artifact);
    if (await read()) conflict();
  } else if (!await runs.replace(artifact, { ...envelope, expiresAt, contentKinds: ['candidate'] })) {
    const current = await read();
    if (current && !reduced(current, await decrypt(current))) conflict();
  }
}

export async function commitReceipt(actor: GenerationActorContext, runId: string, request: GenerationCommitRequest,
  ports: Ports): Promise<GenerationCommitResult> {
  const { runs, fields, signal } = ports;
  const { targetOid, appliedFieldIds, reviewedFieldIds, candidateDigest } = request;
  const { brandId, userId } = actor;
  const scope = { brandId, id: runId, initiatedByUserId: userId };
  const valid = (ids: string[]) => Array.isArray(ids) && ids.length <= 100 && ids.every(id => typeof id === 'string' && id.trim() && id.length <= 200)
    && new Set(ids).size === ids.length;
  if (typeof targetOid !== 'string' || !targetOid.trim() || targetOid.length > 200 ||
      typeof candidateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(candidateDigest) || !valid(appliedFieldIds) || !valid(reviewedFieldIds) ||
      reviewedFieldIds.some(id => !appliedFieldIds.includes(id))) invalid();
  const run = await runs.run(scope);
  if (!run || run.brandId !== brandId || run.id !== runId || run.initiatedByUserId !== userId ||
      run.candidateDigest !== candidateDigest || run.targetDescriptor.mode !== 'create' ||
      !Number.isSafeInteger(run.attemptCount) || run.attemptCount < 1 ||
      !['completed', 'committing', 'committed'].includes(run.status)) invalid();
  const pinned = (row: Run) => row.id === runId && row.brandId === brandId && row.initiatedByUserId === userId &&
    row.candidateDigest === candidateDigest && row.targetDescriptor.targetOid === targetOid &&
    row.attemptCount === run.attemptCount && same(row.commitAppliedFieldIds, appliedFieldIds) &&
    same(row.commitReviewedFieldIds, reviewedFieldIds);
  // Older interrupted claims may predate the field lists. Keep every existing pin.
  if ((run.targetDescriptor.targetOid && run.targetDescriptor.targetOid !== targetOid) ||
      (run.commitAppliedFieldIds && !same(run.commitAppliedFieldIds, appliedFieldIds)) ||
      (run.commitReviewedFieldIds && !same(run.commitReviewedFieldIds, reviewedFieldIds)) ||
      (run.status === 'committed' && !pinned(run))) invalid();
  const result = { runId, targetOid, committed: true, provenanceCount: appliedFieldIds.length };
  const replay = async (committed: Run) => {
    if (committed.status !== 'committed' || !pinned(committed)) conflict();
    const rows = await fields.forRun(brandId, runId);
    if (!same(rows.map(row => row.profileFieldId), appliedFieldIds) ||
        rows.some(row => row.brandId !== brandId || row.runId !== runId || row.targetRecordOid !== targetOid ||
          row.candidateDigest !== candidateDigest)) invalid();
    // After finalization cleanup belongs to the accepted receipt, even on disconnect.
    await cleanup(committed, ports);
    await ports.target(committed);
    return result;
  };
  await ports.target(run);
  if (run.status === 'committed') return replay(run);
  if (run.status === 'committing' && run.commitLeaseExpiresAt && !(Date.parse(run.commitLeaseExpiresAt) <= Date.now())) conflict();
  const targets = await ports.authorize(run);
  const artifact = await runs.artifact({ brandId, runId });
  liveArtifact(run, artifact, true);
  const payload = await ports.crypto().decrypt<GenerationArtifactPayload>(brandId, runId, envelopeFromArtifact(artifact));
  const candidate = payload.candidate;
  if (!candidate || (candidate.runId !== undefined && candidate.runId !== runId) || !Array.isArray(candidate.items) ||
      !candidate.baseTargetDigest || candidate.baseTargetDigest !== run.targetDescriptor.initialTargetHash ||
      candidate.items.some(item => !item || item.operation !== 'fill' || typeof item.reviewRequired !== 'boolean' ||
        typeof item.rationale !== 'string' || !Array.isArray(item.evidence) ||
        !targets.some(field => field.id === item.fieldId && field.metadataPointer === item.metadataPointer))) invalid();
  const { appliedItems, appliedIds } = appliedFields(runId, request, payload);
  const owner = { id: runId, brandId, attemptCount: run.attemptCount, commitToken: randomUUID() };
  const lease = () => new Date(Date.now() + 60_000).toISOString();
  const check = () => {
    signal.throwIfAborted();
    liveArtifact(run, artifact, true);
  };
  await ports.authorize(run);
  check();
  const receipt = {
    commitToken: owner.commitToken, commitStartedAt: run.commitStartedAt || new Date().toISOString(),
    commitLeaseExpiresAt: lease(), commitAppliedFieldIds: run.commitAppliedFieldIds ?? appliedFieldIds,
    commitReviewedFieldIds: run.commitReviewedFieldIds ?? reviewedFieldIds,
  };
  const owned = (row: Run | null): row is Run => !!row && pinned(row) && row.status === 'committing' &&
    row.commitToken === owner.commitToken && row.commitStartedAt === receipt.commitStartedAt &&
    Date.parse(row.commitLeaseExpiresAt ?? '') > Date.now();
  let finalized = false;
  // Claim itself may have committed before a transport error. In that case the
  // unique attempted token is the only safe filter for best-effort release.
  let claimedByUs = true;
  try {
    const claimed = await runs.claim(run, receipt, targetOid);
    claimedByUs = claimed?.commitToken === owner.commitToken;
    if (!owned(claimed)) conflict();
    check();
    const prior = await fields.forRun(brandId, runId);
    if (prior.some(row => row.brandId !== brandId || row.runId !== runId || !appliedIds.has(row.profileFieldId))) invalid();
    let expires = Date.parse(claimed.commitLeaseExpiresAt!);
    const renew = async () => {
      check();
      await ports.authorize(claimed);
      check();
      if (expires <= Date.now()) conflict();
      const renewed = await runs.renew(owner, lease());
      if (!owned(renewed)) conflict();
      expires = Date.parse(renewed.commitLeaseExpiresAt!);
      check();
    };
    for (const item of appliedItems) {
      const values = receiptField(actor, run, claimed, request, item);
      const existing = prior.find(row => row.profileFieldId === item.fieldId);
      if (existing && immutableReceipt(existing) !== immutableReceipt(values)) invalid();
      await renew();
      check();
      const stored = await fields.insertOnce(values);
      if (immutableReceipt(stored) !== immutableReceipt(values)) invalid();
    }
    await renew();
    check();
    let committed: Run | null;
    try {
      committed = await runs.finish(owner, new Date().toISOString());
    } catch (error) {
      // A failed acknowledgement does not tell us whether the standalone update won.
      committed = await runs.run(scope);
      if (!committed || committed.status !== 'committed' || committed.commitToken !== owner.commitToken) throw error;
    }
    if (!committed || committed.commitToken !== owner.commitToken || committed.status !== 'committed') conflict();
    finalized = true;
    return await replay(committed);
  } finally {
    // The repository requires the exact token, attempt and committing state.
    if (!finalized && claimedByUs) await runs.finish(owner);
  }
}
