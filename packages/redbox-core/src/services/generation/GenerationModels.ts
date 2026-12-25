import { credentialGuard } from './credentialGuard';
import { randomUUID } from 'node:crypto';
import { canonicalHash, GenerationDeploymentConfig, GenerationError, GenerationProviderAdapter, asGenerationError } from '../../model/generation';
import type { GenerationModelConnectionAttributes, GenerationModelDeploymentAttributes, NewConnection, NewDeployment } from '../../model/generation/GenerationModels';
import {
  BEDROCK_REGIONS, connectionDraftSchema, createModelSchema, modelDraftSchema, parseAdminInput,
  sdkParameters, sensitiveHeaderName, validConnectionHeaders, testConnectionSchema, tryPromptSchema, updateModelSchema, validateModelDraft,
} from './model-admin-validation';

export interface RegistryLike { get(id: string): GenerationProviderAdapter; list(): string[]; }
export interface SecretResolverLike { schemes(): string[]; resolve(secretRef: string): Promise<string>; status(secretRef: string): Promise<{ configured: boolean; scheme: string }>; }

type PublicConnectionFields = Pick<NewConnection, 'name' | 'key' | 'secretRef' | 'nonSecretHeaders' | 'endpoint'>;

interface ModelInputs {
  config(): import('../../config/generationDefaults').GenerationConfig;
  models(): import('../../persistence/generation-model/GenerationModelRepository').GenerationModelRepository;
  profiles(): import('../../persistence/generation-profile/GenerationProfileRepository').GenerationProfileRepository;
  registry(full?: boolean): RegistryLike;
  resolver(full?: boolean): SecretResolverLike;
  writeKey(brand: string, key: string, value: string): Promise<void>;
  cooldown: Map<string, number>;
  retain<T>(action: () => Promise<T>): Promise<T>;
  signal?: AbortSignal;
  brandId?: string;
  validateLive?(connection: Pick<GenerationModelConnectionAttributes, 'adapterId' | 'endpoint' | 'timeoutMs' | 'authStrategy' | 'secretRef' | 'nonSecretHeaders'>, supplied?: boolean): void;
}

export class GenerationModels {
  constructor(private readonly input: ModelInputs) {}

  private scope(brandId: string) {
    if (this.input.brandId !== undefined && (!brandId || this.input.brandId !== brandId))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid model scope');
  }

  private checkOwner(connection: Pick<GenerationModelConnectionAttributes, 'key' | 'brandId' | 'secretRef'>, brandId: string) {
    if (connection.brandId !== brandId || (this.input.brandId && this.input.brandId !== brandId) ||
        (connection.secretRef?.toLowerCase().startsWith('appconfig:') &&
          connection.secretRef !== 'appconfig:' + brandId + ':' + connection.key))
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid credential owner');
  }

  public async seedConnection(brandId: string, input: Omit<NewConnection, 'brandId'>) {
    this.scope(brandId);
    this.checkOwner({ ...input, brandId }, brandId);
    const fields = { ...input, endpoint: input.endpoint ?? '', timeoutMs: input.timeoutMs ?? this.input.config().provider.timeoutMs };
    if (!this.input.validateLive || fields.timeoutMs > this.input.config().provider.timeoutMs)
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid bootstrap provider');
    this.input.validateLive(fields);
    if (fields.secretRef) {
      // A new connection cannot claim a stored administrator credential.
      if (!/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(fields.secretRef))
        throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid bootstrap credential reference');
      const secret = await this.resolver().resolve(fields.secretRef);
      if (!secret || credentialGuard(secret).contains(fields))
        throw new GenerationError('GENERATION_REQUEST_INVALID', 'Unsafe bootstrap settings');
      this.rejectEcho(fields, secret);
    }
    return this.createConnection(brandId, fields);
  }

  public async createConnection(
    brandId: string,
    input: Omit<NewConnection, 'brandId'>,
  ): Promise<GenerationModelConnectionAttributes> {
    this.scope(brandId);
    this.checkOwner({ ...input, brandId }, brandId);
    return this.input.models().createConnection({ ...input, brandId });
  }

