import type { ILogger } from '@researchdatabox/sails-ng-common';
import { Services as core } from '../CoreService';
import type { FormPrehydrateInput } from '../forms/FormPayloadPrehydrate';
import { Services as Owned } from '../forms/FormPayloadPrehydrate';
export * from '../forms/FormPayloadPrehydrate';

export namespace Services {
  export class FormPayloadPrehydrateService extends core.Core.Service {
    protected override _exportedMethods = [
      'build',
      'extractTargets',
      'resolveVocabTrees',
    ];
    private readonly owner: Owned.FormPayloadPrehydrateService;

    constructor(input?: FormPrehydrateInput | ILogger) {
      const explicit = input && 'vocabulary' in input;
      super(explicit ? input.log : input);
      const service = this;
      this.owner = new Owned.FormPayloadPrehydrateService(
        explicit ? input : {
          get config() {
            return sails.config;
          },
          get log() {
            return service.logger;
          },
          get vocabulary() {
            return VocabularyService;
          },
        },
      );
    }

    public build(
      ...args: Parameters<Owned.FormPayloadPrehydrateService['build']>
    ): ReturnType<Owned.FormPayloadPrehydrateService['build']> {
      return this.owner.build(...args);
    }

    public extractTargets(
      ...args: Parameters<Owned.FormPayloadPrehydrateService['extractTargets']>
    ): ReturnType<Owned.FormPayloadPrehydrateService['extractTargets']> {
      return this.owner.extractTargets(...args);
    }

    public resolveVocabTrees(
      ...args: Parameters<Owned.FormPayloadPrehydrateService['resolveVocabTrees']>
    ): ReturnType<Owned.FormPayloadPrehydrateService['resolveVocabTrees']> {
      return this.owner.resolveVocabTrees(...args);
    }
  }
}

declare global {
  let FormPayloadPrehydrateService: Services.FormPayloadPrehydrateService;
}
