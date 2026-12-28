import _ from 'lodash';
import { excludesGenerationByLifecycle } from '../services/generation/recordLifecycle';
import { projectViewMetadata } from '../ViewFormMetadata';
import { firstValueFrom } from 'rxjs';
import type { Forms } from './Forms';
import type { Services as Prehydrate } from './FormPayloadPrehydrate';
import type { RecordTypes } from '../recordTypes';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordModel } from '../model/storage/RecordModel';
import type { UserModel } from '../model/storage/UserModel';
import type { FormAttributes } from '../persistence/rows';
import type { ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import { recordRepresentationConcurrency } from '../RecordHttpConcurrency';


import { brandRoleNames } from '../BrandRoleAuthorization';
import { GenerationError, type GenerationActorContext } from '../model/generation';
import { issueRouteFormContract, routeFormFingerprint, routeFormFingerprintRecord, routeFormMatches, type RecordRouteForm } from '../RecordRouteForm';
import type { FormRuntimeMeta, GenerationLaunchDefinition, GenerationRuntimeSession, FormRuntimeAction } from '@researchdatabox/sails-ng-common';

interface GenerationBindingServiceLike {
  resolveActions(context: {
    actor: GenerationActorContext;
    brand: BrandingModel;
    user: UserModel;
    record: RecordModel;
    formName?: string;
    mode: 'view' | 'edit';
  }): Promise<FormRuntimeAction[]>;
  resolveCreateLaunches(
    actor: GenerationActorContext,
    targetRecordType: string,
    targetFormName?: string
  ): Promise<GenerationLaunchDefinition[]>;
  resolveTargetSession(
    actor: GenerationActorContext,
    runId: string,
    targetRecordType: string,
    targetFormName?: string
  ): Promise<GenerationRuntimeSession>;
}

type FingerprintRecord = Record<string, unknown>;
export interface FormDeliveryInput {
  readonly generation?: GenerationBindingServiceLike;
  readonly warn?: (message: string) => void;
  readonly forms: Pick<
    Forms,
    'getFormByStartingWorkflowStep' | 'getForm' | 'buildClientFormConfig' | 'discoverValidationOperations'
  >;
  readonly recordTypes: Pick<RecordTypes, 'get'>;
  readonly workflowSteps: Pick<import('./Forms').FormsInput['workflowSteps'], 'getFirst'>;
  readonly prehydrate: Pick<Prehydrate.FormPayloadPrehydrateService, 'build'>;
  readonly reusableFormDefinitions?: ReusableFormDefinitions;
  loadRecord(oid: string): Promise<RecordModel | null>;
  canView(brand: BrandingModel, user: UserModel | undefined, record: RecordModel): Promise<boolean>;
  canEdit(brand: BrandingModel, user: UserModel | undefined, record: RecordModel): Promise<boolean>;
  fingerprint(record: FingerprintRecord, type: FingerprintRecord, form: FormAttributes): Promise<string | undefined>;
}
export interface FormDeliveryRequest {
  readonly brand: BrandingModel;
  readonly user?: UserModel;
  readonly recordType?: string;
  readonly oid?: string | null;
  readonly edit: boolean;
  readonly formName?: string;
  readonly targetStep?: string;
  readonly portal?: string;
  readonly generationRunId?: string;
  /** A read-only target requires an explicit view request, never the default mode. */
  readonly explicitGenerationView?: boolean;
  readonly rowEdits?: boolean;
  readonly rows?: (data: Awaited<ReturnType<Forms['buildClientFormConfig']>>, record: RecordModel | null) => Promise<object>;
  readonly figshare?: (roles?: readonly string[]) => Promise<boolean>;
  readonly grants?: {
    read(oid: string, formName: string): Promise<RecordRouteForm | undefined>;
    store(grant: RecordRouteForm): Promise<void>;
    allowed(record: RecordModel, formName: string, targetStep?: string): Promise<boolean>;
  };
  contextVariables(record: RecordModel | null): Record<string, string>;
}
export class FormGrantStoreError extends Error {
  constructor() {
    super('Error getting form definition');
  }
}

export class FormDeliveryError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

/** The shared browser form operation; transport envelopes remain in each host. */
export async function deliverForm(input: FormDeliveryInput, request: FormDeliveryRequest) {
  const { brand, user, recordType, edit, formName, targetStep } = request;
  const oid = request.oid || null;
  let form: FormAttributes | null;
  let record: RecordModel | null = null;
  let grant: RecordRouteForm | undefined;
  if (!oid) {
    form = await firstValueFrom(input.forms.getFormByStartingWorkflowStep(brand, recordType ?? '', edit));
    if (_.isEmpty(form)) throw new FormDeliveryError(500, `Error, getting form for record type: ${recordType}`);
  } else {
    record = await input.loadRecord(oid);
    if (_.isEmpty(record)) throw new FormDeliveryError(404, 'missing-record', 'missing-record');
    // Brand isolation is independent of named-user/role access to the object.
    if (
      !(await (edit ? input.canEdit : input.canView)(brand, user, record)) ||
      String(record.metaMetadata?.brandId ?? '') !== String(brand.id)
    ) {
      throw new FormDeliveryError(403, 'view-error-no-permissions', 'view-error-no-permissions');
    }
    const authoritative = String(record.metaMetadata?.form ?? '').trim();
    if (!authoritative) throw new FormDeliveryError(500, `The authoritative form is unavailable for OID: ${oid}`);
    if (formName?.trim() && formName.trim() !== authoritative) {
      const selected = formName.trim();
      try {
        grant = edit ? await request.grants?.read(oid, selected) : undefined;
      } catch {
        throw new FormGrantStoreError();
      }
      if (!grant || grant.formName !== selected || grant.brandId !== String(brand.id) ||
          grant.username !== user?.username || !routeFormMatches(record, grant) ||
          !await request.grants!.allowed(record, selected, targetStep)) {
        throw new FormDeliveryError(409, 'form-definition-changed', 'form-definition-changed');
      }
    }
    form = await input.forms.getForm(brand, grant?.formName ?? authoritative, edit, '', record);
    if (_.isEmpty(form)) throw new FormDeliveryError(500, `Error, getting form ${formName} for OID: ${oid}`);
  }
  if (grant && form?.name !== grant.formName) {
    throw new FormDeliveryError(409, 'form-definition-changed', 'form-definition-changed');
  }
  const configuration = form?.configuration;
  if (!form || !configuration) {
    throw new FormDeliveryError(
      500,
      `Form configuration not found for form ${formName}, record type ${recordType}, oid ${oid}`,
    );
  }
  const contextVariables = request.contextVariables(record);
  const userRoles = brandRoleNames(brand, user);
  const data = await input.forms.buildClientFormConfig(
    configuration,
    edit ? 'edit' : 'view',
    userRoles,
    record?.metadata ?? null,
    input.reusableFormDefinitions,
    String(brand.name ?? ''),
    contextVariables,
    user ? { user, brand, record: record ?? undefined, portal: request.portal } : undefined,
    false,
    false,
    { existingRecordPresentation: !!record },
  );
  const validationOperations = await input.forms.discoverValidationOperations({
    brand,
    form,
    recordType: String(record?.metaMetadata?.type ?? recordType ?? configuration.type ?? ''),
    record,
    routeFormContract: grant ? issueRouteFormContract(grant) : undefined,
    user,
    editable: edit,
    targetStep,
  });
  const prehydrate = await input.prehydrate.build({ branding: brand, formConfig: data });
  const name = String(record?.metaMetadata?.type ?? recordType ?? configuration.type ?? '').trim();
  const authoritativeType = String(record?.metaMetadata?.type ?? configuration.type ?? '').trim();
  const type = await firstValueFrom(input.recordTypes.get(brand, name));
  let fingerprintRecord: FingerprintRecord;
  if (record) fingerprintRecord = (grant ? routeFormFingerprintRecord(record, grant.formName) : record) as unknown as FingerprintRecord;
  else {
    const step = await firstValueFrom(input.workflowSteps.getFirst(type)) as { name?: string } | null;
    fingerprintRecord = {
      metaMetadata: {
        brandId: String(brand.id ?? ''),
        type: String(type ? (Reflect.get(type, 'name') ?? name) : name),
        form: String(_.get(step, 'config.form', '')),
      },
      workflow: { stage: String(step?.name ?? '') },
    };
  }
  const fingerprint = await input.fingerprint(fingerprintRecord, type as unknown as FingerprintRecord, form);
  const formFingerprint = grant && fingerprint ? routeFormFingerprint(fingerprint) : fingerprint;
  if (!formFingerprint) throw new Error('The current form concurrency fingerprint could not be generated.');
  if (_.isEmpty(data)) {
    throw new FormDeliveryError(
      500,
      `Failed to get form with name ${formName} and record type ${recordType} and oid ${oid}`,
    );
  }
  const hasEditAccess = !!record && (edit || await input.canEdit(brand, user, record));
  const runtime: FormRuntimeMeta = { generationEnabled: false };
  // Explicit runs must still pass through target validation, including on a restored record.
  if (
    input.generation &&
    (request.generationRunId !== undefined || (record ? !excludesGenerationByLifecycle(record) : edit))
  ) {
    const run = request.generationRunId?.trim();
    try {
      if (request.generationRunId !== undefined && (!run || (!edit && !request.explicitGenerationView) || record ||
          !form.name?.trim() || !name || name !== recordType || (authoritativeType && name !== authoritativeType) ||
          !type || typeof type !== 'object' || !('name' in type) || type.name !== name ||
          (formName !== undefined && formName !== form.name) || targetStep !== undefined))
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Invalid generation target');
      if (!user?.id || !brand.id) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation requires a user');
      const actor: GenerationActorContext = {
        brandId: String(brand.id), branding: brand.name, portal: request.portal ?? '',
        userId: String(user.id), username: user.username, roles: userRoles,
      };
      const selected: FormRuntimeMeta = { generationEnabled: true };
      if (record) {
        selected.runtimeActions = await input.generation.resolveActions({
          actor, brand, user, record, formName: form.name, mode: edit ? 'edit' : 'view',
        });
      } else {
        if (run) selected.generationSession = await input.generation.resolveTargetSession(actor, run, name, form.name);
        if (edit) selected.generationLaunches = await input.generation.resolveCreateLaunches(actor, name, form.name);
      }
      Object.assign(runtime, selected);
    } catch (error) {
      if (request.generationRunId !== undefined) {
        if (error instanceof GenerationError) throw error;
        throw new Error('Generation session lookup failed');
      }
      input.warn?.('Generation controls unavailable');
    }
  }
  let rowMetadata;
  if (edit && request.rowEdits) {
    if (!request.rows) throw new Error('Row proof provider unavailable');
    rowMetadata = await request.rows(data, record);
  }
  let showAdministration = false;
  if (record && hasEditAccess && type && !type.integrationStatus?.action && request.figshare) {
    try {
      showAdministration = await request.figshare(type.integrationStatus?.roles) &&
        (!edit || await input.canView(brand, user, record));
    } catch {
      showAdministration = false;
    }
  }
  if (grant) {
    try {
      await request.grants!.store({ ...grant, fingerprint: formFingerprint });
    } catch {
      throw new FormGrantStoreError();
    }
  }
  const representation = record ? recordRepresentationConcurrency(record) : undefined;
  return {
    data,
    meta: {
      formName: String(form.name ?? record?.metaMetadata?.form ?? formName ?? ''),
      recordType: authoritativeType,
      oid,
      workflow: record?.workflow,
      runtimeContext: {
        user: { roles: userRoles },
        record: {
          type: authoritativeType,
          hasEditAccess,
          ...(!edit && record?.metadata ? { metadata: projectViewMetadata(record.metadata, data) } : {}),
        },
      },
      ...runtime,
      ...rowMetadata,
      ...(showAdministration ? { figshareAdministration: true } : {}),
      contextVariables,
      validationOperations,
      formFingerprint,
      ...(representation?.metadata ?? {}),
    },
    prehydrate,
    headers: representation?.headers,
  };
}
