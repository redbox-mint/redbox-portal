import {
  deliverForm,
  FormDeliveryError,
  type FormDeliveryInput as DomainFormDeliveryInput,
  type RouteFormSession,
} from '../../forms/FormDelivery.js';
import type { ContextVariables } from '../../forms/ContextVariables.js';
import { GenerationError } from '../../model/generation/errors.js';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import { UserModel } from '../../model/storage/UserModel.js';
import { requestString } from '../requestValues.js';
import { apiNoCacheHeaders, safeApiVersion } from '../apiResponses.js';
import { referenceErrors, jsonResult, type ReferenceRequest, type ReferenceResult } from './reference.js';
export interface FormDeliveryInput {
  readonly delivery: DomainFormDeliveryInput;
  readonly contextVariables: Pick<ContextVariables, 'evaluateContextVariables'>;
}
export async function getForm(
  input: FormDeliveryInput,
  req: ReferenceRequest,
  routeSession?: RouteFormSession
): Promise<ReferenceResult> {
  const { actor, brand } = req.context;
  for (const value of [
    req.query.edit,
    req.query.rowEdits,
    req.query.formName,
    req.query.targetStep,
    req.query.oid,
    req.query.generationRunId,
  ]) {
    if (value !== undefined && typeof value !== 'string') {
      return referenceErrors(req, 400, [{ detail: 'Invalid form parameter' }]);
    }
  }
  const user = actor
    ? Object.assign(new UserModel(), actor, { roles: actor.roles.map(role => ({ ...role })) })
    : undefined;
  try {
    const result = await deliverForm(input.delivery, {
      adminSessionRoles:
        actor?.id &&
        !req.headers?.authorization &&
        (req.session as { passport?: { user?: string } } | undefined)?.passport?.user === actor.id
          ? actor.roles.filter(role => role.brandId === brand.id).map(role => role.name ?? '')
          : undefined,
      brand: Object.assign(new BrandingModel(), brand),
      user,
      routeSession,
      portal: req.context.portal,
      generationRunId: requestString(req.query.generationRunId),
      recordType: requestString(req.params.name) ?? '',
      oid: requestString(req.params.oid ?? req.query.oid)?.trim() ?? null,
      edit: req.query.edit === 'true',
      rowEdits: req.query.rowEdits === 'true',
      formName: req.query.formName as string | undefined,
      targetStep: req.query.targetStep as string | undefined,
      contextVariables: record =>
        input.contextVariables.evaluateContextVariables(
          {
            user,
            session: req.session,
            headers: req.headers,
            param: name =>
              req.params[name] ?? (req.body as Record<string, unknown> | undefined)?.[name] ?? req.query[name],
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
    if (error instanceof GenerationError) {
      const safe = error.toSafeJSON();
      return safeApiVersion(req) === '2.0'
        ? referenceErrors(req, error.status, [{ code: error.code, detail: String(safe.messageKey) }])
        : jsonResult({ error: safe }, error.status, apiNoCacheHeaders);
    }
    if (!(error instanceof FormDeliveryError)) throw error;
    if (error.code && safeApiVersion(req) === '2.0')
      return jsonResult({ errors: [{ code: error.code }], meta: {} }, error.status, apiNoCacheHeaders);
    // API 1 clients still expect the historical form denial envelope and status.
    const status = error.code === 'view-error-no-permissions' ? 500 : error.status;
    return referenceErrors(req, status, [{ detail: error.message }]);
  }
}
