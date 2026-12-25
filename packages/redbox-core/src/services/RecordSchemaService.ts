import { Services as core } from '../CoreService';
import { normalizeRecordSchemaConfiguration, type RecordSchemaServiceDependencies } from '../recordSchema/RecordSchema';
import type {
  RecordContractCreateContext,
  RecordContractUpdateContext,
} from '../record-contract/record-contract-context';
import type { FormRecordAccessContext } from '../forms/Forms';
import { Services as Owned } from '../recordSchema/RecordSchema';
export * from '../recordSchema/RecordSchema';

declare const RedboxJavaStorageService: unknown;

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function configuredStorageProvider(
  host: { config: { storage?: unknown }; services?: Record<string, unknown> } = sails,
): unknown {
  const storageConfig = host.config.storage;
  if (isObjectRecord(storageConfig)) {
    const serviceName = storageConfig.serviceName;
    if (typeof serviceName === 'string' && serviceName.trim() !== '') {
      return host.services?.[serviceName];
    }
  }
  return typeof RedboxJavaStorageService === 'undefined' ? undefined : RedboxJavaStorageService;
}

interface RecordEditAuthorizationCapability {
  readonly hasEditAccess: (
    brand: FormRecordAccessContext['brand'],
    user: FormRecordAccessContext['user'],
    roles: FormRecordAccessContext['user']['roles'],
    record: Readonly<Record<string, unknown>>,
  ) => boolean;
}

interface RecordCreateAuthorizationCapability {
  readonly hasCreateAccess: (
    brand: FormRecordAccessContext['brand'],
    user: FormRecordAccessContext['user'],
    roles: FormRecordAccessContext['user']['roles'],
    recordType: string,
    workflowStep: string,
  ) => Promise<boolean>;
}

function hasRecordEditAuthorizationCapability(value: unknown): value is RecordEditAuthorizationCapability {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try {
    return typeof Reflect.get(value, 'hasEditAccess') === 'function';
  } catch {
    return false;
  }
}

function hasRecordCreateAuthorizationCapability(value: unknown): value is RecordCreateAuthorizationCapability {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try {
    return typeof Reflect.get(value, 'hasCreateAccess') === 'function';
  } catch {
    return false;
  }
}

function recordsAuthorizationService(): unknown {
  const configured = sails.services?.recordsservice;
  return configured === undefined && typeof RecordsService !== 'undefined' ? RecordsService : configured;
}

function recordEditAuthorizationService(): RecordEditAuthorizationCapability | undefined {
  const candidate = recordsAuthorizationService();
  return hasRecordEditAuthorizationCapability(candidate) ? candidate : undefined;
}

async function authorizeCreateWithRecordsService(
  context: RecordContractCreateContext,
  caller: FormRecordAccessContext,
): Promise<boolean> {
  const recordsService = recordsAuthorizationService();
  if (!hasRecordCreateAuthorizationCapability(recordsService)) {
    throw new Error('Record create authorization is unavailable.');
  }
  const username = typeof caller.user?.username === 'string' ? caller.user.username.trim() : '';
  const brandId = typeof caller.brand?.id === 'string' ? caller.brand.id.trim() : '';
  if (!username || brandId !== context.publicContext.brand || !context.resolution.actor.authenticated) {
    return false;
  }
  const roles = Array.isArray(caller.user.roles) ? caller.user.roles : [];
  return await recordsService.hasCreateAccess(
    caller.brand,
    caller.user,
    roles,
    context.publicContext.recordType,
    context.publicContext.workflowStep,
  );
}

async function authorizeUpdateWithRecordsService(
  context: RecordContractUpdateContext,
  caller: FormRecordAccessContext,
): Promise<boolean> {
  const recordsService = recordEditAuthorizationService();
  if (!recordsService) {
    throw new Error('Record edit authorization is unavailable.');
  }
  const username = typeof caller.user?.username === 'string' ? caller.user.username.trim() : '';
  const brandId = typeof caller.brand?.id === 'string' ? caller.brand.id.trim() : '';
  if (!username || brandId !== context.publicContext.brand || !context.resolution.actor.authenticated) {
    return false;
  }
  const roles = Array.isArray(caller.user.roles) ? caller.user.roles : [];
  return recordsService.hasEditAccess(caller.brand, caller.user, roles, context.resolution.existingRecord);
}

