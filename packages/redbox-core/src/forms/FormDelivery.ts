import { brandRoleNames } from '../BrandRoleAuthorization.js';
import type { FormProjection } from './FormProjection.js';
import { editableFormRowPaths, loadedFormRowProofs, formRowSigner } from '../utilities/FormSaveMetadata.js';
import { projectViewMetadata } from '../ViewFormMetadata.js';
import _ from 'lodash';
import {
  issueRouteFormContract,
  readRouteForm,
  routeFormAllowed,
  routeFormFingerprint,
  routeFormFingerprintRecord,
  routeFormMatches,
  storeRouteForm,
  type RecordRouteForm,
  type RouteFormInputs,
  type RouteFormStore,
} from '../RecordRouteForm.js';
import { hasTransitionRoleAuthorization } from '../records/access.js';
import { firstValueFrom } from 'rxjs';
import type { Forms } from './Forms.js';
import type { Services as Prehydrate } from './FormPayloadPrehydrate.js';
import type { Services as Workflows } from '../workflows/WorkflowSteps.js';
import type { RecordTypes } from '../recordTypes/index.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { RecordModel } from '../model/storage/RecordModel.js';
import type { UserModel } from '../model/storage/UserModel.js';
import type { FormAttributes } from '../persistence/rows/index.js';
import { formGenerationMeta, type FormGenerationInput } from './FormGeneration.js';
import type { FormRuntimeRequestContext, ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import { recordRepresentationConcurrency } from '../RecordHttpConcurrency.js';

type FingerprintRecord = Record<string, unknown>;
export interface RouteFormSession {
  readonly sessionId: string;
  readonly store: RouteFormStore;
  readonly rowKey?: () => Buffer | undefined;
}
export interface FormDeliveryInput {
  readonly projection?: Pick<FormProjection, 'buildEditSaveSchema'>;
  figshareAdministrationEnabled?(name: string): boolean;
  readonly routeForms?: RouteFormInputs;
  readonly generation?: FormGenerationInput;
  readonly forms: Pick<
    Forms,
    'getFormByStartingWorkflowStep' | 'getForm' | 'buildClientFormConfig' | 'discoverValidationOperations'
  >;
  readonly recordTypes: Pick<RecordTypes, 'get'>;
  readonly workflowSteps: Pick<Workflows.WorkflowSteps, 'getFirst'>;
  readonly prehydrate: Pick<Prehydrate.FormPayloadPrehydrateService, 'build'>;
  readonly reusableFormDefinitions?: ReusableFormDefinitions;
  loadRecord(oid: string): Promise<RecordModel | null>;
  canView(brand: BrandingModel, user: UserModel | undefined, record: RecordModel): Promise<boolean>;
  canEdit(brand: BrandingModel, user: UserModel | undefined, record: RecordModel): Promise<boolean>;
  fingerprint(record: FingerprintRecord, type: FingerprintRecord, form: FormAttributes): Promise<string | undefined>;
}
export interface FormDeliveryRequest extends FormRuntimeRequestContext {
  readonly adminSessionRoles?: readonly string[];
  readonly portal?: string;
  readonly routeSession?: RouteFormSession;
  readonly brand: BrandingModel;
  readonly user?: UserModel;
  readonly recordType?: string;
  readonly oid?: string | null;
  readonly edit: boolean;
  readonly rowEdits?: boolean;
  readonly formName?: string;
  readonly targetStep?: string;
  contextVariables(record: RecordModel | null): Record<string, string>;
}
export class FormDeliveryError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message);
  }
}

