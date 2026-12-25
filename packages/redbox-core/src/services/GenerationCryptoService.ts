import { Services as services } from '../CoreService';
import { GenerationCrypto } from './generation/Crypto';
import { requireService } from './generation/require-service';
import type { GenerationEncryptedEnvelope, SecretResolverLike } from './generation/Crypto';
export type { GenerationEncryptedEnvelope } from './generation/Crypto';

export namespace Services {
  export class GenerationCryptoService extends services.Core.Service {
    protected override _exportedMethods = ['encrypt', 'decrypt'];
    private readonly domain = new GenerationCrypto(() => sails.config.generation.artifacts,
      () => requireService<SecretResolverLike>('generationsecretresolverservice', ['resolve']));
    public encrypt(...args: Parameters<GenerationCrypto['encrypt']>): ReturnType<GenerationCrypto['encrypt']> {
      return this.domain.encrypt(...args);
    }
    public decrypt<T>(brandId: string, runId: string, envelope: GenerationEncryptedEnvelope): Promise<T> {
      return this.domain.decrypt<T>(brandId, runId, envelope);
    }
  }
}
