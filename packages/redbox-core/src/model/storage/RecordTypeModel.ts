import type {
  RecordTypeValidationConfig,
  RecordTypeWorkflowGuards,
  RecordTypeIntegrationStatusConfig,
} from '../../config/recordtype.config.js';
import type { RecordConcurrentModificationConfig } from '@researchdatabox/sails-ng-common';
import type { RecordTypeRecordSchemaConfig } from '../../config/recordSchema.config.js';

export class RecordTypeModel {
  packageName?: string;
  definitionSettings?: { enforceFormWritePolicy?: boolean; [key: string]: unknown };
  packageType: string = '';
  searchCore?: string = '';
  hooks?: RecordTypeHooks = new RecordTypeHooks();
  relatedTo: RelatedTo[] = [];
  searchFilters: SearchFilter[] = [];
  transferResponsibility: unknown = null; //Legacy to be removed in a future version
  searchable: boolean = false;
  recordValidation?: RecordTypeValidationConfig;
  concurrentModification?: RecordConcurrentModificationConfig;
  recordSchema?: RecordTypeRecordSchemaConfig;
  deleteRoles?: string[];
  workflowGuards?: RecordTypeWorkflowGuards;
  integrationStatus?: RecordTypeIntegrationStatusConfig;
}

export class SearchFilter {
  name: string = '';
  title: string = '';
  type: string = '';
  typeLabel: string = '';
}

export class RelatedTo {
  oidProperty?: string;
  resolution?: import('../../related-records/types.js').RelatedRelationResolutionConfig;
  id?: string;
  label?: string;
  recordType: string = '';
  localField?: string;
  foreignField: string = '';
  cardinality?: 'one' | 'many' = 'many';
  direction?: 'outbound' | 'inbound' = 'outbound';
  formHints?: {
    componentNames?: string[];
    sourceField?: string;
    targetField?: string;
    inferWhen?: 'missingConfigOnly' | 'always';
  };
  dashboard?: {
    rowLevel?: number;
    compareField?: string;
  };
  includeByDefault?: boolean;
}

export class RecordTypeHooks {
  onCreate: RecordTypeHookOnEvent = new RecordTypeHookOnEvent();
  onUpdate: RecordTypeHookOnEvent = new RecordTypeHookOnEvent();
  onDelete: RecordTypeHookOnEvent = new RecordTypeHookOnEvent();
}

export class RecordTypeHookOnEvent {
  pre: RecordTypeHookDeclaration[] = [];
  post: RecordTypeHookDeclaration[] = [];
  postSync: RecordTypeHookDeclaration[] = [];
}

export class RecordTypeHookDeclaration {
  function: string = '';
  options: {
    [key: string]: unknown;
  } = {};
}
