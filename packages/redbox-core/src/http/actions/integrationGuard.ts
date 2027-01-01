import { administratorRefusal } from '../actors.js';
import { referenceErrors, type ReferenceRequest, type ReferenceResult } from './reference.js';
/** The same retained actor/brand guard runs before validation and provider mapping. */
export function integrationAdministratorPrelude(request: ReferenceRequest): ReferenceResult | void {
  const { actor, brand } = request.context;
  const refusal = administratorRefusal(actor, brand.id);
  if (refusal) return referenceErrors(request, refusal.status, [{ detail: refusal.detail }]);
}
