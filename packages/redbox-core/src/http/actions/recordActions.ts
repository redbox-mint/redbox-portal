import { randomUUID } from 'node:crypto';
import { partyImportInput } from '../../api-routes/groups/party-import';
import { relatedMetadataSchema, relatedRefreshBodySchema } from '../../api-routes/groups/related-records';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { UserModel } from '../../model/storage/UserModel';
import type { CacheEntryRepository } from '../../persistence/cache/CacheEntryRepository';
import { relatedHttpCandidate, RelatedHttpError } from '../../related-records/http';
import { withinRelatedResolutionDeadline } from '../../related-records/resolver';
import { PARTY_CSV_MAX_BYTES, PartyImportError, partyImportHash, type Services } from '../../records/PartyImport';
import type { RecordsService } from '../../RecordsService';
import { userFromActor } from '../actors';
import { safeApiVersion as apiVersion } from '../apiResponses';
import { isRecord } from '../../api-routes/helpers';
import type { ApiRouteDefinition } from '../../api-routes/types';
import type { ReadFacts } from './readFacts';
import { jsonResult, referenceData, referenceErrors, type ReferenceResult } from './reference';

export const privateHeaders = { 'Cache-Control': 'private, no-store' };
export type RelatedInput = NonNullable<Parameters<typeof relatedHttpCandidate>[4]> & {
  records: Pick<RecordsService, 'getMeta' | 'hasViewAccess' | 'hasCreateAccess' | 'resolveRelatedMetadata'>;
};
export interface PartyInput {
  parties: Pick<Services.PartyImport, 'inspect' | 'preview' | 'apply'>;
  tickets: Pick<CacheEntryRepository, 'expirePreviews' | 'create' | 'consumePartyTicket'>;
  isAdmin(brand: BrandingModel, user: UserModel): boolean;
}
export interface PartyTicket { token: string; hash: string; expires: number }
export interface PartySession {
  read(): PartyTicket | undefined;
  store(ticket: PartyTicket): void;
  clear(): Promise<void>;
}
type Contract = Pick<ApiRouteDefinition, 'request'>;
export function relatedFailure(req: ReadFacts, status: number) {
  const detail = 'Related metadata could not be resolved.';
  return jsonResult(apiVersion(req) === '2.0' ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' },
    status, privateHeaders);
}
export async function related(req: ReadFacts, input: RelatedInput, route: Contract, browser: boolean): Promise<ReferenceResult> {
  const startedAt = Date.now();
  try {
    const { actor, brand } = req.context;
    if (!actor || (browser && !req.browserSession(actor))) throw new RelatedHttpError(403);
    if (browser && Buffer.byteLength(JSON.stringify(req.body ?? {})) > 65536) throw new RelatedHttpError(400);
    const validated = validateApiRouteRequest(req, route);
    if (!validated.valid) throw new RelatedHttpError(400);
    const context = {
      brand: Object.assign(new BrandingModel(), brand), user: userFromActor(actor),
      audience: browser ? 'browser' as const : 'api' as const,
    };
    const values = browser ? relatedRefreshBodySchema.parse(validated.body) : {
      oid: String(validated.params.oid), relations: String(validated.query.relations).split(',').map(id => id.trim()),
    };
    const { root, options } = await relatedHttpCandidate(values, context, input.records, startedAt, input);
    const relatedMetadata = relatedMetadataSchema.parse(await withinRelatedResolutionDeadline(() =>
      input.records.resolveRelatedMetadata(root, context, {
        relations: values.relations.map(relationId => ({ relationId })),
      }, options), startedAt));
    if (Object.values(relatedMetadata).some(entry => entry.issues.some(issue => issue.code === 'configuration-error')))
      throw new RelatedHttpError(500);
    const data = browser ? { relatedMetadata } : {
      redboxOid: root.redboxOid, metadata: root.metadata, relatedMetadata,
      metaMetadata: { type: String(root.metaMetadata.type), brandId: String(root.metaMetadata.brandId) },
    };
    return jsonResult(apiVersion(req) === '2.0' ? { data, meta: {} } : data, 200, privateHeaders);
  } catch (error) {
    return relatedFailure(req, error instanceof RelatedHttpError ? error.status : 500);
  }
}

export function partyFailure(req: ReadFacts, status: number, code: string) {
  return apiVersion(req) === '2.0' ? referenceErrors(req, status, [{ code }]) : jsonResult({ code }, status, privateHeaders);
}
// Shared by domain failures and the guarded response encoder on both hosts.
export function partyActionFailure(req: ReadFacts, error: unknown) {
  return error instanceof PartyImportError
    ? partyFailure(req, error.status, error.code)
    : partyFailure(req, 400, 'import-failed');
}
export function partyAccess(req: ReadFacts, input: Pick<PartyInput, 'isAdmin'>) {
  const { actor, brand: scope, portal } = req.context;
  const brand = Object.assign(new BrandingModel(), scope);
  if (!actor || !req.browserSession(actor)) return partyFailure(req, 403, 'forbidden');
  const user = userFromActor(actor);
  if (!input.isAdmin(brand, user)) return partyFailure(req, 403, 'forbidden');
  return { brand, user, portal };
}
export async function party(req: ReadFacts, input: PartyInput, route: Contract & { action: string },
  session: PartySession, json: boolean): Promise<ReferenceResult> {
  try {
    const access = partyAccess(req, input);
    if ('status' in access) return access;
    const { brand, user, portal } = access;
    if (!json || !isRecord(req.body)) throw new PartyImportError(400, 'invalid-input');
    if (typeof req.body.csv === 'string' && Buffer.byteLength(req.body.csv) > PARTY_CSV_MAX_BYTES)
      throw new PartyImportError(413, 'size-limit');
    // CSRF has already verified the optional transport field. Validate all other JSON keys verbatim.
    const payload = { ...req.body };
    delete payload._csrf;
    const validated = validateApiRouteRequest({ body: payload }, {
      ...route, request: { ...route.request, strictInput: true },
    });
    if (!validated.valid) throw new PartyImportError(400, 'invalid-input');
    const body = validated.body as { csv: string; mapping?: unknown; token?: string };
    if (route.action === 'inspect') return referenceData(req, await input.parties.inspect(body.csv));
    const request = partyImportInput.parse({ csv: body.csv, mapping: body.mapping });
    const hash = partyImportHash(request, String(brand.id), String(user.id));
    if (route.action === 'preview') {
      const data = await input.parties.preview(request.csv, request.mapping, brand, user);
      const token = randomUUID();
      const now = Date.now();
      await input.tickets.expirePreviews('party-import:', now - 900000);
      await input.tickets.create({ name: 'party-import:' + token, ts_added: now, data: { hash } });
      session.store({ token, hash, expires: now + 900000 });
      return referenceData(req, { ...data, token });
    }
    const ticket = session.read();
    if (route.action !== 'apply' || !ticket || ticket.expires <= Date.now() ||
      ticket.token !== body.token || ticket.hash !== hash || !await input.tickets.consumePartyTicket(ticket.token, hash))
      throw new PartyImportError(409, 'preview-required');
    await session.clear();
    return referenceData(req, await input.parties.apply(request.csv, request.mapping, brand, user, portal));
  } catch (error) {
    return partyActionFailure(req, error);
  }
}
