import type { ILogger } from '@researchdatabox/sails-ng-common';
import { GenerationError } from '../../model/generation';
import type { GenerationConfig } from '../../config/generationDefaults';
import type { PortalDomainConfiguration } from '../../configuration/PortalDomainConfiguration';
import type { PersistenceOwner } from '../../persistence/owner';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { Forms } from '../../forms/Forms';

export interface GenerationOwner {
  log: ILogger;
  persistence: PersistenceOwner;
  config: Pick<PortalDomainConfiguration, 'workflow' | 'reusableFormDefinitions'> & {
    generation: GenerationConfig;
    bootstrap: { bootstrapDataPath?: string };
  };
  services: Readonly<Record<string, object | undefined>>;
  forms: Pick<Forms, 'getFormByName' | 'listForms' | 'buildClientFormConfig'>;
  brand(id: string): BrandingModel;
  admin(brand: BrandingModel): { id: string; name: string } | undefined;
  translate(key: string, brandName?: string): string;
  readKey(brand: string, key: string): string;
  writeKey(brand: string, key: string, value: string): Promise<void>;
}


function hasRequiredMethods<T extends object>(value: object, methodNames: readonly string[]): value is T {
  return methodNames.every((methodName) => typeof Reflect.get(value, methodName) === 'function');
}

export function requireService<T extends object>(owner: GenerationOwner, name: string, methodNames: readonly string[]): T {
  const service: object | undefined = Object.hasOwn(owner.services, name) ? owner.services[name] : undefined;
  if (!service || !hasRequiredMethods<T>(service, methodNames)) {
    throw new GenerationError('GENERATION_NOT_CONFIGURED', `Required generation service '${name}' is unavailable`);
  }
  return service;
}

export function requireRepositoryRows<T>(value: unknown, modelName: string): T[] {
  if (!Array.isArray(value)) {
    throw new GenerationError('GENERATION_INVALID_STATE', `Expected a row collection from '${modelName}'`);
  }
  return value;
}
