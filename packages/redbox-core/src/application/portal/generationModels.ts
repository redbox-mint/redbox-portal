import type { GenerationConfig } from '../../config/generationDefaults';
import { trackHttpRequestWork } from '../../middleware/requestLifetime';
import { GENERATION_ERROR_CODES, GenerationError, type GenerationProviderAdapter } from '../../model/generation';
import { getGenerationModelRepository } from '../../persistence/generation-model/runtime';
import { getGenerationProfileRepository } from '../../persistence/generation-profile/runtime';
import type { PersistenceOwner } from '../../persistence/owner';
import { runAcceptedPersistenceWork } from '../../persistence/runtime';
import { GenerationModels } from '../../services/generation/GenerationModels';
import { credentialGuard } from '../../services/generation/credentialGuard';
import { BEDROCK_REGIONS, validConnectionHeaders } from '../../services/generation/model-admin-validation';
import { BedrockGenerationProviderClient } from '../../services/generation/providers/BedrockGenerationProviderClient';
import { FakeGenerationProvider } from '../../services/generation/providers/FakeGenerationProvider';
import { OpenRouterGenerationProviderClient } from '../../services/generation/providers/OpenRouterGenerationProviderClient';
import type { portalDataPlan } from './data';

type Owner = PersistenceOwner & { config: { generation: GenerationConfig } };
type Data = Pick<ReturnType<typeof portalDataPlan>, 'reference'>;
const cooldowns = new WeakMap<Owner, Map<string, number>>();

function incompatible(): never {
  throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Invalid model connection');
}

function client(id: string, config: GenerationConfig) {
  if (id === 'openrouter') return new OpenRouterGenerationProviderClient(() => config.provider);
  if (id === 'bedrock') return new BedrockGenerationProviderClient(() => config.provider, () => undefined);
  if (id === 'fake') return new FakeGenerationProvider();
  return incompatible();
}

async function providerResult<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof GenerationError && GENERATION_ERROR_CODES.includes(error.code))
      throw new GenerationError(error.code, 'Model operation failed', error.retryable === true);
    throw new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Model operation failed');
  }
}

function guarded(adapter: GenerationProviderAdapter, config: GenerationConfig): GenerationProviderAdapter {
  return {
    adapterId: adapter.adapterId,
    getConfigurationSchema: () => adapter.getConfigurationSchema(),
    getSecretSchema: () => adapter.getSecretSchema(),
    getCapabilities: deployment => adapter.getCapabilities(deployment),
    healthCheck: async (connection, deployment) => {
      const health = await providerResult(() => adapter.healthCheck(connection, deployment));
      return { ok: health.ok === true, capabilities: health.capabilities, checkedAt: new Date().toISOString() };
    },
    invoke: async (request, signal) => {
      signal.throwIfAborted();
      const { secret, ...connection } = request.connection;
      const payload = { ...request, connection };
      const guard = secret ? credentialGuard(secret) : undefined;
      if (Buffer.byteLength(JSON.stringify(payload)) > config.provider.maxRequestBytes ||
          (guard && (guard.contains(payload) || request.messages.some(message => guard.message(message) || guard.document(message.content)))))
        throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid model request');
      const result = await providerResult(() => adapter.invoke(request, signal));
      signal.throwIfAborted();
      const { content, requestedModel, actualModel, actualProvider, finishReason, usage } = result;
      if (typeof content !== 'string' || typeof requestedModel !== 'string' ||
          Buffer.byteLength(JSON.stringify(result)) > config.provider.maxResponseBytes ||
          [content, requestedModel, actualModel, actualProvider, finishReason].some(value =>
            value !== undefined && (typeof value !== 'string' || guard?.contains(value) || guard?.document(value))))
        throw new GenerationError('GENERATION_OUTPUT_PARSE_FAILED', 'Invalid model response');
      const metrics = usage && Object.fromEntries(['inputTokens', 'outputTokens', 'totalTokens', 'cost'].flatMap(key => {
        const value = Reflect.get(usage, key);
        return typeof value === 'number' && Number.isFinite(value) ? [[key, value]] : [];
      }));
      if (guard?.contains(JSON.stringify(metrics ?? {}))) throw new GenerationError('GENERATION_OUTPUT_PARSE_FAILED', 'Invalid metrics');
      return { content, requestedModel, actualModel, actualProvider, finishReason, usage: metrics };
    },
  };
}

export function portalGenerationModels(owner: Owner, data: Data, environment: Readonly<NodeJS.ProcessEnv>,
  provide: (id: string, config: GenerationConfig) => GenerationProviderAdapter = client) {
  const config = owner.config.generation;
  const cooldown = cooldowns.get(owner) ?? new Map<string, number>();
  cooldowns.set(owner, cooldown);
  const list = () => ['bedrock', 'fake', 'openrouter'].filter(id => config.adapters.includes(id));
  return (brandId: string, signal?: AbortSignal, request?: unknown) => {
    if (!brandId || brandId.includes(':')) incompatible();
    const read = (ref: string) => {
      const [scheme, name, key, ...extra] = ref.split(':');
      if (scheme === 'env' && name && key === undefined && Object.hasOwn(environment, name)) return environment[name];
      if (scheme === 'appconfig' && name === brandId && key && !extra.length && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key))
        return data.reference.appConfigs.get().getGenerationProviderKey(brandId, key);
      return undefined;
    };
    return new GenerationModels({
      brandId, signal, cooldown, config: () => config,
      models: () => getGenerationModelRepository(owner),
      profiles: () => getGenerationProfileRepository(owner),
      retain: action => {
        const work = runAcceptedPersistenceWork(owner, action);
        if (request) trackHttpRequestWork(request, work);
        return work;
      },
      writeKey: (brand, key, value) => {
        if (brand !== brandId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) incompatible();
        return data.reference.appConfigs.get().setGenerationProviderKey(brandId, key, value);
      },
      resolver: () => ({
        schemes: () => ['appconfig', 'env'],
        status: async ref => ({ configured: !!read(ref), scheme: ref.split(':')[0] }),
        resolve: async ref => {
          const value = read(ref);
          if (!value || typeof value !== 'string') throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Credential unavailable');
          return value;
        },
      }),
      registry: () => ({
        list, get: id => {
          if (!list().includes(id)) incompatible();
          const adapter = provide(id, config);
          if (adapter.adapterId !== id) incompatible();
          return guarded(adapter, config);
        },
      }),
      validateLive: ({ adapterId, authStrategy, endpoint, secretRef, nonSecretHeaders, timeoutMs }, supplied) => {
        if (!list().includes(adapterId) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647 ||
            !validConnectionHeaders(nonSecretHeaders)) incompatible();
        if (adapterId === 'fake' && authStrategy === 'none' && !secretRef &&
            (endpoint === '' || endpoint === 'https://fake.invalid/v1')) return;
        const bearer = authStrategy === 'bearer' && (secretRef || supplied);
        if (adapterId === 'openrouter' && bearer && endpoint === 'https://openrouter.ai/api/v1' &&
            config.outbound.allowedHosts.includes('openrouter.ai')) return;
        if (adapterId === 'bedrock' && (bearer || (authStrategy === 'aws-default-chain' && !secretRef)) &&
            BEDROCK_REGIONS.some(region => {
              const host = 'bedrock-runtime.' + region + '.amazonaws.com';
              return endpoint === 'https://' + host && config.outbound.allowedHosts.includes(host);
            })) return;
        incompatible();
      },
    });
  };
}
