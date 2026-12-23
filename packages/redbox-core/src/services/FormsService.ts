import { Services as core } from '../CoreService';
import _ from 'lodash';
import * as path from 'node:path';
import { getReferenceRepositories } from '../persistence/runtime';
import { sailsVocabularyInput } from '../visitor/vocab-inline.visitor';
import type { FormsInput } from '../forms/Forms';
import { Forms as Owned } from '../forms/Forms';
export * from '../forms/Forms';

export function loadFormRegistry(
  config: { appPath?: string; appmode?: { refreshConfiguredDefinitions?: boolean } },
  logger: FormsInput['log'],
): Record<string, unknown> {
  const appPath = config.appPath ?? process.cwd();
  try {
    logger.verbose(
      `Attempting to load form config registry from file system at path: ${appPath}/api/form-config`,
    );
    const registryModule = require(path.join(appPath, 'api', 'form-config')) as { forms?: unknown };
    const forms = registryModule?.forms;
    if (!_.isPlainObject(forms)) throw new Error('the registry must export a `forms` object.');
    return forms as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Refresh reconciles stored forms against this registry; an empty fallback
    // would keep stale stored forms (and their missing write policies) in force.
    if (config.appmode?.refreshConfiguredDefinitions) {
      throw new Error(`Unable to load form-config registry for definition refresh: ${message}`);
    }
    logger.warn(`Unable to load form-config registry: ${message}`);
    return {};
  }
}

export namespace Services {
  export class Forms extends core.Core.Service {
    protected override _exportedMethods = [
      'bootstrap',
      'bootstrapConfiguredForms',
      'getForm',
      'flattenFields',
      'getFormByName',
      'filterFieldsHasEditAccess',
      'listForms',
      'inferSchemaFromMetadata',
      'generateFormFromSchema',
      'getFormByStartingWorkflowStep',
      'buildClientFormConfig',
      'buildContractFormConfig',
      'listConfiguredRecordContractForms',
      'discoverValidationOperations',
      'toPublicForm',
    ];
    private readonly owner: Owned;

    constructor() {
      super();
      const service = this;
      this.owner = new Owned({
        dispatch: this,
        get repository() {
          return getReferenceRepositories();
        },
        get log() {
          return service.logger;
        },
        get config() {
          return sails.config;
        },
        get records() {
          return sails.services.recordsservice as unknown as FormsInput['records'];
        },
        get validation() {
          return sails.services.recordvalidationservice as unknown as FormsInput['validation'];
        },
        get recordTypes() {
          return RecordTypesService;
        },
        get workflowSteps() {
          return WorkflowStepsService;
        },
        vocabulary: sailsVocabularyInput(),
        formRegistry: () => service.getFormConfigRegistry(),
        defaultBrand: () => BrandingService.getDefault(),
        get translate() {
          return typeof TranslationService === 'undefined' || typeof TranslationService?.t !== 'function'
            ? undefined
            : (key: string, brand: string) => TranslationService.t(key, undefined, 'en', brand);
        },
      });
    }

    private getFormConfigRegistry(): Record<string, unknown> {
      return loadFormRegistry(sails.config, this.logger);
    }

    public bootstrap(...args: Parameters<Owned['bootstrap']>): ReturnType<Owned['bootstrap']> {
      return this.owner.bootstrap(...args);
    }

    public bootstrapConfiguredForms(
      ...args: Parameters<Owned['bootstrapConfiguredForms']>
    ): ReturnType<Owned['bootstrapConfiguredForms']> {
      return this.owner.bootstrapConfiguredForms(...args);
    }

    public getForm(...args: Parameters<Owned['getForm']>): ReturnType<Owned['getForm']> {
      return this.owner.getForm(...args);
    }

    public flattenFields(...args: Parameters<Owned['flattenFields']>): ReturnType<Owned['flattenFields']> {
      return this.owner.flattenFields(...args);
    }

    public getFormByName = (...args: Parameters<Owned['getFormByName']>): ReturnType<Owned['getFormByName']> => {
      return this.owner.getFormByName(...args);
    };

    public filterFieldsHasEditAccess(
      ...args: Parameters<Owned['filterFieldsHasEditAccess']>
    ): ReturnType<Owned['filterFieldsHasEditAccess']> {
      return this.owner.filterFieldsHasEditAccess(...args);
    }

    public listForms = (...args: Parameters<Owned['listForms']>): ReturnType<Owned['listForms']> => {
      return this.owner.listForms(...args);
    };

    public inferSchemaFromMetadata(
      ...args: Parameters<Owned['inferSchemaFromMetadata']>
    ): ReturnType<Owned['inferSchemaFromMetadata']> {
      return this.owner.inferSchemaFromMetadata(...args);
    }

    public generateFormFromSchema(
      ...args: Parameters<Owned['generateFormFromSchema']>
    ): ReturnType<Owned['generateFormFromSchema']> {
      return this.owner.generateFormFromSchema(...args);
    }

    public getFormByStartingWorkflowStep(
      ...args: Parameters<Owned['getFormByStartingWorkflowStep']>
    ): ReturnType<Owned['getFormByStartingWorkflowStep']> {
      return this.owner.getFormByStartingWorkflowStep(...args);
    }

    public buildClientFormConfig(
      ...args: Parameters<Owned['buildClientFormConfig']>
    ): ReturnType<Owned['buildClientFormConfig']> {
      return this.owner.buildClientFormConfig(...args);
    }

    public buildContractFormConfig(
      ...args: Parameters<Owned['buildContractFormConfig']>
    ): ReturnType<Owned['buildContractFormConfig']> {
      return this.owner.buildContractFormConfig(...args);
    }

    public listConfiguredRecordContractForms(
      ...args: Parameters<Owned['listConfiguredRecordContractForms']>
    ): ReturnType<Owned['listConfiguredRecordContractForms']> {
      return this.owner.listConfiguredRecordContractForms(...args);
    }

    public discoverValidationOperations(
      ...args: Parameters<Owned['discoverValidationOperations']>
    ): ReturnType<Owned['discoverValidationOperations']> {
      return this.owner.discoverValidationOperations(...args);
    }

    public toPublicForm(...args: Parameters<Owned['toPublicForm']>): ReturnType<Owned['toPublicForm']> {
      return this.owner.toPublicForm(...args);
    }

    public extractRawTemplates(
      ...args: Parameters<Owned['extractRawTemplates']>
    ): ReturnType<Owned['extractRawTemplates']> {
      return this.owner.extractRawTemplates(...args);
    }
  }
}

declare global {
  let FormsService: Services.Forms;
}
