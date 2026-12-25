import { Services as services } from '../CoreService';
import { GenerationPrompt } from './generation/Prompt';


export namespace Services {
  export class GenerationPromptService extends services.Core.Service {
    protected override _exportedMethods = ['build'];
    private readonly domain = new GenerationPrompt((id, key) => TranslationService.t(key, undefined, 'en', BrandingService.getBrandById(id).name));
    public build(...args: Parameters<GenerationPrompt['build']>): ReturnType<GenerationPrompt['build']> {
      return this.domain.build(...args);
    }
  }
}
