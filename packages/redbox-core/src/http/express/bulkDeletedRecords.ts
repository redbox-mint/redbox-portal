import type { Router } from 'express';
import { bulkDeletedRecordsRoute } from '../../api-routes/groups/deleted-records';
import { httpAction } from './middleware';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import type { RecordMutationHttpInput } from './recordMutations';
import { readAction } from './readActions';
import { bulk, type BulkInput } from '../actions/bulkDeletedRecords';
export { bulkDeletedRecordsRoute };

type Input = Pick<RecordMutationHttpInput, 'policies' | 'policyConfiguration'> & BulkInput & {
  csrf: Pick<RecordMutationHttpInput['csrf'], 'protect'>;
};

export function mountBulkDeletedRecords(router: Router, input: Input): void {
  const route = bulkDeletedRecordsRoute;
  const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
  router.post(route.path, ...policies, input.csrf.protect, httpAction((req, res) =>
    readAction(req, res, {}, facts => bulk(facts, input, !!req.is('application/json')))));
}
