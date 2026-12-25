export * from '../records/RecordTriggers';
import { RecordTriggers as Domain } from '../records/RecordTriggers';

export namespace Services {
  export type RDMPS = Domain;
  export const RDMPS = Domain;
}
