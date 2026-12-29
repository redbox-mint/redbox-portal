import { canonicalHash, getJsonPointer, setJsonPointer, GenerationError, type GenerationEvidence, type GenerationFrozenInput, type GenerationProfileDefinitionV1 } from '../../model/generation';
import type { GenerationDocument } from '@researchdatabox/sails-ng-common';
import { resolveOptionLabels } from './option-labels';
import { validateAnswers } from './validateAnswers';

export function projectAllowedPaths(source: Record<string, unknown>, allowedPaths: string[], maxBytes: number): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const pointer of allowedPaths) {
    const value = getJsonPointer(source, pointer);
    if (value === undefined) continue;
    const valueBytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (valueBytes > maxBytes) throw new GenerationError('GENERATION_PROFILE_INVALID', `Source field '${pointer}' exceeds its context limit`);
    setJsonPointer(projected, pointer, value);
  }
  return projected;
}

function projectTargetDraft(source: Record<string, unknown>, definition: GenerationProfileDefinitionV1): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const field of definition.targetFields) {
    const value = getJsonPointer(source, field.metadataPointer);
    if (value !== undefined) setJsonPointer(projected, field.metadataPointer, value);
  }
  return projected;
}

export type ContextInput = {
  sourceRefs: Array<{ slotId: string; oid: string; recordType: string }>;
  definition: GenerationProfileDefinitionV1;
  answers: Array<{ id: string; value: unknown }>;
  targetForm: { recordType: string; formName?: string; mode: 'create' };
  targetDraft: Record<string, unknown>;
  documents?: GenerationDocument[];
  documentNotes?: string;
};

export async function prepareContext(input: ContextInput, ports: {
  maxFiles(): number;
  metadata(oid: string): Promise<Record<string, unknown>>;
  validate?: typeof validateAnswers;
  project?: typeof projectAllowedPaths;
}): Promise<GenerationFrozenInput> {
  (ports.validate ?? validateAnswers)(input.definition, input.answers);
  const sourceValues: GenerationFrozenInput['sources'] = [];
  const sourceEvidence: GenerationEvidence[] = [];
  const documents = input.documents ?? [];
  const policy = input.definition.documentSources;
  if ((!input.sourceRefs.length && !documents.length) ||
    input.definition.sourceSlots.some((slot) => slot.required !== false && !input.sourceRefs.some((ref) => ref.slotId === slot.id))) {
    throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Required generation sources are missing');
  }
  if (documents.length && (!policy || documents.length > policy.maxFiles || documents.length > ports.maxFiles())) {
    throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Document sources exceed profile limits');
  }
  for (const document of documents) {
    if (document.passages.reduce((bytes, passage) => bytes + Buffer.byteLength(passage.text, 'utf8'), 0) > policy!.maxTextBytes) {
      throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Extracted text exceeds profile limits');
    }
    for (const [index, passage] of document.passages.entries()) {
      // Split by Unicode code points, keeping page/paragraph locations on every bounded chunk.
      let chunk = '';
      let bytes = 0;
      let part = 0;
      const append = () => {
        if (!chunk) return;
        sourceEvidence.push({
          id: `document:${document.id}:${index}:${part++}:${document.contentHash}`,
          kind: 'source', label: `${document.name} — ${passage.location}`.slice(0, 200),
          content: chunk, contentHash: canonicalHash(chunk),
        });
        chunk = ''; bytes = 0;
      };
      for (const character of passage.text) {
        const length = Buffer.byteLength(character, 'utf8');
        if (length > input.definition.contextLimits.maxChunkBytes)
          throw new GenerationError('GENERATION_PROFILE_INVALID', 'Document chunk bound cannot hold a Unicode character');
        if (bytes + length > input.definition.contextLimits.maxChunkBytes) append();
        chunk += character; bytes += length;
      }
      append();
    }
  }
  if (input.documentNotes !== undefined && (typeof input.documentNotes !== 'string' || input.documentNotes.length > 2000 || !documents.length)) {
    throw new GenerationError('GENERATION_REQUEST_INVALID', 'Document review notes are invalid');
  }
  if (input.documentNotes?.trim()) {
    sourceEvidence.push({
      id: `document-review:${canonicalHash(input.documentNotes)}`, kind: 'source',
      label: 'Researcher corrections to document context', content: { reviewedCorrections: input.documentNotes },
      contentHash: canonicalHash(input.documentNotes),
    });
  }
  for (const ref of input.sourceRefs) {
    const slot = input.definition.sourceSlots.find((candidate) => candidate.id === ref.slotId && candidate.recordType === ref.recordType);
    if (!slot) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source does not match the published profile');
    const metadata = await ports.metadata(ref.oid);
    const values = (ports.project ?? projectAllowedPaths)(metadata, slot.allowedPaths, slot.maxBytes);
    sourceValues.push({ slotId: slot.id, recordType: ref.recordType, oid: ref.oid, values });
    for (const pointer of slot.allowedPaths) {
      const value = getJsonPointer(metadata, pointer);
      if (value === undefined) continue;
      const contentHash = canonicalHash(value);
      const field = slot.fields?.find(field => field.metadataPointer === pointer);
      sourceEvidence.push({
        id: `source:${slot.id}:${pointer}:${contentHash}`,
        selectedOptions: resolveOptionLabels(field?.options, undefined, Array.isArray(value) ? value : [value]),
        label: (field?.label || pointer.split('/').at(-1)!.replaceAll('~1', '/').replaceAll('~0', '~').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').replace(/^./, c => c.toUpperCase())).slice(0, 200), kind: 'source', content: value, contentHash,
      });
    }
  }
  for (const answer of input.answers) {
    const contentHash = canonicalHash(answer.value);
    sourceEvidence.push({
      id: `answer:${answer.id}:${contentHash}`,
      label: (input.definition.questions.find(q => q.id === answer.id)?.label || answer.id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').replace(/^./, c => c.toUpperCase())).slice(0, 200),
      kind: 'source',
      content: answer.value,
      contentHash,
      questionId: answer.id,
    });
  }
  const targetDraft = projectTargetDraft(input.targetDraft, input.definition);
  const result: GenerationFrozenInput = {
    sources: sourceValues, answers: input.answers, targetForm: input.targetForm,
    targetDraft, baseTargetDigest: canonicalHash(targetDraft), sourceEvidence,
  };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > input.definition.contextLimits.totalBytes) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation context exceeds the published profile limit');
  }
  return result;
}
