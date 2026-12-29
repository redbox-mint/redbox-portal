import { firstValueFrom } from 'rxjs';
import type { GenerationConfig } from '../../config/generationDefaults';
import { GenerationError, type GenerationProviderAdapter } from '../../model/generation';
import type { GenerationModelConnectionAttributes } from '../../model/generation/GenerationModels';
import type { GenerationProfileVersionAttributes } from '../../model/generation/GenerationProfiles';
import type { GenerationRunAttributes } from '../../model/generation/GenerationRuns';
import { getGenerationRunRepository } from '../../persistence/generation-run/runtime';
import { getGenerationProfileRepository } from '../../persistence/generation-profile/runtime';
import { getGenerationModelRepository } from '../../persistence/generation-model/runtime';
import { getKnowledgeRepository } from '../../persistence/knowledge/runtime';
import type { PersistenceOwner } from '../../persistence/owner';
import { runAcceptedPersistenceWork } from '../../persistence/runtime';
import { GenerationCrypto } from '../../services/generation/Crypto';
import { GenerationPrompt } from '../../services/generation/Prompt';
import { GenerationSchema } from '../../services/generation/Schema';
import { retrieve } from '../../services/generation/retrieve';
import { BedrockGenerationProviderClient } from '../../services/generation/providers/BedrockGenerationProviderClient';
import { OpenRouterGenerationProviderClient } from '../../services/generation/providers/OpenRouterGenerationProviderClient';
import { FakeGenerationProvider } from '../../services/generation/providers/FakeGenerationProvider';
import { executeQueuedRun, type QueueJob } from '../../services/generation/worker';
import type { portalDataPlan } from './data';

type Data = Pick<ReturnType<typeof portalDataPlan>, 'users' | 'reference' | 'records'>;
type Owner = PersistenceOwner & { config: { generation: GenerationConfig } };

function deny(): never {
  throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation authorization changed');
}

async function authorize(owner: Owner, data: Data, run: GenerationRunAttributes, profile: GenerationProfileVersionAttributes) {
  const brand = data.reference.branding.get().getBrandById(run.brandId);
  if (!brand?.name || String(brand.id) !== run.brandId) deny();
  const users = data.users.get();
  const account = await firstValueFrom(users.getUserWithId(run.initiatedByUserId));
  if (!account || String(account.id) !== run.initiatedByUserId || account.loginDisabled || account.effectiveLoginDisabled) deny();
  const user = await firstValueFrom(users.getEffectiveUser(account));
  if (!user || !user.id || String(user.id) !== String(account.linkedPrimaryUserId || account.id) ||
      typeof user.username !== 'string' || !user.username.trim() || user.loginDisabled || user.effectiveLoginDisabled || user.accountLinkState === 'linked-alias' ||
      !Array.isArray(user.roles)) deny();
  const roles = user.roles.filter(role => role?.id && typeof role.name === 'string' &&
    String(role.branding?.id ?? role.branding) === run.brandId);
  const grants = new Set(roles.map(role => role.name));
  const binding = await getGenerationProfileRepository(owner).binding(run.brandId, run.bindingId);
  if (!binding?.enabled || binding.brandId !== run.brandId || binding.id !== run.bindingId ||
      binding.profileId !== profile.profileId || profile.brandId !== run.brandId || profile.id !== run.profileVersionId ||
      profile.status !== 'published' || profile.definition.modelDeploymentId !== run.modelDeploymentId ||
      JSON.stringify(profile.definition.knowledgeCollectionVersionIds) !== JSON.stringify(run.knowledgeCollectionVersionIds) ||
      binding.targetRecordType !== run.targetDescriptor.recordType || !binding.allowedRoles.some(role => grants.has(role))) deny();
  // Publication advances the parent pointer without retiring this immutable version.
  const currentProfile = await getGenerationProfileRepository(owner).profile(run.brandId, binding.profileId);
  if (!currentProfile?.enabled || currentProfile.brandId !== run.brandId ||
      currentProfile.id !== profile.profileId) deny();
  const type = await firstValueFrom(data.reference.types.get().get(brand, binding.targetRecordType));
  if (!type || !('id' in type) || typeof type.id !== 'string' || !type.id) deny();
  const start = await firstValueFrom(data.reference.workflows.get().getFirst({ id: type.id }));
  const config = start?.config as { workflow?: { stage?: string }; authorization?: { editRoles?: unknown } } | undefined;
  if (!start?.starting || config?.workflow?.stage !== binding.targetStartingWorkflowStage ||
      !Array.isArray(config?.authorization?.editRoles) || !config.authorization.editRoles.some(role => grants.has(role))) deny();
  if (!run.sourceRefs.length) {
    if (!profile.definition.documentSources || profile.definition.sourceSlots.some(slot => slot.required !== false)) deny();
    return;
  }
  if (profile.definition.sourceSlots.some(slot =>
    slot.required !== false && !run.sourceRefs.some(source => source.slotId === slot.id))) deny();
  const records = data.records.get();
  for (const source of run.sourceRefs) {
    if (!source.oid || binding.sourceRelationship?.sourceSlotId !== source.slotId ||
        !profile.definition.sourceSlots.some(slot => slot.id === source.slotId && slot.recordType === source.recordType)) deny();
    const record = await records.getMeta(source.oid);
    const meta = record?.metaMetadata;
    const stage = String(record?.workflow?.stage ?? (meta && Reflect.get(meta, 'workflowStage')) ?? '');
    const actor = { ...user, roles };
    if (!record || String(meta?.brandId) !== run.brandId || binding.sourceRecordType !== source.recordType ||
        meta?.type !== source.recordType || (binding.sourceWorkflowStages?.length && !binding.sourceWorkflowStages.includes(stage)) ||
        !records.hasViewAccess(brand, actor, roles, record) ||
        (binding.sourceModes?.length && !binding.sourceModes.includes('view') &&
          (!binding.sourceModes.includes('edit') || !records.hasEditAccess(brand, actor, roles, record)))) deny();
  }
}

