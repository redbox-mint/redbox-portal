import type { createReportingRuntime } from './runtimeFactory';

// Storage extensions use typeof on this symbol. Only the application supplies a live registry.
declare const runtimeReportingRegistry: ReturnType<typeof createReportingRuntime>['runtimeReportingRegistry'];
export type { runtimeReportingRegistry };
