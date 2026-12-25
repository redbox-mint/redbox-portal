import type { GenerationConfig } from '../../../config/generationDefaults';
import { BedrockGenerationProviderClient } from './BedrockGenerationProviderClient';

export class BedrockGenerationProvider extends BedrockGenerationProviderClient {
  public constructor(settings: () => GenerationConfig['provider']) {
    super(() => ({
      maxRequestBytes: Number(settings().maxRequestBytes ?? 512_000),
      maxResponseBytes: Number(settings().maxResponseBytes ?? 256_000),
    }), () => process.env['AWS_BEARER_TOKEN_BEDROCK']);
  }
}
