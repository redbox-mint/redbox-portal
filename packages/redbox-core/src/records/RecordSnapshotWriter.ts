import { RECORD_VALIDATION_REFERENCE_PATTERN } from '@researchdatabox/sails-ng-common';
import { cloneDeep } from 'lodash';
import type { RecordModel } from '../model/storage/RecordModel';
import type { BrandingModel } from '../model/storage/BrandingModel';
import {
  createRecordSaveContext,
  isRecordSaveContext,
  type RecordSaveContext,
  type RecordSaveResponse,
} from '../RecordSaveResponse';
import type { InternalRecordSnapshotSaveOptions, RecordMetadataSubmission, RecordsService } from '../RecordsService';
import { issueInternalRecordSchemaAuthorizationCapability } from '../services/internal-record-schema-authorization';
import { stageName } from './RecordCreateAuthorization';
import {
  internalAuthorizationKind,
  internalMutationFailure,
  internalWriterId,
  isUsableRecordSnapshot,
  recordRevision,
} from './RecordMutations';

type AnyRecord = Record<string, unknown>;
type SnapshotOwner = Pick<RecordsService, 'getMeta' | 'hasEditAccess'> & {
  readonly branding: {
    getBrandById(id: string): BrandingModel | null | undefined;
    getBrand(name: string): BrandingModel | null | undefined;
  };
  updateMeta(
    brand: BrandingModel,
    oid: string,
    record: AnyRecord,
    user: AnyRecord,
    triggerPreSaveTriggers: boolean,
    triggerPostSaveTriggers: boolean,
    targetStep: unknown,
    submission: RecordMetadataSubmission | undefined,
    context: RecordSaveContext,
    internalAuthorizationCapability: unknown,
    maintenance: boolean,
    enforceWorkflowGuards: boolean,
    transferResponsibilityRole: string | undefined
  ): Promise<RecordSaveResponse>;
};

function recordObject(value: unknown): AnyRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : {};
}

function resolveBrand(owner: SnapshotOwner, id: string, supplied: unknown): BrandingModel | undefined {
  if (!id) return undefined;
  const suppliedId = String(recordObject(supplied).id ?? '').trim();
  if (suppliedId) return suppliedId === id ? (supplied as BrandingModel) : undefined;
  return owner.branding.getBrandById(id) ?? owner.branding.getBrand(id) ?? undefined;
}

/** Save once against the candidate revision. The reload is for authorization only. */
export async function updateMetaInternal(
  owner: SnapshotOwner,
  options: InternalRecordSnapshotSaveOptions
): Promise<RecordSaveResponse> {
  const rawOid = options?.oid;
  const oid = typeof rawOid === 'string' ? rawOid.trim() : '';
  const writerId = internalWriterId(options?.actor);
  const authorization = internalAuthorizationKind(options?.authorization);
  const mutationClass = options?.mutationClass;
  const operation = options?.operation;
  const causedByRequestId = options?.causedByRequestId;
  const source = recordObject(options?.record);
  const candidate = cloneDeep(source);
  // cloneDeep already evaluated enumerable getters. Capture hidden or inherited
  // revisions as data too, so validation and the writer see the same value.
  if (!Object.hasOwn(candidate, 'revision') && 'revision' in source) {
    Object.defineProperty(candidate, 'revision', {
      value: source.revision,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  const expectedRevision = recordRevision(candidate);
  const failure = (kind: 'system' | 'authorization', code: string) =>
    internalMutationFailure(oid, kind, code, causedByRequestId, expectedRevision);
  if (
    !RECORD_VALIDATION_REFERENCE_PATTERN.test(oid) ||
    !writerId ||
    !authorization ||
    (mutationClass !== 'full-record' && mutationClass !== 'transition' && mutationClass !== 'external-side-effect') ||
    !isUsableRecordSnapshot(candidate) ||
    expectedRevision === undefined ||
    (mutationClass === 'transition') !== (operation === 'transition') ||
    String(candidate.redboxOid ?? '').trim() !== oid
  ) {
    return failure('system', 'internal-record-mutation-contract-invalid');
  }

  // Trust belongs to the original context. Only detach the caller's mutable payloads.
  const {
    context, metadataMode, triggerPreSaveTriggers, triggerPostSaveTriggers,
    maintenance, enforceWorkflowGuards, transferResponsibilityRole,
  } = options;
  const suppliedContext = isRecordSaveContext(context) ? context : undefined;
  const { brand: suppliedBrand, user, targetStep, metadata } = cloneDeep({
    brand: options.brand,
    user: recordObject(options.user),
    targetStep: options.targetStep,
    metadata: options.metadata,
  });

  let current: RecordModel | undefined;
  try {
    current = await owner.getMeta(oid);
  } catch {
    current = undefined;
  }
  if (!isUsableRecordSnapshot(current)) {
    return failure('system', 'internal-record-snapshot-unavailable');
  }

  const brand = resolveBrand(owner, String(current.metaMetadata.brandId ?? '').trim(), suppliedBrand);
  if (!brand) {
    return failure('authorization', 'internal-record-brand-unauthorized');
  }
  user.serviceIdentity = writerId;
  const hasUsername = Boolean(String(user.username ?? '').trim());
  if (authorization === 'record-edit') {
    const roles = Array.isArray(user.roles) ? user.roles : [];
    if (!hasUsername || !owner.hasEditAccess(brand, user, roles, current)) {
      return failure('authorization', 'internal-record-mutation-unauthorized');
    }
  } else if (!hasUsername) {
    user.username = `service:${writerId}`;
  }

  return owner.updateMeta(
    brand,
    oid,
    candidate,
    user,
    triggerPreSaveTriggers ?? true,
    triggerPostSaveTriggers ?? true,
    targetStep ?? {},
    metadata === undefined ? undefined : { metadata, mode: metadataMode ?? 'replace' },
    createRecordSaveContext({
      routeFamily: 'internal',
      operation: operation ?? 'update',
      portal: suppliedContext?.portal,
      targetStep: operation === 'transition' ? stageName(targetStep as Parameters<typeof stageName>[0]) : undefined,
      validationOperation: suppliedContext?.validationOperation,
      validationRequestParameters: suppliedContext?.validationRequestParameters,
      validationRuntimeContext: {
        ...suppliedContext?.validationRuntimeContext,
        internalWriterId: writerId,
        internalMutationClass: mutationClass,
      },
      validationBypass: suppliedContext?.validationBypass,
      recordSchemaIfMatch: suppliedContext?.ifMatch,
      concurrency: {
        expectedRevision,
        entityTagSupplied: false,
        resolution: 'internal',
        ...(causedByRequestId ? { resolutionOfRequestId: causedByRequestId } : {}),
      },
    }),
    authorization === 'service' ? issueInternalRecordSchemaAuthorizationCapability() : undefined,
    maintenance === true,
    enforceWorkflowGuards === true,
    authorization === 'service' ? transferResponsibilityRole : undefined
  );
}
