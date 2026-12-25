import { ownedService } from './ownedService';
import { SavedGrids as Domain, type SavedGridPorts } from '../queries/SavedGrids';
import { savedGridRepository } from '../queries/savedGrid';
import type { ReadSchemaScope } from '../record-graphql/schema-scope';
import type { ReadCaller } from '../record-graphql/read-record';

export type SavedGridCaller = ReadCaller;
export {
  savedGridDefinition,
  type SavedGridDefinition,
  savedGridId,
  savedGridRevision,
  SavedGridError,
  type SavedGridScope,
  savedGridListOptions,
  type SavedGridListOptions,
  savedGridRepository,
  type SavedGridRow,
} from '../queries/savedGrid';

const Service = ownedService(Domain, (): SavedGridPorts => ({
  repository: savedGridRepository,
  graph: () => typeof RecordGraphqlService === 'undefined' ? undefined : RecordGraphqlService,
  get types() { return RecordTypesService; },
  get workflows() { return WorkflowStepsService; },
  get forms() { return FormsService; },
}));

export namespace Services {
  export class SavedGrids extends Service {
    protected override _exportedMethods = ['list', 'read', 'create', 'update', 'remove', 'stages', 'schema'];

    protected override schemaFailure(scope: ReadSchemaScope | undefined, error: unknown): void {
      this.updateChronicle(
        { operation: 'saved-grid.schema', recordType: scope?.recordType, workflowStages: scope?.workflowStages },
        [error],
        'warn'
      );
    }
  }
}

declare global {
  const SavedGridService: Services.SavedGrids;
  var RecordGraphqlService: import('./RecordGraphqlService').Services.RecordGraphql;
}
