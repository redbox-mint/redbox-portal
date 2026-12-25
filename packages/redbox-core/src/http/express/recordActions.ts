import { randomUUID } from 'node:crypto';
import type { Services as Identity } from '../../identity/Users';
import type { Services as Roles } from '../../identity/Roles';
import type { RequestHandler, Router } from 'express';
import { partyImportApiRoutes, partyImportInput } from '../../api-routes/groups/party-import';
import { relatedRecordsApiRoutes, relatedMetadataSchema, relatedRefreshBodySchema } from '../../api-routes/groups/related-records';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PoliciesConfig } from '../../config/policies.config';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { UserModel } from '../../model/storage/UserModel';
import type { CacheEntryRepository } from '../../persistence/cache/CacheEntryRepository';
import { relatedHttpCandidate, RelatedHttpError } from '../../related-records/http';
import { withinRelatedResolutionDeadline } from '../../related-records/resolver';
import { PARTY_CSV_MAX_BYTES, PartyImportError, partyImportHash, type Services } from '../../records/PartyImport';
import type { RecordsService } from '../../RecordsService';
import { browserSession, userFromActor } from './actors';
import { httpAction } from './middleware';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiVersion, sendApiData, sendApiErrors } from './responses';

export const partyImportRoutes = partyImportApiRoutes;
export const relatedRoutes = relatedRecordsApiRoutes;

type Inputs = NonNullable<Parameters<typeof relatedHttpCandidate>[4]> & {
  records: Pick<RecordsService, 'getMeta' | 'hasViewAccess' | 'hasCreateAccess' | 'resolveRelatedMetadata'>;
  parties: Pick<Services.PartyImport, 'inspect' | 'preview' | 'apply'>;
  tickets: Pick<CacheEntryRepository, 'expirePreviews' | 'create' | 'consumePartyTicket'>;
  isAdmin(brand: BrandingModel, user: UserModel): boolean;
  csrf: { protect: RequestHandler };
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
};

export function partyAdministrator(
  roles: Pick<Roles.RoleOperations, 'getRoleByName'>,
  users: Pick<Identity.Users, 'hasRole'>
): Inputs['isAdmin'] {
  return (brand, user) => {
    const role = roles.getRoleByName(brand, 'Admin');
    if (!brand.id || !role?.id) return false;
    const membership = users.hasRole(user, role);
    return user.roles.some(item => item === membership && item.id === String(role.id) && item.branding?.id === brand.id);
  };
}

export function mountRecordActions(router: Router, input: Inputs): void {
  const privateResponse: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  };
  for (const route of relatedRoutes) {
    const browser = route.method === 'post';
    router[route.method](route.path, privateResponse,
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      ...(browser ? [input.csrf.protect] : []),
      httpAction(async (req, res) => {
        const startedAt = Date.now();
        res.set('Cache-Control', 'private, no-store');
        try {
          const { actor, brand } = requestContext(req);
          if (!actor || (browser && !browserSession(req, actor))) throw new RelatedHttpError(403);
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
          res.json(apiVersion(req) === '2.0' ? { data, meta: {} } : data);
        } catch (error) {
          const detail = 'Related metadata could not be resolved.';
          res.status(error instanceof RelatedHttpError ? error.status : 500)
            .json(apiVersion(req) === '2.0' ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' });
        }
      }));
  }
  for (const route of partyImportRoutes) {
    router.post(route.path, privateResponse, ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      input.csrf.protect, httpAction(async (req, res) => {
        try {
          const { actor, brand: scope, portal } = requestContext(req);
          const brand = Object.assign(new BrandingModel(), scope);
          if (!actor || !browserSession(req, actor))
            throw new PartyImportError(403, 'forbidden');
          const user = userFromActor(actor);
          if (!input.isAdmin(brand, user)) throw new PartyImportError(403, 'forbidden');
          if (!req.is('application/json') || !req.body || Array.isArray(req.body) || typeof req.body !== 'object')
            throw new PartyImportError(400, 'invalid-input');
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
          if (route.action === 'inspect') return sendApiData(req, res, await input.parties.inspect(body.csv));
          const request = partyImportInput.parse({ csv: body.csv, mapping: body.mapping });
          const hash = partyImportHash(request, String(brand.id), String(user.id));
          if (route.action === 'preview') {
            const data = await input.parties.preview(request.csv, request.mapping, brand, user);
            const token = randomUUID();
            const now = Date.now();
            await input.tickets.expirePreviews('party-import:', now - 900000);
            await input.tickets.create({ name: 'party-import:' + token, ts_added: now, data: { hash } });
            req.session.partyImport = { token, hash, expires: now + 900000 };
            return sendApiData(req, res, { ...data, token });
          }
          const ticket = req.session.partyImport;
          if (route.action !== 'apply' || !ticket || ticket.expires <= Date.now() ||
            ticket.token !== body.token || ticket.hash !== hash || !await input.tickets.consumePartyTicket(ticket.token, hash))
            throw new PartyImportError(409, 'preview-required');
          delete req.session.partyImport;
          await new Promise<void>((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
          sendApiData(req, res, await input.parties.apply(request.csv, request.mapping, brand, user, portal));
        } catch (error) {
          const status = error instanceof PartyImportError ? error.status : 400;
          const code = error instanceof PartyImportError ? error.code : 'import-failed';
          if (apiVersion(req) === '2.0') sendApiErrors(req, res, status, [{ code }]);
          else res.set('Cache-Control', 'private, no-store').status(status).json({ code });
        }
      }));
  }
}
