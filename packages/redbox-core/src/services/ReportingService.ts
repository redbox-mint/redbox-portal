export * from '../reporting/engine';
import { ReportingEngine as Domain } from '../reporting/engine';

export namespace Services {
  export type Reporting = Domain;
  export const Reporting = Domain;
}
