import type { portalGenerationProfiles } from '../../application/portal/generationProfiles';
import type { portalGenerationModels } from '../../application/portal/generationModels';
import { GENERATION_ERROR_CODES, GenerationError } from '../../model/generation';
import { parseAdminInput, publishModelSchema } from '../../services/generation/model-admin-validation';
export interface GenerationAdminInput {
  profiles?: ReturnType<typeof portalGenerationProfiles>;
  models: ReturnType<typeof portalGenerationModels>;
}

export function modelFailure(error: unknown, profile: boolean) {
  const code = error instanceof GenerationError && GENERATION_ERROR_CODES.includes(error.code) ? error.code :
    error instanceof Error && 'code' in error && error.code === 'E_UNIQUE' ? 'GENERATION_TARGET_CONFLICT' : 'GENERATION_PROVIDER_UNAVAILABLE';
  const safe = new GenerationError(code, 'Model operation failed', error instanceof GenerationError && error.retryable === true);
  const prefix = profile ? 'ai-profiles-error-' : 'ai-models-provider-error-';
  return { status: safe.status, body: { error: { code, retryable: safe.retryable,
    messageKey: prefix + code.toLowerCase().replaceAll('_', '-') } } };
}

export async function administerGeneration(input: GenerationAdminInput, controller: string, action: string,
  req: { params: Record<string, unknown>; body?: unknown }, brand: string, actor: string, signal: AbortSignal, owner: unknown) {
  const param = (key: string) => {
    const value = req.params[key];
    if (typeof value !== 'string' || !value || value.length > 200)
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid identifier');
    return value;
  };
  if (controller === 'GenerationProfileAdminController') {
    const service = input.profiles?.(brand, signal, owner);
    if (!service) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Profiles unavailable');
    switch (action) {
      case 'overview': return service.overview(brand);
      case 'create': return service.create(brand, req.body, actor);
      case 'duplicate': return service.duplicate(brand, param('key'), req.body, actor);
      case 'remove': return service.remove(brand, param('key'));
      case 'save': return service.save(brand, param('versionId'), req.body, actor);
      case 'publish': return service.publish(brand, param('versionId'), req.body, actor);
      case 'newVersion': return service.newVersion(brand, param('versionId'), actor);
      case 'retire': return service.retire(brand, param('versionId'), actor);
      case 'discard': return service.discard(brand, param('versionId'));
      case 'runTests': return service.runTests(brand, param('versionId'), actor);
      default: throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Unknown profile action');
    }
  }
  const service = input.models(brand, signal, owner);
  switch (action) {
    case 'overview': return service.adminOverview(brand);
    case 'createConnection': return service.saveAdminConnection(brand, req.body, actor);
    case 'updateConnection': return service.saveAdminConnection(brand, req.body, actor, param('connectionId'));
    case 'testConnection': return service.testConnectionDraft(brand, actor, req.body);
    case 'createModel': return service.createModel(brand, req.body, actor);
    case 'newVersion': return service.newDeploymentVersion(brand, param('deploymentId'), actor);
    case 'updateDraft': return service.updateDeploymentDraft(brand, param('deploymentId'), req.body);
    case 'publish': return service.publishDeployment(brand, param('deploymentId'), actor,
      parseAdminInput(publishModelSchema, req.body).expectedContentHash);
    case 'retire': return service.retireDeployment(brand, param('deploymentId'));
    case 'deleteConnection': return service.deleteConnection(brand, param('connectionId'));
    case 'discardDraft': return service.discardDeployment(brand, param('deploymentId'));
    case 'deleteModel': return service.deleteModel(brand, param('key'));
    case 'tryPrompt': return service.tryPrompt(brand, actor, req.body);
    default: throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Unknown model action');
  }
}
