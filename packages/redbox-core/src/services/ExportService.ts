export * from '../exports/BackgroundExports';
import { BackgroundExports as Domain } from '../exports/BackgroundExports';

export namespace Services {
  export type Export = Domain;
  export const Export = Domain;
}
