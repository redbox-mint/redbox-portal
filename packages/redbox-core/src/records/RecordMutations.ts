import { isPromise } from 'node:util/types';
import { cloneDeep } from 'lodash';
import {
  type ILogger,
  isRecordRevision,
  type RecordSaveProblemKind,
  RECORD_VALIDATION_REFERENCE_PATTERN,
} from '@researchdatabox/sails-ng-common';
import type { RecordModel } from '../model/storage/RecordModel';
import { emitRecordConcurrencyEvent } from '../RecordConcurrencyObservability';
import {
  createRecordSaveContext,
  recordSaveProblem,
  type RecordSaveResponse,
  RecordSaveTracker,
} from '../RecordSaveResponse';
import type {
  InternalRecomputableMutationOptions,
  InternalRecordMutationAuthorization,
  RecordsService,
} from '../RecordsService';
import { INITIAL_RECORD_REVISION } from '../RecordStorageConcurrency';
import { withoutRuntimeRecordProperties } from '../related-records/runtime-record';

type AnyRecord = Record<string, unknown>;
type MutationOwner = Pick<RecordsService, 'getMeta' | 'updateMetaInternal'> & {
  readonly log: Pick<ILogger, 'info' | 'warn'>;
};

const INTERNAL_RECORD_WRITER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const INTERNAL_RECORD_MUTATION_MAX_ATTEMPTS = 3;

export function internalWriterId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const kind = descriptors.kind && 'value' in descriptors.kind ? descriptors.kind.value : undefined;
  const rawId = descriptors.id && 'value' in descriptors.id ? descriptors.id.value : undefined;
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  return kind === 'service' && INTERNAL_RECORD_WRITER_ID_PATTERN.test(id) ? id : undefined;
}

export function internalAuthorizationKind(value: unknown): InternalRecordMutationAuthorization['kind'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'kind');
  const kind = descriptor && 'value' in descriptor ? descriptor.value : undefined;
  return kind === 'service' || kind === 'record-edit' ? kind : undefined;
}

export function internalMutationFailure(
  oid: string,
  kind: RecordSaveProblemKind,
  code: string,
  causedByRequestId?: string,
  expectedRevision?: number
): RecordSaveResponse {
  const tracker = new RecordSaveTracker(
    createRecordSaveContext({
      routeFamily: 'internal',
      operation: 'update',
      concurrency: {
        entityTagSupplied: false,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        resolution: 'internal',
        ...(causedByRequestId ? { resolutionOfRequestId: causedByRequestId } : {}),
      },
    })
  );
  tracker.result.oid = RECORD_VALIDATION_REFERENCE_PATTERN.test(oid) ? oid : '';
  tracker.recordPrimaryNotApplied(
    recordSaveProblem(kind, 'pre-save', `@record-save-${code}`, code)
  );
  return tracker.toResponse();
}

export function isUsableRecordSnapshot(value: unknown): value is AnyRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as AnyRecord;
  const isObjectSection = (section: unknown): section is AnyRecord =>
    !!section && typeof section === 'object' && !Array.isArray(section);
  // Classification may skip form validation only when storage supplied the
  // two sections needed to compare the complete business/form candidate.
  return isObjectSection(snapshot.metadata) && isObjectSection(snapshot.metaMetadata);
}

export function recordRevision(record: AnyRecord | undefined): number | undefined {
  if (!record) return undefined;
  if (record.revision === undefined) return INITIAL_RECORD_REVISION;
  return isRecordRevision(record.revision) ? record.revision : undefined;
}

function isInternalRevisionConflict(response: RecordSaveResponse): boolean {
  return (
    response.outcome === 'not-saved' &&
    response.problems.some(problem => problem.issues.some(issue => issue.code === 'record-revision-stale'))
  );
}

