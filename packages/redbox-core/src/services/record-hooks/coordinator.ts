import { isRecordRevision } from '@researchdatabox/sails-ng-common';
import * as Effect from 'effect/Effect';
import lodash from 'lodash';
import {
  createPhaseContext,
  dispatchDetachedActionPlan,
  runSequentialActionPlan,
} from '../../action-execution/executor.js';
import { legacyHookToEffect } from '../../action-execution/legacy-result.js';
import { resolveActionId, validateActionExecutionPolicy } from '../../action-execution/policy.js';
import type {
  ActionExecutionAction,
  ActionExecutionContext,
  ActionExecutionDependencies,
  ActionExecutionMode,
  ActionExecutionOperation,
  ActionExecutionPhase,
  ActionExecutionReport,
} from '../../action-execution/types.js';
import type { RecordHookDefinition } from '../../config/recordtype.config.js';

type AnyRecord = Record<string, unknown>;

/** Resolves a configured hook definition to the callable it names. */
export type RecordHookResolver = (hook: unknown, mode: string, phase: string) => (...args: unknown[]) => unknown;

export interface RecordHookCoordinatorOptions {
  operation: ActionExecutionOperation;
  dependencies?: ActionExecutionDependencies;
  resolveHook: RecordHookResolver;
  normalizeRecord?: (record: AnyRecord) => AnyRecord;
}

export interface RecordHookPreResult {
  record: AnyRecord;
  report: ActionExecutionReport;
  terminalCause?: unknown;
}

/** Server-owned save operation, independent of the hook phase being invoked. */
export interface RecordHookPreContext {
  readonly operation: 'create' | 'update' | 'delete';
}

export interface RecordHookPostSyncResult {
  record: AnyRecord;
  /** Highest valid revision from applied record-returning hooks in this phase. */
  committedRevision?: number;
  /**
   * Isolated overlay of the committing result and subsequent applied record
   * results. May be partial; callers must obtain the committed base from storage.
   */
  committedRecord?: AnyRecord;
  response: AnyRecord;
  report: ActionExecutionReport;
  terminalCause?: unknown;
}

export interface RecordHookDispatchResult {
  report: ActionExecutionReport;
}

export class RecordHookConfigurationError extends Error {
  readonly _tag = 'RecordHookConfigurationError';
  readonly code = 'invalid-hook-configuration';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = this._tag;
  }
}

function invalidConfiguration(mode: string, phase: string): never {
  throw new RecordHookConfigurationError(`Invalid ${phase} hook configuration for ${mode}.`);
}

function hookOptions(hook: unknown): AnyRecord {
  const options = lodash.get(hook, 'options') as unknown;
  return options && typeof options === 'object' && !Array.isArray(options) ? (options as AnyRecord) : {};
}

function configuredDefinitions(recordType: unknown, mode: string, phase: string): RecordHookDefinition[] {
  const configured = lodash.get(recordType, `hooks.${mode}.${phase}`) as unknown;
  if (configured === undefined) {
    return [];
  }
  if (!Array.isArray(configured)) {
    invalidConfiguration(mode, phase);
  }
  return configured as RecordHookDefinition[];
}

function parseHookDefinition(
  hook: RecordHookDefinition,
  mode: string,
  phase: ActionExecutionPhase,
  index: number,
  seenIds: Set<string>,
  resolveHook: RecordHookResolver
): { hook: RecordHookDefinition; actionId: string; index: number } {
  if (!hook || typeof hook !== 'object' || Array.isArray(hook)) {
    invalidConfiguration(mode, phase);
  }
  const expression = String(lodash.get(hook, 'function') ?? '').trim();
  if (!expression) {
    invalidConfiguration(mode, phase);
  }
  const actionId = resolveActionId(lodash.get(hook, 'id'), mode, phase, index, expression);
  if (seenIds.has(actionId)) {
    throw new RecordHookConfigurationError(`Duplicate ${phase} hook id '${actionId}' for ${mode}.`);
  }
  validateActionExecutionPolicy(hook.execution);
  resolveHook(hook, mode, phase);
  // Validate explicit nested declarations before invoking any parent operation
  // (notably sending email or enqueueing a trigger).
  for (const key of ['hooks', 'onNotifySuccess'] as const) {
    const nested = hook.options?.[key];
    if (nested === undefined) continue;
    if (!Array.isArray(nested)) invalidConfiguration(mode, phase);
    const nestedIds = new Set<string>();
    nested.forEach((child, childIndex) => parseHookDefinition(child, mode, phase, childIndex, nestedIds, resolveHook));
  }
  if (hook.options?.triggerConfiguration !== undefined)
    parseHookDefinition(
      hook.options.triggerConfiguration as RecordHookDefinition,
      mode,
      phase,
      0,
      new Set(),
      resolveHook
    );
  seenIds.add(actionId);
  return { hook, actionId, index };
}

