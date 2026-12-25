import type { GenerationDocument, GenerationDocumentPolicy } from '@researchdatabox/sails-ng-common';
import { documentExtractor } from './documentExtractor';

const extract = documentExtractor(() => sails.config.generation.documents);

export async function extractGenerationDocument(
  filename: string,
  bytes: Buffer,
  policy: GenerationDocumentPolicy
): Promise<GenerationDocument> {
  return extract(filename, bytes, policy);
}