function selectProvider(config: GenerationConfig, connection: GenerationModelConnectionAttributes): GenerationProviderAdapter {
  const { adapterId, endpoint, authStrategy, secretRef, timeoutMs } = connection;
  const invalid = (): never => { throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Invalid generation connection'); };
  if (!connection.enabled || connection.deletionClaim || !config.adapters.includes(adapterId) || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > 2147483647 || Object.entries(connection.nonSecretHeaders ?? {}).some(([name, value]) =>
        /authorization|cookie|host|token|key|secret|password/i.test(name) || /[\r\n]/.test(value))) invalid();
  if (adapterId === 'fake' && authStrategy === 'none' && !secretRef) return new FakeGenerationProvider();
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
      !config.outbound.allowedHosts.includes(url.hostname)) invalid();
  const bearer = authStrategy === 'bearer' && !!secretRef;
  if (adapterId === 'openrouter' && bearer) return new OpenRouterGenerationProviderClient(() => config.provider);
  if (adapterId === 'bedrock' && (bearer || (authStrategy === 'aws-default-chain' && !secretRef)))
    return new BedrockGenerationProviderClient(() => config.provider, () => undefined);
  return invalid();
}

export function portalGenerationWorker(owner: Owner, data: Data, environment: Readonly<NodeJS.ProcessEnv>) {
  const config = owner.config.generation;
  return {
    'generationworkerservice.executeQueuedRun': async (delivery: { attrs?: { data?: unknown }; data?: unknown }) => {
      try {
        await runAcceptedPersistenceWork(owner, async () => {
          const payload = delivery?.attrs?.data ?? delivery?.data;
          if (!payload || typeof payload !== 'object') return;
          const { brandId, runId, attemptCount } = payload as NonNullable<QueueJob['data']>;
          if (!brandId || typeof brandId !== 'string' || !runId || typeof runId !== 'string' ||
              (attemptCount !== undefined && !Number.isSafeInteger(attemptCount))) return;
          const job = { data: { brandId, runId, attemptCount } };
          const resolve = async (ref: string) => {
            const [scheme, name, key, ...extra] = ref.split(':');
            let value: string | undefined;
            if (scheme.toLowerCase() === 'env' && name && key === undefined && Object.hasOwn(environment, name))
              value = environment[name];
            if (scheme.toLowerCase() === 'appconfig' && name === brandId && key && !extra.length &&
                /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key))
              value = data.reference.appConfigs.get().getGenerationProviderKey(brandId, key);
            if (!value || typeof value !== 'string') throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Generation secret unavailable');
            return value;
          };
          await executeQueuedRun(job, {
            config, enabled: config.enabled,
            runs: () => getGenerationRunRepository(owner),
            profiles: () => getGenerationProfileRepository(owner),
            models: () => getGenerationModelRepository(owner),
            authorize: (run, profile) => authorize(owner, data, run, profile),
            crypto: () => new GenerationCrypto(() => config.artifacts, () => ({ resolve })),
            knowledge: () => ({ retrieve: (...args) => retrieve(() => getKnowledgeRepository(owner), ...args, new Date(), config.context.maxChunkBytes) }),
            schema: () => new GenerationSchema(() => config.provider.maxResponseBytes),
            prompt: () => new GenerationPrompt((id, key) => {
              const brand = data.reference.branding.get().getBrandById(id);
              if (!brand || String(brand.id) !== brandId) deny();
              return String(data.reference.translation.get().t(key, undefined, 'en', brand.name));
            }),
            provider: (connection, deployment, run) => {
              if (deployment.id !== run.modelDeploymentId || deployment.brandId !== brandId || deployment.status !== 'published' || connection.id !== deployment.connectionId) deny();
              if (connection.brandId !== brandId || (connection.secretRef?.toLowerCase().startsWith('appconfig:') &&
                  connection.secretRef !== 'appconfig:' + brandId + ':' + connection.key)) deny();
              return selectProvider(config, connection);
            },
            resolve,
          });
        });
      } catch {
        throw new Error('Generation delivery failed');
      }
    },
  };
}
