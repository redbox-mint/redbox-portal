import { RECORD_VALIDATION_DIAGNOSTIC_CODES } from './RecordValidationDiagnostics';
import { RECORD_VALIDATION_REFERENCE_PATTERN } from '@researchdatabox/sails-ng-common';
import _ from 'lodash';
import { firstValueFrom, type Observable } from 'rxjs';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import type { WorkflowStepModel } from '../model/storage/WorkflowStepModel';
import { hasBrandRole, type BrandRoleLookup } from '../BrandRoleAuthorization';
import type { WorkflowTransitionRule } from '../config/workflow.config';
import { canonicalBrandRole } from '../reporting/authorization';
import type { hasEditAccess, hasTransitionRoleAuthorization } from './access';

type AnyRecord = Record<string, unknown>;
type RecordTypeLike = Partial<RecordTypeModel>;
type WorkflowStepLike = Partial<WorkflowStepModel>;

export interface RecordCreateAuthorizationInput {
  readonly recordTypes: {
    get(brand: BrandingModel, name: string): Observable<RecordTypeLike | null>;
  };
  // Workflow providers expose untyped rows. Validate explicit targets before using their ACLs.
  readonly workflows: {
    getFirst(type: RecordTypeLike): Observable<unknown>;
    get(type: RecordTypeLike, name: string): Observable<unknown>;
  };
  hasEditAccess: typeof hasEditAccess;
  hasTransitionRoleAuthorization: typeof hasTransitionRoleAuthorization;
}

function recordObject(value: unknown): AnyRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : {};
}

export function creatorCanEdit(recordType: RecordTypeLike, namespace: 'record' | 'sails.services.rdmpservice'): boolean {
  const declarations = _.get(recordType, 'hooks.onCreate.pre');
  if (!Array.isArray(declarations)) return false;

  return declarations.some(declaration => {
    const hook = recordObject(declaration);
    const hookFunction = String(hook.function ?? '').trim();
    if (
      hookFunction !== namespace + '.assignPermissions' &&
      hookFunction !== namespace + '.complexAssignPermissions'
    ) {
      return false;
    }

    const options = recordObject(hook.options);
    // A conditional hook cannot be treated as an unconditional create
    // capability before the candidate exists and the hook has run.
    if (String(options.triggerCondition ?? '').trim()) return false;
    const creatorPermissions = String(options.recordCreatorPermissions ?? '').trim();
    return creatorPermissions === 'edit' || creatorPermissions === 'view&edit';
  });
}

export function workflowRoleGrants(
  current: AnyRecord,
  configured: AnyRecord,
  managedRoles: readonly string[] | undefined,
  phase: 'initial' | 'transition'
) {
  const grants = (key: 'viewRoles' | 'editRoles') => {
    const existing = current[key];
    const roles = configured[key];
    // Preserve the legacy precedence of explicit record grants on unconfigured types.
    if (!managedRoles) return existing ?? _.cloneDeep(roles);
    if (phase === 'initial') return _.cloneDeep(roles);
    if (!Array.isArray(roles)) return existing;
    return _.union(
      roles.filter(role => managedRoles.includes(role)),
      Array.isArray(existing) ? existing.filter(role => !managedRoles.includes(role)) : []
    );
  };
  return { viewRoles: grants('viewRoles'), editRoles: grants('editRoles') };
}

/**
 * Project create authorization only from authoritative workflow ACLs and
 * explicit built-in creator permissions. Submitted record authorization is
 * persistence data and must never grant the capability that permits schema
 * compilation or grant persistence.
 */
export function projectAuthorization(
  creatorPermission: (type: RecordTypeLike) => boolean,
  workflowSteps: readonly WorkflowStepLike[],
  recordType?: RecordTypeLike,
  user?: AnyRecord
): AnyRecord {
  const authorization: AnyRecord = {};
  for (const [index, workflowStep] of workflowSteps.entries()) {
    const configured = recordObject(_.get(workflowStep.config, 'authorization'));
    Object.assign(authorization, workflowRoleGrants(
      authorization, configured, recordType?.workflowGuards?.managedRoles, index === 0 ? 'initial' : 'transition'
    ));
  }
  if (recordType && user && creatorPermission(recordType)) {
    const username = String(user.username ?? '').trim();
    if (username) authorization.edit = [username];
  }
  return { authorization };
}

export function stageName(step: WorkflowStepLike | undefined): string | undefined {
  const value = step?.name ?? _.get(step, 'config.workflow.stage');
  const normalized = String(value ?? '').trim();
  return normalized || undefined;
}

export function resolvedWorkflowTargetDiagnostic(step: unknown, expectedName: string) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepNotFound;
  }
  const candidate = step as WorkflowStepLike;
  const name = candidate.name;
  const stepName = typeof name === 'string' ? name.trim() : '';
  if (!RECORD_VALIDATION_REFERENCE_PATTERN.test(stepName) || stepName !== expectedName) {
    return RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepNotFound;
  }
  const config = candidate.config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepReferenceMalformed;
  }
  const form: unknown = Reflect.get(config, 'form');
  if (typeof form !== 'string' || !form.trim()) {
    return RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepFormMissing;
  }
  if (!RECORD_VALIDATION_REFERENCE_PATTERN.test(form.trim())) {
    return RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceMalformed;
  }
  return undefined;
}