/**
 * Resolve one configured phase into ordered action identities, rejecting
 * malformed definitions, unknown policies, and duplicate identifiers. The
 * caller decides whether to execute or merely validate the result.
 */
function planPhase(
  recordType: unknown,
  mode: string,
  phase: ActionExecutionPhase,
  resolveHook: RecordHookResolver
): Array<{ hook: RecordHookDefinition; actionId: string; index: number }> {
  const hooks = configuredDefinitions(recordType, mode, phase);
  const seenIds = new Set<string>();
  return hooks.map((hook, index) => parseHookDefinition(hook, mode, phase, index, seenIds, resolveHook));
}

/**
 * Prevalidate every selected mode before a save starts, so malformed hook
 * configuration fails ahead of any side effect.
 */
export function validateRecordHookConfiguration(
  recordType: unknown,
  modes: readonly string[],
  resolveHook: RecordHookResolver
): void {
  for (const mode of modes) {
    planPhase(recordType, mode, 'pre', resolveHook);
  }
}

export class RecordHookCoordinator {
  private readonly options: RecordHookCoordinatorOptions;

  constructor(options: RecordHookCoordinatorOptions) {
    this.options = options;
  }

  private get dependencies(): ActionExecutionDependencies {
    return this.options.dependencies ?? {};
  }

  private phaseContext(mode: string, phase: ActionExecutionPhase): ActionExecutionContext {
    return createPhaseContext(this.options.operation, phase, this.dependencies, mode as ActionExecutionMode);
  }

  private append(report: ActionExecutionReport): void {
    this.options.operation.reports.push(report);
    if (report.context.phase === 'pre') {
      this.options.operation.completedThrough = 'pre';
    } else if (report.context.phase === 'postSync') {
      this.options.operation.completedThrough = 'postSync';
    } else if (report.context.phase === 'post') {
      this.options.operation.completedThrough = 'post-dispatch';
    }
  }

  private normalizeRecord(record: unknown, requireRecord = false): AnyRecord {
    if (this.options.normalizeRecord === undefined && !requireRecord) {
      return record as AnyRecord;
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('Record hook did not return a record');
    }
    const candidate = record as AnyRecord;
    return this.options.normalizeRecord?.(candidate) ?? candidate;
  }

  /**
   * Build the generic actions for one phase. `invoke` supplies the legacy
   * calling convention; the mutable cancellation cell lets the adapter report
   * whether the value it returned can actually be cancelled.
   */
  private actions(
    recordType: unknown,
    mode: string,
    phase: ActionExecutionPhase,
    invoke: (hook: RecordHookDefinition, index: number) => unknown
  ): ActionExecutionAction[] {
    return planPhase(recordType, mode, phase, this.options.resolveHook).map(({ hook, actionId, index }) => {
      return this.action(hook, actionId, mode, phase, index, invoke);
    });
  }

  private action(
    hook: RecordHookDefinition,
    actionId: string,
    mode: string,
    phase: ActionExecutionPhase,
    index: number,
    invoke: (hook: RecordHookDefinition, index: number) => unknown
  ): ActionExecutionAction {
    const cancellation = { value: true };
    return {
      actionId,
      mode: mode as ActionExecutionMode,
      phase,
      index,
      policy: hook.execution,
      cooperativeCancellation: () => cancellation.value,
      invoke: () =>
        legacyHookToEffect(() => invoke(hook, index), cancellation, {
          runWork: this.dependencies.runLegacyWork
            ? operation => this.dependencies.runLegacyWork!(operation)
            : undefined,
          retain: work => this.dependencies.supervisor?.track?.(work),
        }),
    };
  }

