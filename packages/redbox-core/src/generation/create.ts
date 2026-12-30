import { GenerationPersistenceService } from '../services/GenerationPersistenceService.js';
import type { GenerationInputs } from './dependencies.js';
import { GenerationBindingService } from './GenerationBindingService.js';
import { GenerationBootstrapService } from './GenerationBootstrapService.js';
import { GenerationContextService } from './GenerationContextService.js';
import { GenerationCryptoService } from './GenerationCryptoService.js';
import { GenerationKnowledgeService } from './GenerationKnowledgeService.js';
import { GenerationModelService } from './GenerationModelService.js';
import { GenerationProfileAdminService } from './GenerationProfileAdminService.js';
import { GenerationProfileService } from './GenerationProfileService.js';
import { GenerationPromptService } from './GenerationPromptService.js';
import { GenerationProvenanceService } from './GenerationProvenanceService.js';
import { GenerationProviderRegistry } from './GenerationProviderRegistryService.js';
import { GenerationRunService } from './GenerationRunService.js';
import { GenerationSchemaService } from './GenerationSchemaService.js';
import { GenerationSecretResolverService } from './GenerationSecretResolverService.js';
import { GenerationWorkerService } from './GenerationWorkerService.js';

/** One provider registry, cooldown state and repository selection per application. */
export function createGeneration(input: GenerationInputs) {
  const { config, repository, appConfigs, branding, translation, records, user } = input;
  const authorization = { config, repository, branding, records, user };
  const persistence = new GenerationPersistenceService(repository);
  const registry = new GenerationProviderRegistry({ config });
  const resolver = new GenerationSecretResolverService({ appConfigs });
  const crypto = new GenerationCryptoService({ config, resolver });
  const context = new GenerationContextService({ config, records });
  const schema = new GenerationSchemaService({ config });
  const knowledge = new GenerationKnowledgeService({ config, repository });
  const profiles = new GenerationProfileService({ config, repository });
  const prompt = new GenerationPromptService({ branding, translation });
  const bindings = new GenerationBindingService({ ...authorization, forms: input.forms, profiles, schema });
  const models = new GenerationModelService({ config, repository, appConfigs, resolver, registry });
  const provenance = new GenerationProvenanceService({ ...authorization, crypto });
  const runs = new GenerationRunService({
    ...authorization,
    bindings,
    context,
    crypto,
    persistence,
    provenance,
    queue: input.queue,
  });
  const worker = new GenerationWorkerService({
    ...authorization,
    crypto,
    knowledge,
    persistence,
    prompt,
    registry,
    resolver,
    schema,
  });
  const bootstrap = new GenerationBootstrapService({
    config,
    repository,
    log: input.log,
    models,
    profiles,
    knowledge,
    bindings,
  });
  const profileAdmin = new GenerationProfileAdminService({
    config,
    repository,
    branding,
    translation,
    user,
    forms: input.forms,
    types: input.types,
    roles: input.roles,
    profiles,
    context,
    knowledge,
    models,
    prompt,
    schema,
  });
  return { bindings, models, profileAdmin, provenance, runs, worker, bootstrap };
}
