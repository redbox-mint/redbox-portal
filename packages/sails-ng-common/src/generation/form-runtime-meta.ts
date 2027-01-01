import { FormRuntimeAction } from './runtime-action.js';

export interface GenerationLaunchDefinition {
  bindingKey: string;
  sourcePointer?: string;
  allowDocumentsOnly?: boolean;
}

export interface GenerationRuntimeInitialValue {
  metadataPointer: string;
  value: unknown;
}

export interface GenerationRuntimeSession {
  runId: string;
  bindingKey: string;
  autoOpen: boolean;
  initialValues: GenerationRuntimeInitialValue[];
}

export interface FormRuntimeMeta extends Record<string, unknown> {
  generationEnabled?: boolean;
  runtimeActions?: FormRuntimeAction[];
  generationLaunches?: GenerationLaunchDefinition[];
  generationSession?: GenerationRuntimeSession;
}

export interface FormRuntimeRequestContext {
  generationRunId?: string;
}
