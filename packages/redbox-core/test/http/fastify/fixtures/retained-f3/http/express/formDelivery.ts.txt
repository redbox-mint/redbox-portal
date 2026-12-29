import { canShowFigshare, type PagesHttpInput } from './pages';
import { requestGrants, type RouteFormPorts } from './routeFormGrants';
import { FormProjection } from '../../forms/FormProjection';
import { editableFormRowPaths, loadedFormRowProofs, formRowSigner, FormSaveInputError } from '../../utilities/FormSaveMetadata';
import { hasBrandRole, type BrandRoleLookup } from '../../BrandRoleAuthorization';
import { GenerationError } from '../../model/generation';
import type { Router, RequestHandler, Request } from 'express';
import { deliverForm, FormDeliveryError, FormGrantStoreError, type FormDeliveryInput } from '../../forms/FormDelivery';
import type { ContextVariables } from '../../forms/ContextVariables';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { UserModel } from '../../model/storage/UserModel';
import type { PoliciesConfig } from '../../config/policies.config';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';
import { apiNoCacheHeaders, apiVersion, sendApiErrors, sendFormDisplayError } from './responses';
export const formDeliveryRoutes = ['/record/form/:name', '/record/form/:name/:oid'].map(path => ({
  method: 'get' as const,
  path: '/:branding/:portal' + path,
  controller: 'RecordController',
  action: 'getForm',
}));
export interface FormDeliveryHttpInput {
  translateFormError(brand: string, language: string | undefined, key: string): string;
  readonly routeForms?: RouteFormPorts;
  readonly calendarTimeZone?: string;
  readonly log: ConstructorParameters<typeof FormProjection>[0];
  readonly figshare?: Pick<PagesHttpInput, 'settings' | 'figshareAccess'> & { getRole: BrandRoleLookup };
  readonly delivery: FormDeliveryInput;
  generation?(req: Request, signal: AbortSignal): FormDeliveryInput['generation'];
  readonly contextVariables: Pick<ContextVariables, 'evaluateContextVariables'>;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
}
export function mountFormDeliveryRoutes(router: Router, input: FormDeliveryHttpInput): void {
  for (const route of formDeliveryRoutes) {
    const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
    router.get(
      route.path,
      ...policies,
      httpAction(async (req, res) => {
        const { actor, brand, portal } = requestContext(req);
        for (const value of [req.query.edit, req.query.formName, req.query.targetStep, req.query.oid, req.query.rowEdits, req.query.generationRunId]) {
          if (value !== undefined && typeof value !== 'string') {
            sendApiErrors(req, res, 400, [{ detail: 'Invalid form parameter' }]);
            return;
          }
        }
        const user = actor
          ? Object.assign(new UserModel(), actor, { roles: actor.roles.map(role => ({ ...role, branding: { id: role.brandId } })) })
          : undefined;
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (req.aborted || res.destroyed) return;
        req.once('aborted', abort);
        res.once('close', abort);
        try {
          const delivery = input.generation ? { ...input.delivery, generation: input.generation(req, controller.signal) } : input.delivery;
          const result = await deliverForm(delivery, {
            brand: Object.assign(new BrandingModel(), brand),
            user,
            recordType: String(req.params.name),
            oid:
              typeof (req.params.oid ?? req.query.oid) === 'string'
                ? String(req.params.oid ?? req.query.oid).trim()
                : null,
            edit: req.query.edit === 'true',
            formName: req.query.formName as string | undefined,
            targetStep: req.query.targetStep as string | undefined,
            portal,
            generationRunId: req.query.generationRunId as string | undefined,
            explicitGenerationView: req.query.edit === 'false',
            rowEdits: req.query.rowEdits === 'true',
            grants: requestGrants(req, input.routeForms),
            rows: async (data, record) => {
              const schema = await new FormProjection(input.log, input).buildEditSaveSchema(data, input.delivery.reusableFormDefinitions);
              return {
                editableRowPaths: editableFormRowPaths(schema),
                rowProofs: record ? loadedFormRowProofs(record.metadata, schema, formRowSigner(req, record.redboxOid)) : {},
              };
            },
            figshare: async roles => !!input.figshare && !!user &&
              await canShowFigshare(req, input.figshare) &&
              hasBrandRole(Object.assign(new BrandingModel(), brand), user, roles, input.figshare.getRole),
            contextVariables: record =>
              input.contextVariables.evaluateContextVariables(
                {
                  user,
                  session: req.session,
                  headers: req.headers,
                  param: name => req.params[name] ?? req.body?.[name] ?? req.query[name],
                  get: name => req.get(name),
                },
                record
              ),
          });
          if (controller.signal.aborted) return;
          res
            .set(apiNoCacheHeaders)
            .set(result.headers ?? {})
            .json(
              apiVersion(req) === '2.0'
                ? {
                    data: result.data,
                    meta: result.meta,
                    ...(result.prehydrate ? { prehydrate: result.prehydrate } : {}),
                  }
                : result.data
            );
        } catch (error) {
          if (controller.signal.aborted) return;
          const language = Reflect.get(req.session ?? {}, 'langCode');
          const branding = brand.name ?? (typeof req.params.branding === 'string' ? req.params.branding : undefined);
          const translate = (key: string) =>
            branding?.trim()
              ? input.translateFormError(branding, typeof language === 'string' ? language : undefined, key)
              : key;
          if (error instanceof FormGrantStoreError) {
            sendFormDisplayError(req, res, 500, { title: error.message }, translate);
            return;
          }
          if (error instanceof GenerationError) {
            sendFormDisplayError(req, res, error.status, {
              code: error.code,
              detail: String(error.toSafeJSON().messageKey),
            }, translate);
            return;
          }
          if (error instanceof FormSaveInputError) {
            sendApiErrors(req, res, 400, [{ detail: error.message }]);
            return;
          }
          if (!(error instanceof FormDeliveryError)) throw error;
          if (error.code && apiVersion(req) === '2.0')
            res
              .set(apiNoCacheHeaders)
              .status(error.status)
              .json({ errors: [{ code: error.code }], meta: {} });
          else sendApiErrors(req, res, error.code === 'view-error-no-permissions' ? 500 : error.status, [{ detail: error.message }]);
        } finally {
          req.off('aborted', abort);
          res.off('close', abort);
        }
      })
    );
  }
}
