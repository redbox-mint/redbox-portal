import type { GenerationConfig } from '../../../config/generationDefaults';
import { OpenRouterGenerationProviderClient } from './OpenRouterGenerationProviderClient';

export class OpenRouterGenerationProvider extends OpenRouterGenerationProviderClient {
  public constructor(settings: () => GenerationConfig['provider']) {
    super(() => ({
      maxRequestBytes: Number(settings().maxRequestBytes ?? 512_000),
      maxResponseBytes: Number(settings().maxResponseBytes ?? 256_000),
    }));
  }
}