  private rejectEcho(fields: PublicConnectionFields, secret: string) {
    if (!secret) return;
    const guard = credentialGuard(secret);
    const values = [fields.key, fields.name, fields.name.toLowerCase(), fields.secretRef, fields.endpoint,
      ...Object.entries(fields.nonSecretHeaders ?? {}).flat()];
    if (guard.contains(values) || values.some(value => typeof value === 'string' && guard.document(value)))
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Unsafe connection settings');
  }

  private async checkStoredCredential(fields: PublicConnectionFields,
    ref: string, resolver: SecretResolverLike) {
    let secret: string;
    try {
      if (!(await resolver.status(ref)).configured) return false;
      secret = await resolver.resolve(ref);
      if (!secret) throw new Error();
    } catch {
      throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Credential unavailable');
    }
    this.rejectEcho(fields, secret);
    return true;
  }

  public async safeConnection(connection: GenerationModelConnectionAttributes): Promise<Record<string, unknown>> {
    this.checkOwner(connection, connection.brandId);
    if (this.input.brandId && connection.secretRef?.startsWith('appconfig:')) {
      const stored = await this.connection(connection.brandId, connection.id);
      if (stored.key !== connection.key || stored.secretRef !== connection.secretRef || stored.adapterId !== connection.adapterId)
        throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    }
    const resolver = this.input.resolver();
    const secretConfigured = connection.secretRef
      ? await this.checkStoredCredential(connection, connection.secretRef, resolver) : false;
    return {
      id: connection.id, key: connection.key, name: connection.name, adapterId: connection.adapterId,
      enabled: connection.enabled, endpoint: connection.endpoint, authStrategy: connection.authStrategy,
      secretRef: connection.secretRef, secretConfigured,
      region: connection.adapterId === 'bedrock' ? /^https:\/\/bedrock-runtime\.([a-z0-9-]+)\.amazonaws\.com/.exec(connection.endpoint)?.[1] : undefined,
      nonSecretHeaders: Object.fromEntries(Object.entries(connection.nonSecretHeaders ?? {})
        .filter(([name]) => !sensitiveHeaderName.test(name))),
      timeoutMs: connection.timeoutMs, lastHealthStatus: connection.lastHealthStatus,
      lastHealthCheckedAt: connection.lastHealthCheckedAt,
    };
  }

  public async createDeployment(
    brandId: string,
    input: Omit<NewDeployment, 'brandId'>,
  ): Promise<GenerationModelDeploymentAttributes> {
    this.scope(brandId);
    const connection = await this.input.models().connection(brandId, input.connectionId);
    if (!connection || connection.deletionClaim) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation model connection was not found');
    this.checkOwner(connection, brandId);
    const created = await this.input.models().createDeployment({ ...input, brandId });
    try { await this.requireAttachableConnection(brandId, input.connectionId); }
    catch (error) { await this.input.models().undoCreation(created); throw error; }
    return created;
  }

  private async requireAttachableConnection(brandId: string, id: string): Promise<void> {
    const connection = await this.input.models().connection(brandId, id);
    if (!connection || connection.id !== id || connection.deletionClaim) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    this.checkOwner(connection, brandId);
  }

  public async testDeployment(brandId: string, deploymentId: string): Promise<Record<string, unknown>> {
    this.scope(brandId);
    const deployment = await this.input.models().deployment(brandId, deploymentId);
    if (!deployment) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation deployment was not found');
    const connection = await this.input.models().connection(brandId, deployment.connectionId, true);
    if (!connection) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation connection was not found');
    this.checkOwner(connection, brandId);
    if (this.input.validateLive) {
      if (!connection.enabled || connection.deletionClaim || deployment.brandId !== brandId || deployment.id !== deploymentId ||
          connection.id !== deployment.connectionId) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Invalid model');
      this.input.validateLive(connection);
    }
    const registry = this.input.registry();
    const resolver = this.input.resolver();
    const adapter = registry.get(connection.adapterId);
    const config: GenerationDeploymentConfig = {
      modelId: deployment.modelId, parameters: deployment.parameters ?? undefined, routingPolicy: deployment.routingPolicy ?? undefined,
      requiredCapabilities: deployment.requiredCapabilities,
    };
    const health = await this.bounded(connection.timeoutMs, async signal => {
      const secret = connection.secretRef ? await resolver.resolve(connection.secretRef) : undefined;
      signal.throwIfAborted();
      return adapter.healthCheck({
        endpoint: connection.endpoint, secret,
        timeoutMs: Math.min(connection.timeoutMs, this.input.config().provider.timeoutMs),
        nonSecretHeaders: connection.nonSecretHeaders ?? undefined,
      }, config);
    });
    const required = deployment.requiredCapabilities ?? {};
    if (!health.ok || Object.entries(required).some(([key, needed]) => needed && !health.capabilities[key as keyof typeof health.capabilities])) {
      throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation deployment does not provide required capabilities');
    }
    return { ok: health.ok, capabilities: this.safeCapabilities(health.capabilities), checkedAt: health.checkedAt };
  }