  /**
   * Detached hooks historically skipped a malformed entry and continued with
   * later entries. Save-time prevalidation covers configured pre hooks, while
   * malformed postSync and detached entries retain their per-entry compatibility
   * behaviour. This path preserves that behaviour for the public fire-and-forget
   * method.
   */
  private detachedActions(
    recordType: unknown,
    mode: string,
    invoke: (hook: RecordHookDefinition, index: number) => unknown,
    include: (hook: RecordHookDefinition) => boolean = () => true,
    recovering = false
  ): ActionExecutionAction[] {
    const configured = lodash.get(recordType, `hooks.${mode}.post`) as unknown;
    if (!Array.isArray(configured)) {
      return [];
    }
    const seenIds = new Set<string>();
    const actions: ActionExecutionAction[] = [];
    configured.forEach((hook, index) => {
      try {
        if (!include(hook)) return;
        const parsed = parseHookDefinition(
          hook as RecordHookDefinition,
          mode,
          'post',
          index,
          seenIds,
          this.options.resolveHook
        );
        actions.push(this.action(parsed.hook, parsed.actionId, mode, 'post', parsed.index, invoke));
      } catch (error) {
        // A missing operation must not acknowledge a durable intent during startup or deployment.
        if (recovering) throw error;
        const fields: Record<string, unknown> = {
          execution_id: this.options.operation.executionId,
          hook_mode: mode,
          hook_phase: 'post',
          action_index: index,
          failure_kind: 'configuration',
          failure_code: 'invalid-hook-configuration',
        };
        if (this.options.operation.requestId) {
          fields.request_id = this.options.operation.requestId;
        }
        if (this.options.operation.recordOid) {
          fields.record_oid = this.options.operation.recordOid;
        }
        this.dependencies.logger?.warn?.('record_hook_detached_action_skipped', fields);
      }
    });
    return actions;
  }

  async runPre(
    oid: string | null,
    record: AnyRecord,
    recordType: unknown,
    mode: string,
    user: unknown
  ): Promise<RecordHookPreResult> {
    // Each hook receives the record produced by the previous one.
    let currentRecord = this.normalizeRecord(record);
    const operationMode = this.options.operation.mode;
    const hookContext: RecordHookPreContext = Object.freeze({
      operation: operationMode === 'onCreate' ? 'create' : operationMode === 'onDelete' ? 'delete' : 'update',
    });
    const actions = this.actions(recordType, mode, 'pre', hook => {
      const fn = this.options.resolveHook(hook, mode, 'pre');
      // Keep the fifth response slot aligned with postSync; pre has no response.
      return fn(oid, currentRecord, hookOptions(hook), user, undefined, hookContext);
    });
    const context = this.phaseContext(mode, 'pre');
    const outcome = await Effect.runPromise(
      runSequentialActionPlan(actions, context, this.dependencies, value => {
        currentRecord = this.normalizeRecord(value);
      })
    );
    this.append(outcome.report);
    return { record: currentRecord, report: outcome.report, terminalCause: outcome.terminalCause };
  }

  async runPostSync(
    oid: string | null,
    record: AnyRecord,
    recordType: unknown,
    mode: string,
    user: unknown,
    initialResponse: AnyRecord
  ): Promise<RecordHookPostSyncResult> {
    let currentRecord = this.normalizeRecord(record);
    let response = initialResponse;
    let committedRevision: number | undefined;
    let committedRecord: AnyRecord | undefined;
    // Each hook is handed its own clone of the response so far, and keeps that
    // same clone across retries. Hooks are allowed to mutate it in place.
    const hookInputs = new Map<number, AnyRecord>();
    const actions = this.actions(recordType, mode, 'postSync', (hook, index) => {
      const fn = this.options.resolveHook(hook, mode, 'postSync');
      let hookInput = hookInputs.get(index);
      if (hookInput === undefined) {
        hookInput = lodash.cloneDeep(response) as AnyRecord;
        hookInputs.set(index, hookInput);
      }
      return fn(oid, currentRecord, hookOptions(hook), user, hookInput);
    });

    const hooks = configuredDefinitions(recordType, mode, 'postSync');
    // A hook that returns the wrong shape fails its own action, so the phase
    // stops here and the partial report is still reported to the caller.
    const applyResult = (value: unknown, index: number): void => {
      const options = hookOptions(hooks[index]);
      const returnType = options.returnType === undefined ? 'record' : options.returnType;
      if (returnType === 'record') {
        currentRecord = this.normalizeRecord(value, true);
        // Keep this separate from currentRecord: a later hook may return a
        // partial replacement or an older snapshot. Only applied results count.
        if (
          isRecordRevision(currentRecord.revision) &&
          (committedRevision === undefined || currentRecord.revision > committedRevision)
        ) {
          committedRevision = currentRecord.revision;
          committedRecord = lodash.cloneDeep(currentRecord);
        } else if (committedRecord) {
          // Match the save boundary's top-level replacement semantics without
          // changing currentRecord or the input passed to the next hook.
          for (const [key, value] of Object.entries(currentRecord)) {
            committedRecord[key] = lodash.cloneDeep(value);
          }
        }
        if (committedRecord) committedRecord.revision = committedRevision;
      } else if (value && typeof value === 'object') {
        response = mergeLegacyHookResponse(response, value as AnyRecord);
      }
      response = mergeWorkspaceFields(response, hookInputs.get(index));
    };

    const context = this.phaseContext(mode, 'postSync');
    const outcome = await Effect.runPromise(runSequentialActionPlan(actions, context, this.dependencies, applyResult));
    this.append(outcome.report);
    return {
      record: currentRecord,
      committedRevision,
      committedRecord,
      response,
      report: outcome.report,
      terminalCause: outcome.terminalCause,
    };
  }

