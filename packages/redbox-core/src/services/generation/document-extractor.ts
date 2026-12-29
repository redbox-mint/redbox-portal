import { documentExtractor } from './documentExtractor';
export { documentExtractor, documentExtractor as createGenerationDocumentExtractor };

export function extractGenerationDocument(
  settings: Parameters<typeof documentExtractor>[0],
  ...args: Parameters<ReturnType<typeof documentExtractor>>
) {
  return documentExtractor(settings)(...args);
}
