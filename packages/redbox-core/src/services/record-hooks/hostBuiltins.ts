import type { Services as Workflow } from '../../records/WorkflowTriggers';
import { builtinRecordHookName } from '../../recordTypes/RecordHookNames';
import { RecordHookConfigurationError, validateRecordHookConfiguration } from './coordinator';

// The decorator projects adapter methods independently of named hook resolution.
const operations = new Map<string, keyof Workflow.Trigger>([
  ['workflow.transition', 'transitionWorkflow'],
  ['workflow.runHooksSync', 'runHooksSync'],
  ['workflow.applyFieldLevelPermissions', 'applyFieldLevelPermissions'],
  ['workflow.validateFieldUsingRegex', 'validateFieldUsingRegex'],
  ['workflow.validateFieldsUsingTemplate', 'validateFieldsUsingTemplate'],
  ['workflow.validateFieldMapUsingRegex', 'validateFieldMapUsingRegex'],
  ['workflow.runTemplatesOnRelatedRecord', 'runTemplatesOnRelatedRecord'],
  ['workflow.requireRelatedRecordEditAccess', 'requireRelatedRecordEditAccess'],
  ['workflow.linkChildToParentRecord', 'linkChildToParentRecord'],
  ['workflow.preserveSavedFields', 'preserveSavedFields'],
  ['workflow.hydrateFromRelatedRecord', 'hydrateFromRelatedRecord'],
  ['workflow.patchRecordFields', 'patchRecordFields'],
  ['workflow.rejectOperation', 'rejectOperation'],
  ['workflow.normalizeDateOnlyFields', 'normalizeDateOnlyFields'],
  ['workflow.validateRelatedRecordAccess', 'validateRelatedRecordAccess'],
]);

// Resolve the selected host service only when planning this operation. Neither
// the service nor its method is selected by walking a caller-provided path.
type Binding = () => [object | undefined, string];
const bundled = new Map<string, Binding>([
  ['pdf.queueSavedVersion', () => [sails.services?.pdfservice, 'queueSavedVersionPdf']],
  ['pdf.create', () => [sails.services?.pdfservice, 'createPDF']],
  ['record.runTemplates', () => [sails.services?.rdmpservice, 'runTemplates']],
  ['record.processRecordCounters', () => [sails.services?.rdmpservice, 'processRecordCounters']],
  ['record.queueTriggerCall', () => [sails.services?.rdmpservice, 'queueTriggerCall']],
  ['record.assignPermissions', () => [sails.services?.rdmpservice, 'assignPermissions']],
  ['record.complexAssignPermissions', () => [sails.services?.rdmpservice, 'complexAssignPermissions']],
  ['record.checkTotalSizeOfFilesInRecord', () => [sails.services?.rdmpservice, 'checkTotalSizeOfFilesInRecord']],
  ['record.stripUserBasedPermissions', () => [sails.services?.rdmpservice, 'stripUserBasedPermissions']],
  ['record.restoreUserBasedPermissions', () => [sails.services?.rdmpservice, 'restoreUserBasedPermissions']],
  ['record.addWorkspaceToRecord', () => [sails.services?.rdmpservice, 'addWorkspaceToRecord']],
  ['record.removeWorkspaceFromRecord', () => [sails.services?.rdmpservice, 'removeWorkspaceFromRecord']],
  ['record.updateNotificationLog', () => [sails.services?.recordsservice, 'updateNotificationLog']],
  ['email.sendRecordNotification', () => [sails.services?.emailservice, 'sendRecordNotification']],
  ['doi.publish', () => [sails.services?.doiservice, 'publishDoiTrigger']],
  ['doi.publishSync', () => [sails.services?.doiservice, 'publishDoiTriggerSync']],
  ['doi.updateSync', () => [sails.services?.doiservice, 'updateDoiTriggerSync']],
  ['raid.mint', () => [sails.services?.raidservice, 'mintTrigger']],
  ['raid.mintPostCreateRetryHandler', () => [sails.services?.raidservice, 'mintPostCreateRetryHandler']],
  ['oni.exportDataset', () => [sails.services?.oniservice, 'exportDataset']],
  ['figshare.validateFigshareRecord', () => [sails.services?.figshareservice, 'validateFigshareRecord']],
  ['figshare.wakeFigshareRecord', () => [sails.services?.figshareservice, 'wakeFigshareRecord']],
  ['figshare.requestFigshareCleanup', () => [sails.services?.figshareservice, 'requestFigshareCleanup']],
]);

function canonicalName(name: string): string {
  return builtinRecordHookName(name) ?? name;
}

// Direct expressions distinguish the global from the registry. A recognized
// non-callable must reach the caller's validation without evaluating it again.
export function bindLegacyWorkflowExpression(expression: string): { value: unknown } | undefined {
  const canonical = builtinRecordHookName(expression);
  const method = canonical && operations.get(canonical);
  if (!method) return undefined;

  const receiver = expression.startsWith('TriggerService.') ? TriggerService : sails.services.triggerservice;
  const operation = receiver[method];
  return { value: typeof operation === 'function' ? operation.bind(receiver) : operation };
}

export function isHostBuiltin(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const canonical = canonicalName(name);
  return operations.has(canonical) || bundled.has(canonical);
}

// Deferred callbacks can cross a queue boundary. Recheck the complete tree
// and capture only the root operation for this dispatch.
export function bindHostCallback(declaration: unknown) {
  let bound: ((...args: unknown[]) => unknown) | undefined;
  validateRecordHookConfiguration({ hooks: { callback: { pre: [declaration] } } }, ['callback'], hook => {
    const operation = resolveHostRecordHook((hook as { function: string }).function);
    if (hook === declaration) bound = operation;
    return operation;
  });
  if (!bound) throw new RecordHookConfigurationError('Missing callback binding.');
  return bound;
}

export function resolveHostRecordHook(
  name: string,
  trigger?: Pick<Workflow.Trigger, keyof Workflow.Trigger>
): (...args: unknown[]) => unknown {
  const canonical = canonicalName(name);
  const workflow = operations.get(canonical);
  const binding = bundled.get(canonical);
  const [receiver, method] = workflow
    ? [trigger ?? sails.services?.triggerservice, workflow] as const
    : binding?.() ?? [];
  if (receiver && method) {
    const operation = Reflect.get(receiver, method);
    if (typeof operation === 'function') return operation.bind(receiver);
  }
  throw new RecordHookConfigurationError('Unregistered synchronous hook.');
}