  async recoverSavedRevisionPost(
    oid: string,
    record: AnyRecord,
    recordType: unknown,
    mode: string,
    user: unknown,
    revision: number
  ): Promise<void> {
    const actions = this.detachedActions(
      recordType,
      mode,
      hook =>
        this.options.resolveHook(hook, mode, 'post')(
          oid,
          this.normalizeRecord(record),
          hookOptions(hook),
          user,
          revision
        ),
      hook => hookOptions(hook).includeSavedRevision === true,
      true
    );
    const outcome = await Effect.runPromise(
      runSequentialActionPlan(actions, this.phaseContext(mode, 'post'), this.dependencies, () => {})
    );
    if (outcome.report.status === 'failed') {
      throw outcome.terminalCause ?? new Error('Saved revision hook failed.');
    }
  }

  dispatchPost(
    oid: string | null,
    record: AnyRecord,
    recordType: unknown,
    mode: string,
    user: unknown,
    savedRevision?: number,
    excludeSavedRevisionHooks = false
  ): RecordHookDispatchResult {
    const normalizedRecord = this.normalizeRecord(record);
    const actions = this.detachedActions(
      recordType,
      mode,
      hook => {
        const fn = this.options.resolveHook(hook, mode, 'post');
        const options = hookOptions(hook);
        return lodash.get(options, 'includeSavedRevision') === true
          ? fn(oid, normalizedRecord, options, user, savedRevision)
          : fn(oid, normalizedRecord, options, user);
      },
      hook => !excludeSavedRevisionHooks || hookOptions(hook).includeSavedRevision !== true
    );
    const context = this.phaseContext(mode, 'post');
    const operation = this.options.operation;
    operation.detachedPending = (operation.detachedPending ?? 0) + actions.length;
    operation.detachedResults ??= [];
    const existingCompletion = this.dependencies.onDetachedActionComplete;
    const dispatchDependencies: ActionExecutionDependencies = {
      ...this.dependencies,
      onDetachedActionComplete: (completedContext, result) => {
        existingCompletion?.(completedContext, result);
        operation.detachedResults?.push(result);
        operation.detachedPending = Math.max(0, (operation.detachedPending ?? 1) - 1);
        operation.detachedCompletedAt = result.completedAt;
        if (operation.detachedPending === 0) {
          const onDetachedComplete = operation.onDetachedComplete;
          operation.onDetachedComplete = undefined;
          onDetachedComplete?.();
        }
      },
    };
    const outcome = dispatchDetachedActionPlan(actions, context, dispatchDependencies);
    this.append(outcome.report);
    return { report: outcome.report };
  }
}

/** Only the legacy response-field whitelist is merged back into the response. */
function mergeLegacyHookResponse(response: AnyRecord, returned: AnyRecord): AnyRecord {
  const merged: AnyRecord = { ...response };
  if (typeof returned.success === 'boolean') {
    merged.success = returned.success;
  }
  if (typeof returned.message === 'string') {
    merged.message = returned.message;
  }
  if (Object.hasOwn(returned, 'data')) {
    merged.data = returned.data;
  }
  if (Object.hasOwn(returned, 'metadata')) {
    merged.metadata = returned.metadata;
  }
  return merged;
}

/** Workspace fields are read back from the response clone the hook mutated. */
function mergeWorkspaceFields(response: AnyRecord, hookInput: AnyRecord | undefined): AnyRecord {
  if (!hookInput) {
    return response;
  }
  const merged: AnyRecord = { ...response };
  if (typeof hookInput.workspaceOid === 'string' && hookInput.workspaceOid.trim()) {
    merged.workspaceOid = hookInput.workspaceOid;
  }
  if (Object.hasOwn(hookInput, 'workspaceData')) {
    merged.workspaceData = hookInput.workspaceData;
  }
  return merged;
}
