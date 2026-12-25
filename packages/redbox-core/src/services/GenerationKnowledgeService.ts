import { getKnowledgeRepository as knowledgeStore } from '../persistence/knowledge/runtime';
import { Services as services } from '../CoreService';
import { GenerationKnowledge } from './generation/GenerationKnowledge';
export type { GenerationKnowledgeDocumentInput } from './generation/GenerationKnowledge';

export namespace Services {
  export class GenerationKnowledgeService extends services.Core.Service {
    protected override _exportedMethods = ['createCollection', 'createVersion', 'chunkDocument', 'publish', 'retrieve'];

    private readonly domain = new GenerationKnowledge(() => knowledgeStore(), () => sails.config.generation.context.maxChunkBytes);
    public createCollection(...args: Parameters<GenerationKnowledge['createCollection']>) {
      return this.domain.createCollection(...args);
    }
    public createVersion(...args: Parameters<GenerationKnowledge['createVersion']>) {
      return this.domain.createVersion(...args);
    }
    public chunkDocument(...args: Parameters<GenerationKnowledge['chunkDocument']>) {
      return this.domain.chunkDocument(...args);
    }
    public publish(...args: Parameters<GenerationKnowledge['publish']>) {
      return this.domain.publish(...args);
    }
    public retrieve(...args: Parameters<GenerationKnowledge['retrieve']>) {
      return this.domain.retrieve(...args);
    }
  }
}
