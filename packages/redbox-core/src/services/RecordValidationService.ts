import { Services as core } from '../CoreService';
import { firstValueFrom } from 'rxjs';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordModel } from '../model/storage/RecordModel';
import type { RecordValidationServiceDependencies } from '../forms/RecordValidation';
import { sailsVocabularyInput } from '../visitor/vocab-inline.visitor';
import { sailsHtmlInput } from '../visitor/validator.visitor';
import { getSanitizerState } from './DomSanitizerService';
import { RecordValidation as Owned } from '../forms/RecordValidation';
export * from '../forms/RecordValidation';

type ValidationStep = Awaited<ReturnType<RecordValidationServiceDependencies['loadWorkflowStep']>>;
type ValidationSteps = Awaited<ReturnType<RecordValidationServiceDependencies['loadWorkflowSteps']>>;
type ValidationType = Awaited<ReturnType<RecordValidationServiceDependencies['loadRecordType']>>;

export namespace Services {
  export class RecordValidation extends core.Core.Service {
    protected override _exportedMethods = [
      'resolve',
      'resolveContractContext',
      'discoverOperations',
    ];
    private readonly owner: Owned;

    constructor(overrides?: Partial<RecordValidationServiceDependencies>) {
      super();
      const service = this;
      this.owner = new Owned({
        get log() {
          return service.logger;
        },
        get config() {
          return sails.config;
        },
        sanitizerState: () => getSanitizerState(),
        vocabulary: sailsVocabularyInput(),
        html: sailsHtmlInput(),
        readers: {
          resolveRelatedMetadata: (candidate, context, request) =>
            RecordsService.resolveRelatedMetadata(candidate as unknown as Readonly<RecordModel>, context, request),
          loadRecord: (oid) => RecordsService.getMeta(oid),
          loadRecordType: async (brand, recordType) =>
            (await firstValueFrom(
              RecordTypesService.get({ id: brand } as BrandingModel, recordType),
            )) as ValidationType,
          loadStartingWorkflowStep: async (recordType) =>
            (await firstValueFrom(WorkflowStepsService.getFirst(recordType))) as ValidationStep,
          loadWorkflowStep: async (recordType, step) =>
            (await firstValueFrom(WorkflowStepsService.get(recordType, step))) as ValidationStep,
          loadWorkflowSteps: async (recordType) =>
            (await firstValueFrom(
              WorkflowStepsService.getAllForRecordTypeIncludingHidden(recordType),
            )) as ValidationSteps,
          loadForm: async (formName, brand) => await firstValueFrom(FormsService.getFormByName(formName, true, brand)),
        },
      }, overrides);
    }

    public resolve(...args: Parameters<Owned['resolve']>): ReturnType<Owned['resolve']> {
      return this.owner.resolve(...args);
    }

    public resolveContractContext(
      ...args: Parameters<Owned['resolveContractContext']>
    ): ReturnType<Owned['resolveContractContext']> {
      return this.owner.resolveContractContext(...args);
    }

    public discoverOperations(
      ...args: Parameters<Owned['discoverOperations']>
    ): ReturnType<Owned['discoverOperations']> {
      return this.owner.discoverOperations(...args);
    }
  }
}

declare global {
  let RecordValidationService: Services.RecordValidation;
}
