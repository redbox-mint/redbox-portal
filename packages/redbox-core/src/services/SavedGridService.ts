export * from '../queries/SavedGrids';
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
import { SavedGrids as Domain } from '../queries/SavedGrids';

export namespace Services {
  export type SavedGrids = Domain;
  export const SavedGrids = Domain;
}
