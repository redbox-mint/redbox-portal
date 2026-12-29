import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import {
  adminTranslationApiRoutes, translationTarget, translationDisplayNameBody, revertTranslationBody,
  translationImportBody, translationImportApplyBody, translationImportMaxBytes,
} from '../../api-routes/groups/admin-translation';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { I18nEntries, TranslationImportError } from '../../translations/I18nEntries';
import { browserSession } from './actors';
import { httpAction } from './action';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiNoCacheHeaders, denialResponses } from './responses';

export const translationAdminRoutes = adminTranslationApiRoutes;
const headers = { ...apiNoCacheHeaders, 'Cache-Control': 'private, no-store' };
const ordinary = express.json({ limit: '1mb', inflate: false });
const escapedImport = express.json({ limit: '5mb', inflate: false });
const imports = /^\/[^/]+\/[^/]+\/admin\/translation\/[^/]+\/[^/]+\/import\/(preview|apply)\/?$/i;

export function translationAdminRequest(req: Request): boolean {
  if (req.method === 'POST') return imports.test(req.path) ||
    /^\/[^/]+\/[^/]+\/admin\/translation\/[^/]+\/[^/]+\/(display-name|revert)\/?$/i.test(req.path);
  return (req.method === 'GET' || req.method === 'HEAD') &&
    /^\/[^/]+\/[^/]+\/admin\/translation\/(languages|[^/]+\/[^/]+\/(editor|export))\/?$/i.test(req.path);
}

function refuse(res: Response, status: number): void {
  const messages: Record<number, string> = {
    400: 'Invalid translation request', 403: 'Brand Admin permission required',
    404: 'Bundle or default key not found', 409: 'Preview is stale, preview again', 413: 'Translation request too large',
  };
  res.set(headers).status(status).json({ message: messages[status] ?? 'Unable to process translation request' });
}

export const translationAdminParser: RequestHandler = (req, res, next) => {
  if (!translationAdminRequest(req)) return next();
  res.set(headers);
  denialResponses.set(req, () => refuse(res, 403));
  if (req.headers.authorization !== undefined) return refuse(res, 403);
  if (req.method !== 'POST') return next();
  if (!req.is('application/json')) return refuse(res, 400);
  const parse = imports.test(req.path) ? escapedImport : ordinary;
  parse(req, res, error => {
    if (error) return refuse(res, error.status === 413 ? 413 : 400);
    next();
  });
};

export const translationAdminErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (!translationAdminRequest(req) || res.headersSent) return next(error);
  refuse(res, error instanceof URIError ? 400 : 500);
};

interface Inputs {
  entries: Pick<I18nEntries, 'languageSummaries' | 'editorEntries' | 'updateDisplayName' | 'revertEntry' |
    'previewImport' | 'applyImport' | 'exportBundle'>;
  importError: typeof TranslationImportError;
  adminId(id: string, name: string): string | undefined;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

export function mountTranslationAdmin(router: Router, input: Inputs) {
  const translationadmin: RequestHandler = (req, res, next) => {
    const { brand, portal, actor } = requestContext(req);
    const admin = brand.name && input.adminId(brand.id, brand.name);
    if (!admin || !actor || !browserSession(req, actor) || brand.name !== req.params.branding ||
        req.session.branding !== brand.name || req.session.portal !== portal || portal !== req.params.portal ||
        !actor.roles.some(role => role.brandId === brand.id && role.id === admin)) return refuse(res, 403);
    const rules = input.pathRules.getRulesFromPath(req.path, brand);
    if (!rules?.length || !(req.method === 'POST' ? input.pathRules.canWrite(rules, actor.roles, brand.name)
      : input.pathRules.canRead(rules, actor.roles, brand.name))) return refuse(res, 403);
    next();
  };
  const mandatory = ['nocache', 'brandingandportal', 'browseractor', 'translationadmin', 'checkauth'];
  for (const route of translationAdminRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))],
      { ...input.policies, translationadmin });
    // All seven declarations carry csrf. Browser downloads and safe reads do not submit tokens.
    router[route.method](route.path, ...chain, ...(route.method === 'post' && route.csrf ? [input.csrf.protect] : []),
      httpAction(async (req, res) => {
        const brand = Object.assign(new BrandingModel(), requestContext(req).brand);
        res.set(headers);
        if (route.action === 'languageSummaries') {
          res.json(await input.entries.languageSummaries(brand));
          return;
        }
        const target = translationTarget.safeParse(req.params);
        if (!target.success) return refuse(res, 400);
        const { locale, namespace } = target.data;
        let result: unknown;
        switch (route.action) {
          case 'editorEntries':
            result = await input.entries.editorEntries(brand, locale, namespace);
            break;
          case 'updateDisplayName': {
            const body = translationDisplayNameBody.safeParse(req.body);
            if (!body.success) return refuse(res, 400);
            result = await input.entries.updateDisplayName(brand, locale, namespace, body.data.displayName);
            break;
          }
          case 'revertEntry': {
            const body = revertTranslationBody.safeParse(req.body);
            if (!body.success) return refuse(res, 400);
            result = await input.entries.revertEntry(brand, locale, namespace, body.data.key);
            break;
          }
          case 'exportBundle': {
            const { overridesOnly } = req.query;
            if (Object.keys(req.query).some(key => key !== 'overridesOnly') ||
                (overridesOnly !== undefined && overridesOnly !== 'true' && overridesOnly !== 'false')) return refuse(res, 400);
            result = await input.entries.exportBundle(brand, locale, namespace, overridesOnly === 'true');
            if (result) res.set({ 'Content-Disposition': `attachment; filename="translations-${locale}-${namespace}.json"`,
              'X-Content-Type-Options': 'nosniff' });
            break;
          }
          case 'previewImport':
          case 'applyImport': {
            if (typeof req.body?.json === 'string' && Buffer.byteLength(req.body.json, 'utf8') > translationImportMaxBytes)
              return refuse(res, 413);
            const body = (route.action === 'applyImport' ? translationImportApplyBody : translationImportBody).safeParse(req.body);
            if (!body.success) return refuse(res, 400);
            const { json, keepUnknown } = body.data;
            try {
              result = 'previewToken' in body.data && typeof body.data.previewToken === 'string'
                ? await input.entries.applyImport(brand, locale, namespace, json, keepUnknown, body.data.previewToken)
                : await input.entries.previewImport(brand, locale, namespace, json, keepUnknown);
            } catch (error) {
              if (error instanceof input.importError && [400, 404, 409, 413].includes(error.status)) return refuse(res, error.status);
              return refuse(res, 500);
            }
            break;
          }
          default: return refuse(res, 500);
        }
        if (result == null) return refuse(res, 404);
        res.json(result);
      }));
  }
}
