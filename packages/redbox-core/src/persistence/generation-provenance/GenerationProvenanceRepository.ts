import type { GenerationFieldProvenanceAttributes as Field } from '../../model/generation/GenerationProvenance';

export type ReceiptField = Omit<Field, 'id' | 'createdAt' | 'updatedAt'>;
export interface GenerationProvenanceRepository {
  forRun(brandId: string, runId: string): Promise<Field[]>;
  forRecord(brandId: string, targetRecordOid: string): Promise<Field[]>;
  field(brandId: string, id: string): Promise<Field | null>;
  insertOnce(input: ReceiptField): Promise<Field>;
  review(field: Field, reviewer: string): Promise<Field | null>;
}
