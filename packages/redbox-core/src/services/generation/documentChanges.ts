import { randomUUID } from 'node:crypto';
import type { GenerationDocument, GenerationDocumentPolicy } from '@researchdatabox/sails-ng-common';
import { GenerationError, type GenerationArtifactPayload } from '../../model/generation';
import type { GenerationRunAttributes as Run, GenerationRunArtifactAttributes as Artifact } from '../../model/generation/GenerationRuns';
import type { GenerationProfileVersionAttributes as Version } from '../../model/generation/GenerationProfiles';
import type { GenerationRunRepository } from '../../persistence/generation-run/GenerationRunRepository';
import { envelopeFromArtifact, type GenerationCrypto } from './Crypto';

export type Upload = { filename: string; bytes: Buffer };
export type DocumentChange = { remove: string } | { upload: Upload };
type Crypto = Pick<GenerationCrypto, 'encrypt' | 'decrypt'>;

function conflict(): never {
  throw new GenerationError('GENERATION_INVALID_STATE', 'Generation input changed concurrently');
}

export function editableDocuments(run: Run, maxAttempts = Infinity) {
  if (run.status !== 'draft' && !(run.status === 'failed' && run.retryable && run.attemptCount < maxAttempts))
    throw new GenerationError('GENERATION_INVALID_STATE', 'Documents cannot be changed after execution');
  if (!(Date.parse(run.artifactExpiresAt) > Date.now()))
    throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
}

export function documentPolicy(profile: Version | null) {
  const policy = profile?.definition.documentSources;
  if (!policy) throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Profile does not accept documents');
  return policy;
}

export function liveArtifact(run: Run, artifact: Artifact | null, scoped: boolean): asserts artifact is Artifact {
  if (scoped && artifact && (!artifact.id || artifact.brandId !== run.brandId || artifact.runId !== run.id))
    throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid generation context');
  if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now()))
    throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
}

export function checkDocumentCount(count: number, policy: GenerationDocumentPolicy, maxFiles: number) {
  if (count >= Math.min(policy.maxFiles, maxFiles))
    throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Too many documents');
}

export async function changeDocuments<T>(run: Run, change: DocumentChange, ports: {
  runs(): GenerationRunRepository;
  profile(): Promise<Version | null>;
  crypto(): Crypto;
  maxFiles(): number;
  extract(filename: string, bytes: Buffer, policy: GenerationDocumentPolicy): Promise<GenerationDocument>;
  view(): Promise<T>;
  signal?: AbortSignal;
  reauthorize?(): Promise<void>;
}): Promise<T> {
  editableDocuments(run);
  const token = randomUUID();
  const store = ports.runs();
  ports.signal?.throwIfAborted();
  if (!await store.reserve(run, token, false)) conflict();
  try {
    const profile = await ports.profile();
    const policy = documentPolicy(profile);
    const artifact = await ports.runs().artifact({ brandId: run.brandId, runId: run.id });
    liveArtifact(run, artifact, !!ports.signal);
    const crypto = ports.crypto();
    const payload = await crypto.decrypt<GenerationArtifactPayload>(run.brandId, run.id, envelopeFromArtifact(artifact));
    let documents = payload.documents ?? [];
    const checkpoint = async () => {
      ports.signal?.throwIfAborted();
      if (!await ports.runs().ownsSubmission(run, token)) conflict();
      if (ports.signal) liveArtifact(run, artifact, true);
      ports.signal?.throwIfAborted();
    };
    if ('remove' in change) {
      documents = documents.filter(document => document.id !== change.remove);
    } else {
      checkDocumentCount(documents.length, policy, ports.maxFiles());
      if (ports.signal) await checkpoint();
      const document = await ports.extract(change.upload.filename, change.upload.bytes, policy);
      if (!documents.some(existing => existing.contentHash === document.contentHash)) documents = [...documents, document];
    }
    if (Buffer.byteLength(JSON.stringify(documents)) > profile!.definition.contextLimits.totalBytes)
      throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Extracted documents exceed the context limit');
    ports.signal?.throwIfAborted();
    const envelope = await crypto.encrypt(run.brandId, run.id, { ...payload, documents });
    await ports.reauthorize?.();
    await checkpoint();
    if (!await ports.runs().replace(artifact, {
      ...envelope, contentKinds: [...new Set([...artifact.contentKinds, 'documents'])],
    }, token)) conflict();
    ports.signal?.throwIfAborted();
    return await ports.view();
  } finally {
    await store.release(run, token);
  }
}
