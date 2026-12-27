import { FormProjection } from '../../forms/FormProjection';
import { editableFormRowPaths, loadedFormRowProofs, type formRowSigner, FormSaveInputError } from '../../utilities/FormSaveMetadata';
import { GenerationError } from '../../model/generation';
import type { RouteFormPorts } from '../express/routeFormGrants';
import type { HttpRequestContext } from '../context';
import {
  deliverForm,
  FormDeliveryError, FormGrantStoreError, type FormDeliveryRequest,
  type FormDeliveryInput as DomainFormDeliveryInput,
} from '../../forms/FormDelivery';
import type { ContextVariables } from '../../forms/ContextVariables';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { UserModel } from '../../model/storage/UserModel';
import { requestString } from '../requestValues';
import { apiNoCacheHeaders, safeApiVersion } from '../apiResponses';
import { referenceErrors, jsonResult, type ReferenceRequest, type ReferenceResult } from './reference';
export interface FormDeliveryInput {
  readonly log: ConstructorParameters<typeof FormProjection>[0];
  readonly calendarTimeZone?: string;
  readonly routeForms?: RouteFormPorts;
  translateFormError(brand: string, language: string | undefined, key: string): string;
  readonly formAccess?: {
    figshare(context: HttpRequestContext, browser: boolean, roles?: readonly string[]): Promise<boolean>;
    generation?(context: HttpRequestContext, signal: AbortSignal, browser: () => boolean): DomainFormDeliveryInput['generation'];
  };
  readonly delivery: DomainFormDeliveryInput;
  readonly contextVariables: Pick<ContextVariables, 'evaluateContextVariables'>;
}
export interface FormRequestPorts {
  readonly grants?: FormDeliveryRequest['grants'];
  readonly generation?: () => DomainFormDeliveryInput['generation'];
  readonly language?: string;
  sign(oid: string): ReturnType<typeof formRowSigner>;
  figshare(user: UserModel, roles?: readonly string[]): Promise<boolean>;
}

export async function getForm(input: FormDeliveryInput, req: ReferenceRequest, ports: FormRequestPorts): Promise<ReferenceResult> {
  const { actor, brand } = req.context;
  for (const value of [req.query.edit, req.query.formName, req.query.targetStep, req.query.oid, req.query.rowEdits, req.query.generationRunId]) {
    if (value !== undefined && typeof value !== 'string') {
      return referenceErrors(req, 400, [{ detail: 'Invalid form parameter' }]);
    }
  }
  const user = actor
    ? Object.assign(new UserModel(), actor, { roles: actor.roles.map(role => ({ ...role, branding: { id: role.brandId } })) })
    : undefined;
  try {
    const delivery = ports.generation ? { ...input.delivery, generation: ports.generation() } : input.delivery;
    const result = await deliverForm(delivery, {
      brand: Object.assign(new BrandingModel(), brand),
      user,
      recordType: requestString(req.params.name) ?? '',
      oid: requestString(req.params.oid ?? req.query.oid)?.trim() ?? null,
      edit: req.query.edit === 'true',
      formName: requestString(req.query.formName),
      targetStep: requestString(req.query.targetStep),
      portal: req.context.portal,
      generationRunId: requestString(req.query.generationRunId),
      explicitGenerationView: req.query.edit === 'false',
      rowEdits: req.query.rowEdits === 'true',
      grants: ports.grants,
      rows: async (data, record) => {
        const schema = await new FormProjection(input.log, input).buildEditSaveSchema(data, input.delivery.reusableFormDefinitions);
        return {
          editableRowPaths: editableFormRowPaths(schema),
          rowProofs: record ? loadedFormRowProofs(record.metadata, schema, ports.sign(record.redboxOid)) : {},
        };
      },
      figshare: async roles => !!user && ports.figshare(user, roles),
      contextVariables: record =>
        input.contextVariables.evaluateContextVariables(
          {
            user,
            session: req.session,
            headers: req.headers,
            param: name =>
              req.params[name] ?? (req.body && typeof req.body === 'object' ? Reflect.get(req.body, name) : undefined) ?? req.query[name],
            get: name => req.headers?.[name.toLowerCase() === 'referrer' ? 'referer' : name.toLowerCase()],
          },
          record
        ),
    });
    return jsonResult(
      safeApiVersion(req) === '2.0'
        ? { data: result.data, meta: result.meta, ...(result.prehydrate ? { prehydrate: result.prehydrate } : {}) }
        : result.data,
      200,
      { ...apiNoCacheHeaders, ...result.headers }
    );
  } catch (error) {
    if (error instanceof FormGrantStoreError || error instanceof GenerationError) {
      const branding = brand.name ?? requestString(req.params.branding);
      const translate = (key: string) => branding?.trim() ? input.translateFormError(branding, ports.language, key) : key;
      const status = error instanceof GenerationError ? error.status : 500;
      if (safeApiVersion(req) === '1.0')
        return referenceErrors(req, status, [{ title: error instanceof GenerationError ? error.code : error.message }]);
      const display = error instanceof GenerationError
        ? { code: error.code, detail: translate(String(error.toSafeJSON().messageKey)) }
        : { title: translate(error.message) };
      return referenceErrors(req, status, [display]);
    }
    if (error instanceof FormSaveInputError) return referenceErrors(req, 400, [{ detail: error.message }]);
    if (!(error instanceof FormDeliveryError)) throw error;
    if (error.code && safeApiVersion(req) === '2.0')
      return jsonResult({ errors: [{ code: error.code }], meta: {} }, error.status, apiNoCacheHeaders);
    return referenceErrors(req, error.code === 'view-error-no-permissions' ? 500 : error.status, [{ detail: error.message }]);
  }
}