export function transitionRule(
  transitions: Record<string, Record<string, WorkflowTransitionRule | true>>,
  source: string | undefined,
  target: string | undefined
) {
  if (source && source === target) return 'stale';
  const rules = source && Object.hasOwn(transitions, source) ? transitions[source] : undefined;
  return rules && target && Object.hasOwn(rules, target) ? rules[target] : undefined;
}

export function guardAllows(
  rule: WorkflowTransitionRule | true | undefined,
  brand: BrandingModel,
  user: AnyRecord,
  lookup: BrandRoleLookup
): boolean {
  return rule === true || (!!rule && hasBrandRole(brand, user, rule.roles, lookup));
}

/**
 * Keep the first value of each decision field without eagerly reading permissions
 * or invoking unrelated getters. Copy descriptors so frozen provider rows stay
 * untouched and callbacks can still inspect the other fields.
 */
function captureStage(value: unknown): unknown {
  function capture(row: unknown, keys: readonly string[]): unknown {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const descriptors = Object.getOwnPropertyDescriptors(row);
    for (const key of keys) {
      if (!(key in row)) continue;
      descriptors[key] = {
        enumerable: descriptors[key]?.enumerable ?? false,
        get: _.once(() => {
          const field: unknown = Reflect.get(row, key);
          return key === 'config' ? capture(field, ['form', 'authorization']) : field;
        }),
      };
    }
    return Object.create(Object.getPrototypeOf(row), descriptors);
  }
  return capture(value, ['name', 'config']);
}

interface CreatePolicy {
  workflowStepName: typeof stageName;
  resolvedWorkflowTargetDiagnostic: typeof resolvedWorkflowTargetDiagnostic;
  allowsTransition(type: RecordTypeLike, source: string | undefined, target: string, brand: BrandingModel, user: AnyRecord): boolean;
  createAuthorizationProjection(steps: WorkflowStepLike[], type: RecordTypeLike, user: AnyRecord): AnyRecord;
}

/** Authorize schema-only create discovery against the same workflow ACL projection as a normal create. */
export async function checkCreateAccess(
  input: RecordCreateAuthorizationInput,
  policy: CreatePolicy,
  brand: unknown,
  user: AnyRecord,
  roles: AnyRecord[],
  recordTypeName: string,
  workflowStepName: string
): Promise<boolean> {
  const brandObj = brand as BrandingModel;
  const normalizedRecordType = String(recordTypeName ?? '').trim();
  const normalizedWorkflowStep = String(workflowStepName ?? '').trim();
  if (!String(brandObj?.id ?? '').trim() || !normalizedRecordType || !normalizedWorkflowStep) return false;

  const recordType = await firstValueFrom(
    input.recordTypes.get(brandObj, normalizedRecordType)
  );
  if (!recordType) return false;
  const initialStages = recordType.workflowGuards?.initialStages;
  if (initialStages && !initialStages.includes(normalizedWorkflowStep)) return false;
  const startingStep = captureStage(await firstValueFrom(input.workflows.getFirst(recordType))) as WorkflowStepLike | null;
  if (!startingStep) return false;
  const workflowSteps: WorkflowStepLike[] = [startingStep];
  const startStage = policy.workflowStepName(startingStep);
  if (normalizedWorkflowStep !== startStage) {
    const targetStep = captureStage(await firstValueFrom(
      input.workflows.get(recordType, normalizedWorkflowStep)
    ));
    if (policy.resolvedWorkflowTargetDiagnostic(targetStep, normalizedWorkflowStep)) return false;
    if (!input.hasTransitionRoleAuthorization(targetStep, user, brandObj)) return false;
    if (!policy.allowsTransition(recordType, startStage, normalizedWorkflowStep, brandObj, user)) {
      return false;
    }
    workflowSteps.push(targetStep as WorkflowStepLike);
  }
  return input.hasEditAccess(
    brandObj,
    user,
    roles,
    policy.createAuthorizationProjection(workflowSteps, recordType, user)
  );
}

/** Authoritative create permissions for injected record and workflow providers. */
export class RecordCreateAuthorization {
  public constructor(private readonly input: RecordCreateAuthorizationInput) {}

  public hasConfiguredRecordCreatorEditPermission(recordType: RecordTypeLike): boolean {
    return creatorCanEdit(recordType, 'record');
  }

  public createAuthorizationProjection(
    workflowSteps: readonly WorkflowStepLike[],
    recordType?: RecordTypeLike,
    user?: AnyRecord
  ): AnyRecord {
    return projectAuthorization(type => this.hasConfiguredRecordCreatorEditPermission(type), workflowSteps, recordType, user);
  }

  public hasCreateAccess(
    brand: unknown,
    user: AnyRecord,
    roles: AnyRecord[],
    recordTypeName: string,
    workflowStepName: string
  ): Promise<boolean> {
    return checkCreateAccess(this.input, {
      workflowStepName: stageName,
      resolvedWorkflowTargetDiagnostic,
      allowsTransition(type, source, target, activeBrand, actor) {
        const transitions = type.workflowGuards?.transitions;
        if (!transitions) return true;
        const rule = transitionRule(transitions, source, target);
        return rule !== 'stale' && guardAllows(rule, activeBrand, actor, canonicalBrandRole);
      },
      createAuthorizationProjection: (steps, type, actor) => this.createAuthorizationProjection(steps, type, actor),
    }, brand, user, roles, recordTypeName, workflowStepName);
  }
}