/** The shared browser form operation; transport envelopes remain in each host. */
export async function deliverForm(input: FormDeliveryInput, request: FormDeliveryRequest) {
  const { brand, user, recordType, edit, formName, targetStep } = request;
  const oid = request.oid || null;
  const session = request.routeSession;
  let grant: RecordRouteForm | undefined;
  let form: FormAttributes | null;
  let record: RecordModel | null = null;
  let hasEditAccess = false;
  if (!oid) {
    form = await firstValueFrom(input.forms.getFormByStartingWorkflowStep(brand, recordType ?? '', edit));
    if (_.isEmpty(form)) throw new FormDeliveryError(500, `Error, getting form for record type: ${recordType}`);
  } else {
    record = await input.loadRecord(oid);
    if (_.isEmpty(record)) throw new FormDeliveryError(404, 'missing-record', 'missing-record');
    if (
      String(record.metaMetadata?.brandId ?? '') !== String(brand.id) ||
      !(await (edit ? input.canEdit : input.canView)(brand, user, record))
    )
      throw new FormDeliveryError(403, 'view-error-no-permissions', 'view-error-no-permissions');
    hasEditAccess = edit || (await input.canEdit(brand, user, record));
    const authoritative = String(record.metaMetadata?.form ?? '').trim();
    if (!authoritative) throw new FormDeliveryError(500, `The authoritative form is unavailable for OID: ${oid}`);
    const requested = formName?.trim();
    if (requested && requested !== authoritative) {
      if (edit && session && user?.username) {
        try {
          grant = await readRouteForm(session.sessionId, user.username, oid, { formName: requested }, session.store);
        } catch {
          throw new FormDeliveryError(500, 'Error getting form definition');
        }
      }
      if (!grant || grant.brandId !== String(brand.id) || !routeFormMatches(record, grant))
        throw new FormDeliveryError(409, 'form-definition-changed', 'form-definition-changed');
      const policy = input.routeForms;
      if (
        !policy ||
        !(await routeFormAllowed(policy, record, requested, step => hasTransitionRoleAuthorization(step, user, brand)))
      )
        throw new FormDeliveryError(409, 'form-definition-changed', 'form-definition-changed');
    }
    form = await input.forms.getForm(brand, grant?.formName ?? authoritative, edit, '', record);
    if (_.isEmpty(form)) throw new FormDeliveryError(500, `Error, getting form ${formName} for OID: ${oid}`);
  }
  const configuration = form?.configuration;
  if (!form || !configuration)
    throw new FormDeliveryError(
      500,
      `Form configuration not found for form ${formName}, record type ${recordType}, oid ${oid}`
    );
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
    user ? { user, brand, portal: request.portal, record: record ?? undefined } : undefined,
    false,
    { existingRecordPresentation: !!record }
  );
  const name = String(record?.metaMetadata?.type ?? configuration.type ?? recordType ?? '').trim();
  const validationOperations = await input.forms.discoverValidationOperations({
    brand,
    form,
    recordType: name,
    record,
    ...(grant ? { routeFormContract: issueRouteFormContract(grant) } : {}),
    user,
    editable: edit,
    targetStep,
  });
  const prehydrate = await input.prehydrate.build({ branding: brand, formConfig: data });
  const resolvedFormName = String(form.name ?? record?.metaMetadata?.form ?? formName ?? '');
  const runtimeMeta = await formGenerationMeta(input.generation, request, record, name, resolvedFormName, userRoles);
  const type = await firstValueFrom(input.recordTypes.get(brand, name));
  let fingerprintRecord: FingerprintRecord;
  if (record)
    fingerprintRecord = (grant
      ? routeFormFingerprintRecord(record, grant.formName)
      : record) as unknown as FingerprintRecord;
  else {
    const step = await firstValueFrom(input.workflowSteps.getFirst(type));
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
  if (!fingerprint) throw new Error('The current form concurrency fingerprint could not be generated.');
  if (_.isEmpty(data))
    throw new FormDeliveryError(
      500,
      `Failed to get form with name ${formName} and record type ${recordType} and oid ${oid}`
    );
  const formFingerprint = grant ? routeFormFingerprint(fingerprint) : fingerprint;
  if (grant && session) {
    try {
      await storeRouteForm(session.sessionId, { ...grant, fingerprint: formFingerprint }, session.store);
    } catch {
      throw new FormDeliveryError(500, 'Error getting form definition');
    }
  }
  // Display only. Each administration operation rechecks the session, brand and current record ACL.
  let figshareAdministration = false;
  const allowed = type?.integrationStatus?.roles;
  if (
    record &&
    type &&
    hasEditAccess &&
    !type.integrationStatus?.action &&
    request.adminSessionRoles?.includes('Admin') &&
    (allowed == null || (Array.isArray(allowed) && allowed.some(role => request.adminSessionRoles?.includes(role))))
  ) {
    try {
      figshareAdministration =
        input.figshareAdministrationEnabled?.(brand.name) === true &&
        (!edit || (await input.canView(brand, user, record)));
    } catch {
      // An unavailable optional integration cannot block the record form.
    }
  }
  const viewMetadata = !edit && record?.metadata ? projectViewMetadata(record.metadata, data) : undefined;
  let rowMetadata;
  if (edit && request.rowEdits) {
    const key = session?.rowKey?.();
    if (record && !key) throw new FormDeliveryError(403, 'A session is required to edit repeatable rows.');
    if (!input.projection) throw new FormDeliveryError(500, 'Form projection unavailable.');
    const schema = await input.projection.buildEditSaveSchema(data, input.reusableFormDefinitions);
    rowMetadata = {
      editableRowPaths: editableFormRowPaths(schema),
      rowProofs:
        record && key ? loadedFormRowProofs(record.metadata, schema, formRowSigner(key, record.redboxOid)) : {},
    };
  }
  const representation = record ? recordRepresentationConcurrency(record) : undefined;
  return {
    data,
    meta: {
      formName: resolvedFormName,
      ...rowMetadata,
      ...(figshareAdministration ? { figshareAdministration: true } : {}),
      recordType: name,
      runtimeContext: {
        user: { roles: userRoles },
        record: { type: name, hasEditAccess, ...(viewMetadata ? { metadata: viewMetadata } : {}) },
      },
      oid,
      workflow: record?.workflow,
      contextVariables,
      validationOperations,
      formFingerprint,
      ...representation?.metadata,
      ...runtimeMeta,
    },
    prehydrate,
    headers: representation?.headers,
  };
}
