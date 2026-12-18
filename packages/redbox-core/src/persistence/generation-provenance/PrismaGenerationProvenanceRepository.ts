import { ObjectId, type Db } from 'mongodb';
import { GENERATION_GROUNDING_STATES } from '@researchdatabox/sails-ng-common';
import type { CorePrismaClient } from '../prisma/client';
import {
  MAX_GENERATION_FIELD_EVIDENCE,
  type GenerationFieldProvenanceAttributes as Field,
} from '../../model/generation/GenerationProvenance';
import type { GenerationProvenanceRepository, ReceiptField } from './GenerationProvenanceRepository';
import { invalid, required } from '../generation-run/validation';

type Row = Omit<Field, 'id'> & { _id: ObjectId };
function decode({ _id, ...row }: Row): Field {
  return { ...row, id: _id.toHexString() };
}
function validate(input: ReceiptField) {
  const {
    brandId,
    runId,
    profileFieldId,
    targetRecordOid,
    metadataPointer,
    generatedValueHash,
    candidateDigest,
    evidenceRefs,
    rationale,
    groundingState,
    reviewRequired,
    reviewReasonCode,
    reviewedBy,
    reviewedAt,
    generatedAt,
    committedAt,
  } = input;
  required(
    brandId,
    runId,
    profileFieldId,
    targetRecordOid,
    metadataPointer,
    generatedValueHash,
    candidateDigest,
    generatedAt,
    committedAt
  );
  if (
    !metadataPointer.startsWith('/') ||
    typeof rationale !== 'string' ||
    rationale.length > 500 ||
    !GENERATION_GROUNDING_STATES.includes(groundingState) ||
    typeof reviewRequired !== 'boolean' ||
    [reviewReasonCode, reviewedBy, reviewedAt].some(v => v !== undefined && typeof v !== 'string') ||
    !Array.isArray(evidenceRefs) ||
    evidenceRefs.length > MAX_GENERATION_FIELD_EVIDENCE
  )
    invalid();
  return {
    brandId,
    runId,
    profileFieldId,
    targetRecordOid,
    metadataPointer,
    generatedValueHash,
    candidateDigest,
    evidenceRefs: evidenceRefs.map(({ id, label, kind }) => {
      required(id, kind);
      if (typeof label !== 'string') invalid();
      return { id, label, kind };
    }),
    rationale,
    groundingState,
    reviewRequired,
    reviewReasonCode,
    reviewedBy,
    reviewedAt,
    generatedAt,
    committedAt,
  };
}

export function prismaGenerationProvenanceRepository(client: CorePrismaClient, db: Db): GenerationProvenanceRepository {
  const collection = 'generationfieldprovenance';
  const rows = db.collection<Row>(collection);
  async function read(match: object) {
    const plan = client.raw
      .collection(collection)
      .aggregate<Row>([{ $match: match }])
      .build();
    return (await (await client.runtime()).query(plan).toArray()).map(decode);
  }
  return {
    async forRun(brandId, runId) {
      required(brandId, runId);
      return read({ brandId, runId });
    },
    async forRecord(brandId, targetRecordOid) {
      required(brandId, targetRecordOid);
      return read({ brandId, targetRecordOid });
    },
    async field(brandId, id) {
      required(brandId);
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return null;
      return (await read({ brandId, _id: new ObjectId(id) }))[0] ?? null;
    },
    async insertOnce(input) {
      const values = validate(input);
      const { brandId, runId, profileFieldId } = values;
      const stamp = new Date().toISOString();
      // The unique key arbitrates late writers. Never update an existing receipt or its review.
      const row = await rows.findOneAndUpdate(
        { brandId, runId, profileFieldId },
        { $setOnInsert: { ...values, createdAt: stamp, updatedAt: stamp } },
        { upsert: true, returnDocument: 'after', includeResultMetadata: false, ignoreUndefined: true }
      );
      if (!row) invalid();
      return decode(row);
    },
    async review({ id, brandId, targetRecordOid, runId, profileFieldId }, reviewer) {
      required(id, brandId, targetRecordOid, runId, profileFieldId, reviewer);
      const match = { _id: new ObjectId(id), brandId, targetRecordOid, runId, profileFieldId };
      const stamp = new Date().toISOString();
      // Waterline also wrote empty strings for unreviewed fields.
      const vacant = { $in: [null, ''] };
      const row = await rows.findOneAndUpdate(
        { ...match, reviewedBy: vacant, reviewedAt: vacant },
        { $set: { reviewRequired: false, reviewedBy: reviewer, reviewedAt: stamp, updatedAt: stamp } },
        { returnDocument: 'after', includeResultMetadata: false }
      );
      if (row) return decode(row);
      const current = (await read(match))[0];
      return current?.reviewedBy && current.reviewedAt ? current : null;
    },
  };
}