/** Recompute only from fresh snapshots. The snapshot writer owns each save and its request ID. */
export async function mutateMetaInternal(
  owner: MutationOwner,
  options: InternalRecomputableMutationOptions
): Promise<RecordSaveResponse> {
  const rawOid = options?.oid;
  const oid = typeof rawOid === 'string' ? rawOid.trim() : '';
  const writerId = internalWriterId(options?.actor);
  const authorization = internalAuthorizationKind(options?.authorization);
  const mutate = options?.mutate;
  const retry = options?.retry;
  const maxAttempts = retry === undefined ? 1 : retry?.maxAttempts;
  let causedByRequestId = options?.causedByRequestId;
  if (
    !RECORD_VALIDATION_REFERENCE_PATTERN.test(oid) ||
    !writerId ||
    !authorization ||
    typeof mutate !== 'function' ||
    (retry !== undefined && (retry?.idempotent !== true || retry.recomputable !== true)) ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > INTERNAL_RECORD_MUTATION_MAX_ATTEMPTS
  ) {
    return internalMutationFailure(oid, 'system', 'internal-record-mutation-contract-invalid', causedByRequestId);
  }

  const { triggerPreSaveTriggers, triggerPostSaveTriggers } = options;
  // Keep one private snapshot, even when a writer mutates its own attempt.
  const models = cloneDeep({ brand: options.brand, user: options.user });
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let snapshot: RecordModel;
    try {
      const loaded = await owner.getMeta(oid);
      if (!isUsableRecordSnapshot(loaded)) {
        return internalMutationFailure(
          oid,
          'system',
          'internal-record-snapshot-unavailable',
          causedByRequestId
        );
      }
      snapshot = withoutRuntimeRecordProperties(loaded);
    } catch {
      return internalMutationFailure(oid, 'system', 'internal-record-snapshot-unavailable', causedByRequestId);
    }

    const revision = recordRevision(snapshot);
    if (revision === undefined || String(snapshot.redboxOid ?? '').trim() !== oid) {
      return internalMutationFailure(
        oid,
        'system',
        'internal-record-mutation-contract-invalid',
        causedByRequestId,
        revision
      );
    }

    let candidate: AnyRecord;
    try {
      const computed = mutate.call(options, snapshot);
      if (isPromise(computed)) {
        // Reject asynchronous mutations immediately, but observe any later rejection.
        Promise.prototype.then.call(computed, undefined, () => undefined);
        throw new TypeError('Internal mutations must be synchronous.');
      }
      if (!isUsableRecordSnapshot(computed)) {
        throw new TypeError('Internal mutation did not return a complete record candidate.');
      }
      candidate = withoutRuntimeRecordProperties(computed);
    } catch {
      return internalMutationFailure(
        oid,
        'processing',
        'internal-record-mutation-compute-failed',
        causedByRequestId,
        revision
      );
    }
    if (String(candidate.redboxOid ?? '').trim() !== oid) {
      return internalMutationFailure(
        oid,
        'system',
        'internal-record-mutation-contract-invalid',
        causedByRequestId,
        revision
      );
    }
    // Revision is server-owned. The recompute callback cannot copy, clear,
    // or manufacture a different expected revision.
    candidate.revision = revision;

    const response = await owner.updateMetaInternal({
      actor: { kind: 'service', id: writerId },
      authorization: { kind: authorization },
      mutationClass: 'full-record',
      oid,
      record: candidate,
      ...cloneDeep(models),
      triggerPreSaveTriggers,
      triggerPostSaveTriggers,
      causedByRequestId,
    });
    const revisionConflict = isInternalRevisionConflict(response);
    if (revisionConflict) {
      emitRecordConcurrencyEvent({
        kind: 'internal-retry',
        routeFamily: 'internal',
        writeKind: 'update',
        phase: 'persistence',
        outcome: attempt === maxAttempts ? 'exhausted' : 'attempted',
        mode: response.concurrency?.mode,
        expectedRevision: revision,
        currentRevision: response.concurrency?.currentRevision ?? response.concurrency?.revision,
        precondition: 'stale',
        problemKind: 'conflict',
        problemCode: 'record-revision-stale',
        resolution: 'internal',
      }, owner.log);
    }
    if (!revisionConflict || attempt === maxAttempts) {
      return response;
    }
    causedByRequestId = response.requestId;
  }

  return internalMutationFailure(
    oid,
    'system',
    'internal-record-mutation-contract-invalid',
    causedByRequestId
  );
}

function grantList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return typeof value === 'string' ? [value] : [];
}

export async function provideUserAccessAndRemovePendingAccess(
  owner: Pick<RecordsService, 'mutateMetaInternal'>,
  oid: string,
  userid: unknown,
  pendingValue: unknown
): Promise<RecordSaveResponse> {
  if (
    typeof oid !== 'string' ||
    !RECORD_VALIDATION_REFERENCE_PATTERN.test(oid) ||
    typeof userid !== 'string' ||
    !userid ||
    userid !== userid.trim() ||
    typeof pendingValue !== 'string' ||
    !pendingValue.trim()
  ) {
    return internalMutationFailure(
      typeof oid === 'string' ? oid : '',
      'system',
      'internal-record-mutation-contract-invalid'
    );
  }
  return owner.mutateMetaInternal({
    actor: { kind: 'service', id: 'UsersService.assignPendingRecordAccess' },
    authorization: { kind: 'service' },
    oid,
    triggerPreSaveTriggers: false,
    triggerPostSaveTriggers: false,
    mutate: snapshot => {
      const authorization: unknown = snapshot.authorization;
      if (!authorization || typeof authorization !== 'object' || Array.isArray(authorization)) return snapshot;
      const grants = authorization as AnyRecord;
      const rewrite = (pendingName: 'editPending' | 'viewPending', accessName: 'edit' | 'view'): void => {
        const pending = grantList(grants[pendingName]);
        if (!pending.includes(pendingValue)) return;

        grants[pendingName] = pending.filter(value => value !== pendingValue);
        const access = grantList(grants[accessName]);
        if (!access.includes(userid)) grants[accessName] = [...access, userid];
      };
      rewrite('editPending', 'edit');
      rewrite('viewPending', 'view');
      return snapshot;
    },
    retry: {
      idempotent: true,
      recomputable: true,
      maxAttempts: INTERNAL_RECORD_MUTATION_MAX_ATTEMPTS,
    },
  });
}
