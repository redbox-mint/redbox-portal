import type { GenerationDependencies } from './dependencies.js';
import type { GenerationProviderAdapter, GenerationProviderFactory } from '../model/generation/index.js';
import { GenerationError } from '../model/generation/index.js';
import { BedrockGenerationProvider } from './providers/BedrockGenerationProvider.js';
import { FakeGenerationProvider } from './providers/FakeGenerationProvider.js';
import { OpenRouterGenerationProvider } from './providers/OpenRouterGenerationProvider.js';

export class GenerationProviderRegistry {
  constructor(private readonly input: Pick<GenerationDependencies, 'config'>) {
    this.init();
  }
  private factories = new Map<string, GenerationProviderFactory>();

  private init(): void {
    const configured = new Set(this.input.config.generation.adapters);
    if (configured.has('bedrock'))
      this.register('bedrock', () => new BedrockGenerationProvider(this.input.config.generation.provider));
    if (configured.has('openrouter'))
      this.register('openrouter', () => new OpenRouterGenerationProvider(this.input.config.generation.provider));
    if (configured.has('fake')) this.register('fake', () => new FakeGenerationProvider());
  }

  public checkOutbound(adapterId: string, endpoint: string): void {
    if (
      adapterId !== 'fake' &&
      !this.input.config.generation.outbound.allowedHosts.includes(new URL(endpoint).hostname)
    ) {
      throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Provider host is not allowed by the server');
    }
  }

  public register(id: string, factory: GenerationProviderFactory): void {
    const normalized = id.trim().toLowerCase();
    if (!normalized || this.factories.has(normalized)) {
      throw new Error(`Generation provider adapter '${normalized}' is already registered or invalid`);
    }
    const adapter = factory();
    if (adapter.adapterId !== normalized) {
      throw new Error(`Generation provider factory '${normalized}' returned adapter '${adapter.adapterId}'`);
    }
    this.factories.set(normalized, factory);
  }

  public get(id: string): GenerationProviderAdapter {
    const factory = this.factories.get(id.trim().toLowerCase());
    if (!factory) {
      throw new GenerationError(
        'GENERATION_DEPLOYMENT_INCOMPATIBLE',
        'Configured generation provider is not installed'
      );
    }
    return factory();
  }

  public list(): string[] {
    return [...this.factories.keys()].toSorted();
  }
}
