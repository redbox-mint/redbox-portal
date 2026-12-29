import type { Router } from 'express';
import { bulkDeletedRecordsBody, bulkDeletedRecordsRoute } from '../../api-routes/groups/deleted-records';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { parsePublicRecordConcurrencyRequest } from '../../RecordHttpConcurrency';
import { createRecordSaveContext, normalizeRecordValidationRequestFacts, readSaveRequestId } from '../../RecordSaveResponse';
import type { RecordsService } from '../../RecordsService';
import { requireBrowserAdministrator, userFromActor } from './actors';
import { httpAction } from './middleware';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import type { RecordMutationHttpInput } from './recordMutations';
import { sendApiData, sendApiErrors } from './responses';

export { bulkDeletedRecordsRoute };

type Input = Pick<RecordMutationHttpInput, 'policies' | 'policyConfiguration'> & {
  csrf: Pick<RecordMutationHttpInput['csrf'], 'protect'>;
  records: Pick<RecordsService, 'getDeletedRecordMeta' | 'hasEditAccess' | 'restoreRecord' | 'destroyDeletedRecord'>;
};

export function mountBulkDeletedRecords(router: Router, input: Input): void {
  const route = bulkDeletedRecordsRoute;
  const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
  router.post(route.path, ...policies, input.csrf.protect, httpAction(async (req, res) => {
    const { actor, brand: snapshot, portal } = requestContext(req);
    if (!requireBrowserAdministrator(req, res, actor, snapshot.id)) return;
    const parsed = bulkDeletedRecordsBody.safeParse(req.is('application/json') ? req.body : undefined);
    if (!parsed.success) return sendApiErrors(req, res, 400, [{ detail: 'Invalid deleted record batch.' }]);
    const brand = Object.assign(new BrandingModel(), snapshot);
    const user = userFromActor(actor);
    const restore = parsed.data.action === 'restore';
    const results = [];
    for (const { oid, entityTag } of parsed.data.items) {
      try {
        const record = await input.records.getDeletedRecordMeta(oid, brand);
        if (!record || record.redboxOid !== oid || record.metaMetadata?.brandId !== brand.id ||
            !input.records.hasEditAccess(brand, user, user.roles.map(role => ({ ...role })), record)) {
          results.push({ oid, status: 'failed', reason: 'not-found-or-forbidden' });
          continue;
        }
        const match = parsePublicRecordConcurrencyRequest({ 'if-match': entityTag }, oid, { formBacked: false });
        if (!match.valid || !match.context.entityTagSupplied) {
          results.push({ oid, status: 'failed', reason: 'invalid-precondition' });
          continue;
        }
        const context = createRecordSaveContext({
          requestId: readSaveRequestId(req.headers), routeFamily: 'browser', portal,
          operation: restore ? 'restore' : 'purge', concurrency: match.context,
          validationRequestParameters: normalizeRecordValidationRequestFacts(req.params, req.query),
        });
        // The record service owns the lifecycle transition, CAS, hooks and audit.
        const result = restore
          ? await input.records.restoreRecord(oid, { ...user }, brand, context)
          : await input.records.destroyDeletedRecord(oid, { ...user }, brand, context);
        if (result.outcome === 'unknown') results.push({ oid, status: 'unknown', reason: 'outcome-unknown' });
        else if (result.wasPersisted()) results.push({ oid, status: 'succeeded', reason: 'completed' });
        else results.push({
          oid, status: 'failed',
          reason: result.problems?.some(problem => problem.kind === 'conflict') ? 'record-changed' : 'unsuccessful',
        });
      } catch {
        // A thrown operation may already have committed. Never retry it here.
        results.push({ oid, status: 'unknown', reason: 'outcome-unknown' });
      }
    }
    sendApiData(req, res, { results });
  }));
}
