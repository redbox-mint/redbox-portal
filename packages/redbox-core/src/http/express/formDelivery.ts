import type { Request } from 'express';
import { canShowFigshare, type PagesHttpInput } from './pages';
import { requestGrants } from './routeFormGrants';
import { formRowSigner } from '../../utilities/FormSaveMetadata';
import { hasBrandRole, type BrandRoleLookup } from '../../BrandRoleAuthorization';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { requestString } from '../requestValues';
import type { RequestHandler, Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';
import { referenceRead } from './referenceReads';
import { formDeliveryRoutes as declarations } from '../referenceRoutes';
import * as actions from '../actions/formDelivery';
export const formDeliveryRoutes = declarations;
export interface FormDeliveryHttpInput extends actions.FormDeliveryInput {
  readonly figshare?: Pick<PagesHttpInput, 'settings' | 'figshareAccess'> & { getRole: BrandRoleLookup };
  generation?(req: Request, signal: AbortSignal): actions.FormDeliveryInput['delivery']['generation'];
  readonly policyConfiguration: PoliciesConfig;
  readonly policies: Readonly<Record<string, RequestHandler>>;
}
export function mountFormDeliveryRoutes(router: Router, input: FormDeliveryHttpInput): void {
  for (const route of formDeliveryRoutes) {
    router.get(
      route.path.replace(':key*', '*key'),
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      httpAction(async (req, res) => {
        if (req.aborted || res.destroyed) return;
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.once('aborted', abort);
        res.once('close', abort);
        try {
          await referenceRead(req, res, {}, facts => actions.getForm(input, facts, {
            grants: requestGrants(req, input.routeForms),
            language: requestString(Reflect.get(req.session ?? {}, 'langCode')),
            generation: input.generation && (() => input.generation?.(req, controller.signal)),
            sign: oid => formRowSigner(req, oid),
            figshare: async (user, roles) => !!input.figshare && await canShowFigshare(req, input.figshare) &&
              hasBrandRole(Object.assign(new BrandingModel(), facts.context.brand), user, roles, input.figshare.getRole),
          }), undefined, controller.signal);
        } finally {
          req.off('aborted', abort);
          res.off('close', abort);
        }
      })
    );
  }
}
