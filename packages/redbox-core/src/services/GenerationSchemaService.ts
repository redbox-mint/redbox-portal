import type { GenerationOwner } from './generation/require-service';
import { Services as services } from '../CoreService';
import { GenerationSchema } from './generation/Schema';
export { buildEvidenceAliases } from './generation/Schema';

export namespace Services {
  export class GenerationSchemaService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['resolveFormTargets', 'validateTargets', 'buildProviderSchema', 'validateCandidate'];
    private readonly domain = new GenerationSchema(() => this.owner.config.generation.provider.maxResponseBytes);
    public resolveFormTargets(...args: Parameters<GenerationSchema['resolveFormTargets']>): ReturnType<GenerationSchema['resolveFormTargets']> {
      return this.domain.resolveFormTargets(...args);
    }
    public validateTargets(...args: Parameters<GenerationSchema['validateTargets']>): ReturnType<GenerationSchema['validateTargets']> {
      return this.domain.validateTargets(...args);
    }
    public buildProviderSchema(...args: Parameters<GenerationSchema['buildProviderSchema']>): ReturnType<GenerationSchema['buildProviderSchema']> {
      return this.domain.buildProviderSchema(...args);
    }
    public validateCandidate(...args: Parameters<GenerationSchema['validateCandidate']>): ReturnType<GenerationSchema['validateCandidate']> {
      return this.domain.validateCandidate(...args);
    }
  }
}
