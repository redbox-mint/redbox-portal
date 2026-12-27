import type { Router, RequestHandler } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import { httpAction } from './middleware';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import type { createHttpCsrf } from './csrf';
import { requestGrants } from './routeFormGrants';
import { formRowSigner } from '../../utilities/FormSaveMetadata';
import { mutate, recordMutationFailure, type RecordMutationInput } from '../actions/recordMutations';
import { readAction } from './readActions';
import { recordMutationRoutes } from '../mutationRoutes';
export { recordMutationRoutes };
export interface RecordMutationHttpInput extends RecordMutationInput {
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'protect' | 'apiProtect'>;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
}
export function mountRecordMutationRoutes(router: Router, input: RecordMutationHttpInput): void {
  const bindings = recordMutationRoutes.map(route => ({
    route,
    policies: bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
  }));
  for (const { route, policies } of bindings) {
    const browser = route.controller === 'RecordController';
    const action =
      ({ update: 'updateMeta', delete: 'deleteRecord', stepTo: 'transitionWorkflow' } as Record<string, string>)[
        route.action
      ] ?? route.action;
    router[route.method](
      route.path,
      ...policies,
      browser ? input.csrf.protect : input.csrf.apiProtect,
      httpAction((req, res) => readAction(
        req,
        res,
        {},
        facts => mutate(input, facts, 'request' in route ? route : {}, action, browser, {
          grants: () => requestGrants(req, input.routeForms),
          sign: oid => formRowSigner(req, oid),
        }),
        // The metadata save can commit before its response fails to serialize.
        !browser && action === 'updateMeta'
          ? (facts, error) => recordMutationFailure(input, facts, error)
          : undefined
      ))
    );
  }
}
