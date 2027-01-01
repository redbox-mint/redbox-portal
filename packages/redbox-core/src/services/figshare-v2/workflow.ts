import type { WorkflowTransitionJobConfig } from './types.js';

export function shouldRunWorkflowTransitionJob(jobConfig: WorkflowTransitionJobConfig): boolean {
  return jobConfig.enabled?.toString() === 'true';
}