  public async publishDeployment(brandId: string, deploymentId: string, actorId: string, expectedContentHash?: string): Promise<GenerationModelDeploymentAttributes> {
    this.scope(brandId);
    const draft = await this.deployment(brandId, deploymentId);
    if (draft.status !== 'draft') throw new GenerationError('GENERATION_INVALID_STATE', 'Only drafts may be published');
    if (expectedContentHash && draft.contentHash !== expectedContentHash) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model draft changed');
    const capabilitySnapshot = await this.testDeployment(brandId, deploymentId);
    const updated = await this.input.models().publish(draft, capabilitySnapshot, actorId);
    if (!updated) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model draft changed');
    return updated;
  }


  private registry(): RegistryLike {
    return this.input.registry(true);
  }
  private resolver(): SecretResolverLike {
    return this.input.resolver(true);
  }
  private requireEnabled(): void {
    if (!this.input.config().enabled) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Drafting is disabled');
  }
  private takeCooldown(brandId: string, actorId: string): void {
    this.requireEnabled();
    const now = Date.now();
    for (const [key, until] of this.input.cooldown) if (until <= now) this.input.cooldown.delete(key);
    const key = JSON.stringify([brandId, actorId]);
    if (this.input.cooldown.has(key)) throw new GenerationError('GENERATION_RATE_LIMITED', 'Please wait before testing again', true);
    this.input.cooldown.set(key, now + 5000);
  }
  private async bounded<T>(timeoutMs: number, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.input.retain(async () => {
          const signal = this.input.signal ? AbortSignal.any([controller.signal, this.input.signal]) : controller.signal;
          signal.throwIfAborted();
          return action(signal);
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new GenerationError('GENERATION_PROVIDER_TIMEOUT', 'Provider time limit exceeded', true));
          }, Math.min(timeoutMs, this.input.config().provider.timeoutMs));
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  private checkOutbound(adapterId: string, endpoint: string): void {
    if (adapterId !== 'fake' && !this.input.config().outbound.allowedHosts.includes(new URL(endpoint).hostname)) {
      throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Provider host is not allowed by the server');
    }
  }
  private async connection(brandId: string, id: string): Promise<GenerationModelConnectionAttributes> {
    const value = await this.input.models().connection(brandId, id);
    if (!value) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Connection not found');
    this.checkOwner(value, brandId);
    if (value.id !== id) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Connection not found');
    return value;
  }
  private async deployment(brandId: string, id: string): Promise<GenerationModelDeploymentAttributes> {
    const value = await this.input.models().deployment(brandId, id);
    if (!value || value.brandId !== brandId || value.id !== id) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Model version not found');
    return value;
  }
  private async validatedConnection(input: unknown, saved?: GenerationModelConnectionAttributes) {
    const draft = parseAdminInput(connectionDraftSchema, input);
    if (!this.registry().list().filter(id => this.input.config().adapters.includes(id)).includes(draft.adapterId) ||
        draft.timeoutMs > this.input.config().provider.timeoutMs ||
        (saved && (saved.key !== draft.key || saved.adapterId !== draft.adapterId))) {
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid connection configuration');
    }
    const headers = draft.nonSecretHeaders ?? {};
    if (!validConnectionHeaders(headers)) {
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Unsafe connection headers');
    }
    let secretRef = draft.secretRef ?? saved?.secretRef ?? '';
    let endpoint = '';
    if (draft.adapterId === 'openrouter') {
      if (draft.authStrategy !== 'bearer' || draft.region) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid OpenRouter credentials');
      endpoint = 'https://openrouter.ai/api/v1';
    } else if (draft.adapterId === 'bedrock') {
      if (!draft.region || !['bearer', 'aws-default-chain'].includes(draft.authStrategy)) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid Bedrock region or credentials');
      }
      endpoint = `https://bedrock-runtime.${draft.region}.amazonaws.com`;
      if (draft.authStrategy === 'aws-default-chain') secretRef = '';
    } else if (draft.adapterId === 'fake') {
      if (draft.authStrategy !== 'none' || draft.region || draft.secretRef) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Fake connections have no credentials');
      secretRef = '';
    } else {
      // Additional installed adapters require an explicit safe admin configuration contract.
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Unsupported admin connection adapter');
    }
    if (draft.apiKey && draft.authStrategy !== 'bearer') throw new GenerationError('GENERATION_REQUEST_INVALID', 'API key is not used by this provider');
    if (draft.authStrategy === 'bearer' && !draft.apiKey) {
      const separator = secretRef.indexOf(':');
      if (separator < 1 || !secretRef.slice(separator + 1).trim() ||
          !this.resolver().schemes().includes(secretRef.slice(0, separator))) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', 'Use an installed secret resolver reference');
      }
    }
    if (secretRef.toLowerCase().startsWith('appconfig:') && secretRef !== saved?.secretRef) {
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Stored credentials belong to their provider');
    }
    return { key: draft.key, name: draft.name, nameLower: draft.name.toLowerCase(), adapterId: draft.adapterId,
      enabled: draft.enabled, endpoint, authStrategy: draft.authStrategy, secretRef,
      nonSecretHeaders: headers, timeoutMs: draft.timeoutMs };
  }

  public async saveAdminConnection(brandId: string, input: unknown, actorId: string, connectionId?: string) {
    this.scope(brandId);
    const saved = connectionId ? await this.connection(brandId, connectionId) : undefined;
    if (saved?.deletionClaim) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    const fields = await this.validatedConnection(input, saved);
    const { apiKey } = parseAdminInput(connectionDraftSchema, input);
    // Validate both the outgoing and incoming credentials before even reserving a row.
    if (apiKey) this.rejectEcho(fields, apiKey);
    const refs = new Set([saved?.secretRef, apiKey ? undefined : fields.secretRef]);
    for (const ref of refs) if (ref) await this.checkStoredCredential(fields, ref, this.resolver());
    const clear = saved?.secretRef?.startsWith('appconfig:') && fields.authStrategy !== 'bearer';
    if (!apiKey && !clear) {
      const value = saved
        ? await this.input.models().saveConnection(saved, fields, actorId)
        : await this.createConnection(brandId, { ...fields, createdBy: actorId, updatedBy: actorId });
      if (!value) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
      return this.safeConnection(value);
    }

    // The provider row owns the AppConfig key across workers. Insert new
    // reservations already claimed so even a disabled row cannot be replaced.
    const claim = 'credential:' + randomUUID();
    const owner = saved
      ? await this.input.models().claimConnection(saved, claim)
      : await this.input.models().createConnection({
        ...fields, brandId, enabled: false, secretRef: '', createdBy: actorId, updatedBy: actorId,
      }, claim);
    if (!owner) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    this.checkOwner(owner, brandId);
    if (owner.key !== fields.key || (saved && owner.id !== saved.id) ||
        (this.input.brandId && (owner.deletionClaim !== claim || owner.adapterId !== fields.adapterId)))
      throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    try {
      await this.writeProviderKey(owner, apiKey ?? '');
    } catch (error) {
      // Only a new, still-owned reservation can be compensated. A failed
      // rotation or clear has an unknown outcome and needs operator recovery.
      if (!saved) {
        const current = await this.input.models().connection(brandId, owner.id);
        if (current?.deletionClaim !== claim || current.updatedAt !== owner.updatedAt)
          throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
        this.checkOwner(current, brandId);
        if (current.id !== owner.id || current.key !== owner.key)
          throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
        await this.writeProviderKey(owner, '');
        if (!await this.input.models().cancelReservation(owner, claim))
          throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
      }
      throw error;
    }
    // Never clear on an ambiguous save acknowledgement. The owner may have
    // committed and another worker may already have acquired this key.
    if (apiKey) fields.secretRef = `appconfig:${brandId}:${owner.key}`;
    const value = await this.input.models().saveConnection(owner, fields, actorId, claim);
    if (!value) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    return this.safeConnection(value);
  }

  private async writeProviderKey(owner: GenerationModelConnectionAttributes, value: string): Promise<void> {
    try {
      this.checkOwner(owner, owner.brandId);
      await this.input.writeKey(owner.brandId, owner.key, value);
    } catch {
      throw new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Provider credential write failed');
    }
  }

  public async testConnectionDraft(brandId: string, actorId: string, input: unknown) {
    this.scope(brandId);
    const body = parseAdminInput(testConnectionSchema, input);
    const saved = body.connectionId ? await this.connection(brandId, body.connectionId) : undefined;
    const draft = await this.validatedConnection(body.connection, saved);
    this.takeCooldown(brandId, actorId);
    const { apiKey } = body.connection;
    if (saved?.deletionClaim) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    const start = Date.now();
    let secretConfigured = !!apiKey;
    let errorCode: string | undefined;
    try {
      this.input.validateLive?.(draft, !!apiKey);
      await this.bounded(draft.timeoutMs, async signal => {
        const secret = apiKey || (draft.secretRef ? await this.resolver().resolve(draft.secretRef) : undefined);
        secretConfigured = !!secret;
        if (draft.authStrategy === 'bearer' && !secret) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'API key missing');
        const versions = saved ? await this.input.models().deployments(brandId, { connectionId: saved.id }) : [];
        const modelId = versions.sort((a, b) => b.version - a.version)[0]?.modelId
          ?? ({ bedrock: 'amazon.nova-micro-v1:0', openrouter: 'openai/gpt-4.1-mini', fake: 'demo' }[draft.adapterId]!);
        this.checkOutbound(draft.adapterId, draft.endpoint);
        await this.registry().get(draft.adapterId).invoke({
          connection: { endpoint: draft.endpoint, timeoutMs: draft.timeoutMs, nonSecretHeaders: draft.nonSecretHeaders, secret },
          deployment: { modelId, parameters: { maxOutputTokens: 1,
            ...(draft.adapterId === 'fake' ? { fixtureResponse: 'OK' } : {}) } },
          messages: [{ role: 'user', content: 'Say OK.' }], correlationId: randomUUID(),
        }, signal);
      });
    } catch (error) { errorCode = asGenerationError(error).code; }
    const result = { ok: !errorCode, secretConfigured, checkedAt: new Date().toISOString(),
      latencyMs: Date.now() - start, errorCode, capabilities: {} };
    // Compare all editable fields and guard the write against an edit during the test.
    if (saved && !apiKey && canonicalHash(this.connectionContent(saved)) === canonicalHash(this.connectionContent(draft))) {
      await this.input.models().recordHealth(saved, result.ok ? 'healthy' : 'unhealthy', result.checkedAt);
    }
    return result;
  }
  private safeCapabilities(value: object): Record<string, boolean> {
    return Object.fromEntries(['structuredOutput', 'nonStreaming', 'textInput', 'seed', 'zeroDataRetention']
      .flatMap(key => typeof Reflect.get(value, key) === 'boolean' ? [[key, Reflect.get(value, key)]] : []));
  }
  private connectionContent(value: Partial<GenerationModelConnectionAttributes>) {
    return { key: value.key, name: value.name, adapterId: value.adapterId, enabled: value.enabled,
      endpoint: value.endpoint ?? '', authStrategy: value.authStrategy, secretRef: value.secretRef ?? '',
      nonSecretHeaders: value.nonSecretHeaders ?? {}, timeoutMs: value.timeoutMs };
  }

  private async draft(brandId: string, input: unknown) {
    const fields = parseAdminInput(modelDraftSchema, input);
    const connection = await this.connection(brandId, fields.connectionId);
    if (this.input.validateLive) {
      if (!this.registry().list().includes(connection.adapterId))
        throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Adapter not available');
    } else this.registry().get(connection.adapterId);
    return validateModelDraft(fields, connection.adapterId);
  }
  public async createModel(brandId: string, input: unknown, actorId: string) {
    this.scope(brandId);
    const { key, ...inputDraft } = parseAdminInput(createModelSchema, input);
    const draft = await this.draft(brandId, inputDraft);
    if ((await this.input.models().deployments(brandId, { key })).length) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Model key already exists');
    }
    return this.createDeployment(brandId, { ...draft, key, version: 1, status: 'draft', createdBy: actorId,
      requiredCapabilities: { structuredOutput: true, nonStreaming: true, textInput: true } });
  }
  public async newDeploymentVersion(brandId: string, id: string, actorId: string) {
    this.scope(brandId);
    const source = await this.deployment(brandId, id);
    const versions = await this.input.models().deployments(brandId, { key: source.key });
    const draft = await this.draft(brandId, { name: source.name, connectionId: source.connectionId, modelId: source.modelId,
      parameters: sdkParameters(source.parameters ?? undefined), routingPolicy: source.routingPolicy ?? {} });
    return this.createDeployment(brandId, { ...draft, key: source.key,
      version: Math.max(...versions.map(value => value.version)) + 1,
      status: 'draft', createdBy: actorId, requiredCapabilities: source.requiredCapabilities });
  }
  public async updateDeploymentDraft(brandId: string, id: string, input: unknown) {
    this.scope(brandId);
    const { expectedContentHash, ...fields } = parseAdminInput(updateModelSchema, input);
    const saved = await this.deployment(brandId, id);
    if (saved.status !== 'draft') throw new GenerationError('GENERATION_INVALID_STATE', 'Only drafts can be edited');
    if (saved.contentHash !== expectedContentHash) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model draft changed');
    const draft = await this.draft(brandId, fields);
    // fixtureResponse is existing fake-adapter data, not an editor setting.
    if (saved.parameters && Object.hasOwn(saved.parameters, 'fixtureResponse') &&
        !Object.hasOwn(draft.parameters ?? {}, 'fixtureResponse')) {
      const connection = await this.connection(brandId, draft.connectionId);
      if (connection.adapterId === 'fake') {
        draft.parameters = { ...draft.parameters, fixtureResponse: saved.parameters.fixtureResponse };
      }
    }
    const updated = await this.input.models().editDraft(saved, { ...draft, parameters: draft.parameters ?? {}, routingPolicy: draft.routingPolicy ?? {} });
    if (!updated) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model draft changed');
    try { await this.requireAttachableConnection(brandId, draft.connectionId); }
    catch (error) {
      await this.input.models().editDraft(updated, saved);
      throw error;
    }
    return updated;
  }
  public async retireDeployment(brandId: string, id: string) {
    this.scope(brandId);
    const saved = await this.deployment(brandId, id);
    if (saved.status !== 'published') throw new GenerationError('GENERATION_INVALID_STATE', 'Only published versions may be retired');
    const claimed = await this.input.models().claimDeployment(saved);
    if (!claimed) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
    try {
      if (await this.input.profiles().usesPublishedModel(brandId, id))
        throw new GenerationError('GENERATION_INVALID_STATE', 'A published profile uses this model version');
      const updated = await this.input.models().releaseDeployment(claimed, 'retired');
      if (!updated) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
      return updated;
    } catch (error) {
      await this.input.models().releaseDeployment(claimed, saved.status);
      throw error;
    }
  }
  public async deleteConnection(brandId: string, id: string) {
    this.scope(brandId);
    const saved = await this.connection(brandId, id);
    const claim = randomUUID();
    const claimed = await this.input.models().claimConnection(saved, claim);
    if (!claimed) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    this.checkOwner(claimed, brandId);
    if (claimed.id !== saved.id || claimed.key !== saved.key ||
        (this.input.brandId && (claimed.deletionClaim !== claim || claimed.adapterId !== saved.adapterId)))
      throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
    let clearing = false;
    try {
      const versions = await this.input.models().deployments(brandId, { connectionId: claimed.id });
      const uses = [...new Map(versions.map(v => [v.key, { key: v.key, name: v.name }])).values()];
      if (uses.length) return { deleted: false, uses };
      clearing = true;
      await this.writeProviderKey(claimed, '');
      if (!await this.input.models().deleteConnection(claimed, claim)) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Provider changed concurrently');
      return { deleted: true, uses: [] };
    } finally {
      // Once clearing starts, only successful deletion releases the key.
      if (!clearing) await this.input.models().releaseConnection(claimed, claim);
    }
  }
  private async profileUses(brandId: string, ids: string[]) {
    const used = new Set(await this.input.profiles().referencingModels(brandId, ids));
    const profiles = await this.input.profiles().profiles(brandId);
    return profiles.filter(p => used.has(p.id)).map(p => ({ key: p.key, name: p.name }));
  }
  public async discardDeployment(brandId: string, id: string) {
    this.scope(brandId);
    const saved = await this.deployment(brandId, id);
    if (saved.status !== 'draft') throw new GenerationError('GENERATION_INVALID_STATE', 'Only drafts can be discarded');
    return this.deleteDeployments(brandId, [saved]);
  }
  public async deleteModel(brandId: string, key: string) {
    this.scope(brandId);
    const versions = await this.input.models().deployments(brandId, { key });
    if (versions.some(row => row.brandId !== brandId || row.key !== key))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid model scope');
    if (!versions.length) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Model not found');
    return this.deleteDeployments(brandId, versions);
  }
  private async deleteDeployments(brandId: string, versions: GenerationModelDeploymentAttributes[]) {
    const claimed: GenerationModelDeploymentAttributes[] = [];
    try {
      for (const version of versions) {
        const row = version.status === 'deleting' ? null : await this.input.models().claimDeployment(version);
        if (!row) {
          throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
        }
        claimed.push(row);
      }
      const uses = await this.profileUses(brandId, claimed.map(v => v.id));
      if (uses.length) return { deleted: false, uses };
      if (!await this.input.models().deleteClaimed(brandId, claimed)) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
      return { deleted: true, uses: [] };
    } finally {
      for (const [index, row] of claimed.entries()) await this.input.models().releaseDeployment(row, versions[index].status);
    }
  }
  public async adminOverview(brandId: string) {
    this.scope(brandId);
    const connections = await this.input.models().connections(brandId);
    const deployments = await this.input.models().deployments(brandId);
    const profiles = await this.input.profiles().profiles(brandId);
    const profileVersions = await this.input.profiles().versions(brandId);
    if (this.input.brandId && [...deployments, ...profiles, ...profileVersions].some(row => row.brandId !== brandId))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid model scope');
    for (const connection of connections) this.checkOwner(connection, brandId);
    const profileDeploymentIds = new Map(profileVersions.map(version => [version.id, version.definition.modelDeploymentId]));
    const groups = [...new Set(deployments.map(value => value.key))].sort().map(key => {
      const versions = deployments.filter(value => value.key === key).sort((a, b) => b.version - a.version);
      const ids = new Set(versions.map(value => value.id));
      const usageCount = profiles.filter(profile => [profile.latestVersionId, profile.publishedVersionId]
        .some(id => id && ids.has(profileDeploymentIds.get(id) ?? ''))).length;
      const uses = profiles.filter(profile => profileVersions.some(v => v.profileId === profile.id && ids.has(v.definition.modelDeploymentId)))
        .map(p => ({ key: p.key, name: p.name }));
      return { key, name: versions[0].name, uses,
        versions: versions.map(version => ({ ...version, parameters: sdkParameters(version.parameters ?? undefined) })), usageCount };
    });
    const safe = [];
    for (const connection of connections) safe.push(await this.safeConnection(connection));
    return { enabled: this.input.config().enabled,
      adapters: this.registry().list().filter(id => this.input.config().adapters.includes(id)),
      secretSchemes: this.resolver().schemes(), bedrockRegions: [...BEDROCK_REGIONS],
      limits: { provider: { ...this.input.config().provider },
        outbound: { allowedHosts: [...this.input.config().outbound.allowedHosts] }, cooldownMs: 5000, maxPromptChars: 2000 },
      connections: safe, models: groups };
  }
  /** Synthetic profile tests share the same credentials, outbound rules and cooldown as model tests. */
  public async testProfileRequests(brandId: string, actorId: string, deploymentId: string, requests: import('../../model/generation').GenerationProviderRequest[]) {
    this.scope(brandId);
    const deployment = await this.deployment(brandId, deploymentId);
    const connection = await this.connection(brandId, deployment.connectionId);
    if (deployment.status !== 'published' || !connection.enabled || connection.deletionClaim || !requests.length || requests.length > 5) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Published model required');
    this.takeCooldown(brandId, actorId);
    this.input.validateLive?.(connection);
    this.checkOutbound(connection.adapterId, connection.endpoint);
    return this.bounded(connection.timeoutMs, async signal => {
      const secret = connection.secretRef ? await this.resolver().resolve(connection.secretRef) : undefined;
      const results: import('../../model/generation').GenerationProviderResponse[] = [];
      for (const request of requests) {
        if (Buffer.byteLength(JSON.stringify(request)) > this.input.config().provider.maxRequestBytes) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Test request too large');
        const response = await this.registry().get(connection.adapterId).invoke({ ...request, deployment: { ...deployment, parameters: deployment.parameters ?? undefined, routingPolicy: deployment.routingPolicy ?? undefined },
          connection: { endpoint: connection.endpoint, timeoutMs: Math.min(connection.timeoutMs, this.input.config().provider.timeoutMs), secret, nonSecretHeaders: connection.nonSecretHeaders ?? undefined } }, signal);
        if (Buffer.byteLength(response.content) > this.input.config().provider.maxResponseBytes) throw new GenerationError('GENERATION_OUTPUT_PARSE_FAILED', 'Test response too large');
        results.push({ ...response, content: secret ? response.content.split(secret).join('[redacted]') : response.content });
      }
      return results;
    });
  }
  public async tryPrompt(brandId: string, actorId: string, input: unknown) {
    this.scope(brandId);
    const body = parseAdminInput(tryPromptSchema, input);
    const draft = await this.draft(brandId, body.draft);
    const connection = await this.connection(brandId, draft.connectionId);
    if (!connection.enabled || connection.deletionClaim) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Connection is disabled');
    this.takeCooldown(brandId, actorId);
    this.input.validateLive?.(connection);
    const start = Date.now();
    return this.bounded(connection.timeoutMs, async signal => {
      const secret = connection.secretRef ? await this.resolver().resolve(connection.secretRef) : undefined;
      this.checkOutbound(connection.adapterId, connection.endpoint);
      const response = await this.registry().get(connection.adapterId).invoke({
        connection: { endpoint: connection.endpoint, timeoutMs: Math.min(connection.timeoutMs, this.input.config().provider.timeoutMs),
          nonSecretHeaders: connection.nonSecretHeaders ?? undefined, secret },
        deployment: { ...draft, requiredCapabilities: { structuredOutput: true, nonStreaming: true, textInput: true } },
        messages: [{ role: 'user', content: body.prompt }], correlationId: randomUUID(),
        responseSchema: body.mode === 'sample' ? { type: 'object', additionalProperties: false,
          properties: { answer: { type: 'string' } }, required: ['answer'] } : undefined,
      }, signal);
      const clean = (value: string | undefined) => secret && value ? value.split(secret).join('[redacted]') : value;
      return { output: clean(response.content), requestedModel: clean(response.requestedModel),
        actualModel: clean(response.actualModel), actualProvider: clean(response.actualProvider),
        finishReason: clean(response.finishReason), usage: response.usage ? Object.fromEntries(['inputTokens', 'outputTokens', 'totalTokens', 'cost']
          .flatMap(key => { const value = Reflect.get(response.usage!, key); return typeof value === 'number' && Number.isFinite(value) ? [[key, value]] : []; })) : undefined, latencyMs: Date.now() - start };
    });
  }
}
