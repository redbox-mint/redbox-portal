import { ownedService } from './ownedService';
import { Services as Domain } from '../queries/FieldDescriptions';
export * from '../queries/FieldDescriptions';

export namespace Services {
  export class FieldDescriptions extends ownedService(Domain.FieldDescriptions, () => ({
    get records() {
      return (sails.services?.recordsservice as unknown as typeof RecordsService | undefined) ??
        (typeof RecordsService === 'undefined' ? undefined : RecordsService);
    },
    get types() { return RecordTypesService; },
    get workflows() { return WorkflowStepsService; },
    get config() { return sails.config; },
    get schema() {
      return sails.services?.recordschemaservice as unknown as ConstructorParameters<typeof Domain.FieldDescriptions>[0]['schema'];
    },
    get forms() { return typeof FormsService === 'undefined' ? undefined : FormsService; },
    get translate() {
      return typeof TranslationService !== 'undefined' && typeof TranslationService.t === 'function'
        ? (key: string, brand: string) => String(TranslationService.t(key, { nsSeparator: false, keySeparator: false }, 'en', brand))
        : undefined;
    },
  })) {
    protected override _exportedMethods = ['schemaTargets', 'describeFields', 'describeMetadata'];

  }
}
