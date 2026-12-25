import { BedrockGenerationProviderClient } from './BedrockGenerationProviderClient';

export class BedrockGenerationProvider extends BedrockGenerationProviderClient {
  public constructor() {
    super(() => ({
      maxRequestBytes: Number(sails?.config?.generation?.provider?.maxRequestBytes ?? 512_000),
      maxResponseBytes: Number(sails?.config?.generation?.provider?.maxResponseBytes ?? 256_000),
    }), () => process.env['AWS_BEARER_TOKEN_BEDROCK']);
  }
}
