import { OpenRouterGenerationProviderClient } from './OpenRouterGenerationProviderClient';

export class OpenRouterGenerationProvider extends OpenRouterGenerationProviderClient {
  public constructor() {
    super(() => ({
      maxRequestBytes: Number(sails?.config?.generation?.provider?.maxRequestBytes ?? 512_000),
      maxResponseBytes: Number(sails?.config?.generation?.provider?.maxResponseBytes ?? 256_000),
    }));
  }
}
