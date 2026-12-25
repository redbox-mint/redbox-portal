import type { GenerationOwner } from './generation/require-service';
import { Services as services } from '../CoreService';
import { GenerationPrompt } from './generation/Prompt';


export namespace Services {
  export class GenerationPromptService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['build'];
    private readonly domain = new GenerationPrompt((id, key) => this.owner.translate(key, this.owner.brand(id).name));
    public build(...args: Parameters<GenerationPrompt['build']>): ReturnType<GenerationPrompt['build']> {
      return this.domain.build(...args);
    }
  }
}