const DEFAULT_DEPENDENCIES: RecordSchemaServiceDependencies = {
  getConfig: () => normalizeRecordSchemaConfiguration(sails.config.recordSchema),
  getStorageProvider: configuredStorageProvider,
  getContributorRegistry: () => undefined,
  getContributorRegistrationIssues: () => [],
  getContributorComponentTypes: () => [],
  getConfiguredFormCandidates: () => FormsService.listConfiguredRecordContractForms(),
  resolveContractContext: (request) => RecordValidationService.resolveContractContext(request),
  buildContractFormConfig: (context, recordAccessContext) =>
    FormsService.buildContractFormConfig(context, recordAccessContext),
  authorizeCreate: authorizeCreateWithRecordsService,
  authorizeUpdate: authorizeUpdateWithRecordsService,
  clock: () => Date.now(),
};

export namespace Services {
  export class RecordSchema extends core.Core.Service {
    protected override _exportedMethods = [
      'init',
      'bootstrap',
      'resolveCreate',
      'resolveUpdate',
      'resolveImmutable',
      'describeStage',
      'validateResolvedArtifact',
      'persistSaveUsageReference',
      'materializeIntegrationPins',
      'bootstrapIntegrationPins',
      'reportRetention',
    ];
    private readonly owner: Owned.RecordSchema;

    constructor(overrides: Partial<RecordSchemaServiceDependencies> = {}) {
      super();
      const service = this;
      const dependencies = {
        ...DEFAULT_DEPENDENCIES,
        get telemetryLogger() {
          return service.logger;
        },
      };
      Object.defineProperties(dependencies, Object.getOwnPropertyDescriptors(overrides));
      this.owner = new Owned.RecordSchema(dependencies);
    }

    public override init(...args: Parameters<Owned.RecordSchema['init']>): ReturnType<Owned.RecordSchema['init']> {
      return this.owner.init(...args);
    }

    public bootstrap(
      ...args: Parameters<Owned.RecordSchema['bootstrap']>
    ): ReturnType<Owned.RecordSchema['bootstrap']> {
      return this.owner.bootstrap(...args);
    }

    public resolveCreate(
      ...args: Parameters<Owned.RecordSchema['resolveCreate']>
    ): ReturnType<Owned.RecordSchema['resolveCreate']> {
      return this.owner.resolveCreate(...args);
    }

    public resolveUpdate(
      ...args: Parameters<Owned.RecordSchema['resolveUpdate']>
    ): ReturnType<Owned.RecordSchema['resolveUpdate']> {
      return this.owner.resolveUpdate(...args);
    }

    public resolveImmutable(
      ...args: Parameters<Owned.RecordSchema['resolveImmutable']>
    ): ReturnType<Owned.RecordSchema['resolveImmutable']> {
      return this.owner.resolveImmutable(...args);
    }

    public describeStage(
      ...args: Parameters<Owned.RecordSchema['describeStage']>
    ): ReturnType<Owned.RecordSchema['describeStage']> {
      return this.owner.describeStage(...args);
    }

    public validateResolvedArtifact(
      ...args: Parameters<Owned.RecordSchema['validateResolvedArtifact']>
    ): ReturnType<Owned.RecordSchema['validateResolvedArtifact']> {
      return this.owner.validateResolvedArtifact(...args);
    }

    public persistSaveUsageReference(
      ...args: Parameters<Owned.RecordSchema['persistSaveUsageReference']>
    ): ReturnType<Owned.RecordSchema['persistSaveUsageReference']> {
      return this.owner.persistSaveUsageReference(...args);
    }

    public materializeIntegrationPins(
      ...args: Parameters<Owned.RecordSchema['materializeIntegrationPins']>
    ): ReturnType<Owned.RecordSchema['materializeIntegrationPins']> {
      return this.owner.materializeIntegrationPins(...args);
    }

    public bootstrapIntegrationPins(
      ...args: Parameters<Owned.RecordSchema['bootstrapIntegrationPins']>
    ): ReturnType<Owned.RecordSchema['bootstrapIntegrationPins']> {
      return this.owner.bootstrapIntegrationPins(...args);
    }

    public reportRetention(
      ...args: Parameters<Owned.RecordSchema['reportRetention']>
    ): ReturnType<Owned.RecordSchema['reportRetention']> {
      return this.owner.reportRetention(...args);
    }

    public close(...args: Parameters<Owned.RecordSchema['close']>): ReturnType<Owned.RecordSchema['close']> {
      return this.owner.close(...args);
    }
  }
}
