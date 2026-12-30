import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { PortalDomainConfiguration } from '../configuration/PortalDomainConfiguration.js';
import type { GenerationConfig } from '../config/generation.config.js';
import type { GenerationRepository } from '../persistence/generation/GenerationRepository.js';
import type { UserModel, BrandingModel, RecordModel } from '../model/index.js';
import type { Forms } from '../forms/Forms.js';
import type { RecordTypeRepository } from '../persistence/reference/ReferenceRepositories.js';
import type { GenerationBindingService } from './GenerationBindingService.js';
import type { GenerationContextService } from './GenerationContextService.js';
import type { GenerationCryptoService } from './GenerationCryptoService.js';
import type { GenerationKnowledgeService } from './GenerationKnowledgeService.js';
import type { GenerationModelService } from './GenerationModelService.js';
import type { GenerationProfileService } from './GenerationProfileService.js';
import type { GenerationPromptService } from './GenerationPromptService.js';
import type { GenerationProvenanceService } from './GenerationProvenanceService.js';
import type { GenerationProviderRegistry } from './GenerationProviderRegistryService.js';
import type { GenerationSchemaService } from './GenerationSchemaService.js';
import type { GenerationSecretResolverService } from './GenerationSecretResolverService.js';
import type { GenerationPersistenceService } from '../services/GenerationPersistenceService.js';

export interface GenerationInputs {
  config: Pick<PortalDomainConfiguration, 'workflow' | 'reusableFormDefinitions'> & {
    generation: GenerationConfig;
    bootstrap: { bootstrapDataPath: string };
  };
  log: Pick<ILogger, 'verbose' | 'warn'>;
  repository: GenerationRepository;
  user: (id: string, brandId?: string) => Promise<UserModel | null>;
  branding: { getBrandById(id: string): BrandingModel };
  translation: { t(key: string, options?: undefined, language?: string, brand?: string): string };
  forms: Pick<Forms, 'getFormByName' | 'listForms' | 'buildClientFormConfig'>;
  types: Pick<RecordTypeRepository, 'listForBrand'>;
  roles: { getAdmin(brand: BrandingModel): { id: string; name: string } | null | undefined };
  appConfigs: {
    getGenerationProviderKey(brandId: string, key: string): Promise<string>;
    setGenerationProviderKey(brandId: string, key: string, value: string): Promise<void>;
  };
  queue: { now(name: string, data: { brandId: string; runId: string }): Promise<string> };
  records: {
    getMeta(oid: string): Promise<RecordModel>;
    hasViewAccess(brand: BrandingModel, user: UserModel, roles: UserModel['roles'], record: RecordModel): boolean;
    hasEditAccess(brand: BrandingModel, user: UserModel, roles: UserModel['roles'], record: RecordModel): boolean;
  };
}

export type GenerationAuthorization = Pick<GenerationInputs, 'user' | 'branding' | 'config' | 'repository' | 'records'>;
export interface GenerationDependencies extends GenerationInputs {
  bindings: GenerationBindingService;
  context: GenerationContextService;
  crypto: GenerationCryptoService;
  knowledge: GenerationKnowledgeService;
  models: GenerationModelService;
  persistence: GenerationPersistenceService;
  profiles: GenerationProfileService;
  prompt: GenerationPromptService;
  provenance: GenerationProvenanceService;
  registry: GenerationProviderRegistry;
  resolver: GenerationSecretResolverService;
  schema: GenerationSchemaService;
}
