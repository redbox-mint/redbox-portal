import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import type { EmailAdminContent, EmailAdminToken } from '@researchdatabox/sails-ng-common';
import type { portalEmailEditor, portalEmailPreview, portalEmailPreviewFrames, portalEmailSchema } from '../../application/portal/emailTemplates';
import type { PoliciesConfig } from '../../config/policies.config';
import { EMAIL_PREVIEW_CSP } from '../../integrations/EmailPreviewFrame';
import { mapEmailTemplateAdminError } from '../../integrations/EmailTemplateAdminError';
import { EmailTemplateError } from '../../integrations/EmailTemplates';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { httpAction } from './action';
import { browserSession, userFromActor } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { denialResponses } from './responses';

const base = '/:branding/:portal/app/email-templates';
export const emailTemplateRoutes = ([
  ['get', '/schema-targets', 'schemaTargets'],
  ['get', '/context-schema', 'contextSchema'],
  ['get', '/preview-frame/:token', 'previewFrame'],
  ['get', '/catalogue', 'catalogue'],
  ['get', '/templates/:templateId', 'editor'],
  ['put', '/templates/:templateId/draft', 'saveDraft'],
  ['delete', '/templates/:templateId/draft', 'discardDraft'],
  ['post', '/templates/:templateId/draft/from-default', 'fromDefault'],
  ['post', '/templates/:templateId/validate', 'validate'],
  ['post', '/templates/:templateId/preview', 'preview'],
  ['get', '/preview-records', 'searchRecords'],
  ['get', '/preview-records/:oid/context', 'recordContext'],
  ['post', '/templates/:templateId/publish', 'publish'],
  ['post', '/templates/:templateId/reset', 'reset'],
  ['get', '/templates/:templateId/history', 'history'],
  ['get', '/templates/:templateId/history/:version', 'historyVersion'],
  ['post', '/templates/:templateId/history/:version/restore', 'restore'],
] as const).map(([method, suffix, action]) => ({ method, path: base + suffix, controller: 'EmailTemplateAdminController', action }));

type AdminId = (id: string, name: string) => string | undefined;
interface Inputs {
  rootContext: string;
  adminId: AdminId;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
  editor: ReturnType<typeof portalEmailEditor>;
  preview: ReturnType<typeof portalEmailPreview>;
  frames: ReturnType<typeof portalEmailPreviewFrames>;
  schema: ReturnType<typeof portalEmailSchema>;
}

// ExpressHost mounts this router at the configured root. Only skip patterns use the full original path.
export function emailAdminRequest(req: Request): boolean {
  return /^\/[^/]+\/[^/]+\/app\/email-templates(?:\/|$)/i.test(req.path);
}

function frameRequest(req: Request) {
  return /^\/[^/]+\/[^/]+\/app\/email-templates\/preview-frame(?:\/|$)/i.test(req.path);
}

function headers(req: Request, res: Response) {
  res.set({ 'Cache-Control': 'no-store', Expires: '0', Pragma: 'no-cache' });
  if (frameRequest(req)) {
    res.set({ 'Content-Security-Policy': EMAIL_PREVIEW_CSP, 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer' });
    res.removeHeader('Content-Security-Policy-Report-Only');
  }
}

function failure(req: Request, res: Response, error: unknown) {
  if (res.headersSent || res.writableEnded) {
    res.destroy();
    return;
  }
  headers(req, res);
  const mapped = mapEmailTemplateAdminError(error);
  res.status(mapped.status).json(mapped.body);
}

function denied(req: Request, res: Response) {
  failure(req, res, new EmailTemplateError('FORBIDDEN', 'Access denied.'));
}

function segments(value: string) {
  return value.trim().split('?')[0].toLowerCase().replace(/\/+$/, '').split('/');
}

export function emailAdminParser(settings?: unknown): RequestHandler {
  const paths = settings && typeof settings === 'object' && Reflect.get(settings, 'skipPaths');
  const skip = paths && typeof paths === 'object'
    ? Object.values(paths).filter((value): value is string => typeof value === 'string')
        .map(value => segments(value).filter(Boolean)).filter(parts => parts.length)
    : [];
  const parse = express.json({ limit: 8388608, strict: true });
  return (req, res, next) => {
    if (!emailAdminRequest(req)) return next();
    headers(req, res);
    denialResponses.set(req, () => denied(req, res));
    const full = segments(req.originalUrl).slice(1);
    if (skip.some(pattern => pattern.length === full.length && pattern.every((part, i) =>
      part.startsWith(':') ? !!full[i] : full[i] === part))) return next();
    parse(req, res, error => {
      if (!error) return next();
      const limit = error.type === 'entity.too.large';
      res.status(limit ? 413 : 400).json({
        error: limit
          ? { code: 'LENGTH_LIMIT', message: 'Request body exceeds 8388608 bytes.' }
          : { code: 'INVALID_TEMPLATE', message: 'A valid JSON request body is required.' },
        diagnostics: [],
      });
    });
  };
}

export const emailAdminErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (!emailAdminRequest(req)) return next(error);
  const malformed = error instanceof URIError && Reflect.get(error, 'status') === 400;
  const frame = frameRequest(req);
  failure(req, res, malformed ? new EmailTemplateError(frame ? 'PREVIEW_FRAME_UNAVAILABLE' : 'INVALID_TEMPLATE', 'Invalid path.') : error);
};

export function emailAdminAccess(adminId: AdminId): RequestHandler {
  return (req, res, next) => {
    const { brand, portal, actor } = requestContext(req);
    if (!actor || !browserSession(req, actor) || !actor.id.trim() || !req.sessionID?.trim() || !brand.id?.trim() || !brand.name ||
        req.session.branding !== brand.name || brand.name !== req.params.branding || portal !== req.params.portal)
      return denied(req, res);
    const admin = adminId(brand.id, brand.name);
    if (!admin?.trim() || !actor.roles.some(role => role.brandId === brand.id && role.id === admin)) return denied(req, res);
    next();
  };
}

function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
    throw new EmailTemplateError('INVALID_TEMPLATE', 'A JSON request object is required.');
  return req.body;
}

function displayName(name: unknown, username: string): string {
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object') return [Reflect.get(name, 'givenName'), Reflect.get(name, 'familyName')]
    .filter(value => typeof value === 'string').join(' ');
  return username;
}

export function mountEmailTemplates(router: Router, input: Inputs) {
  const emailtemplateadmin = emailAdminAccess(input.adminId);
  const required = ['nocache', 'brandingandportal', 'browseractor', 'emailtemplateadmin', 'checkauth'];
  for (const route of emailTemplateRoutes) {
    const configured = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...required, ...configured.filter(name => !name || !required.includes(name))],
      { ...input.policies, emailtemplateadmin });
    if (route.method !== 'get') chain.push(input.csrf.protect);
    router[route.method](route.path, ...chain, httpAction(async (req, res) => {
      headers(req, res);
      const { actor, brand: snapshot, portal } = requestContext(req);
      if (!actor) return denied(req, res);
      const brand = Object.assign(new BrandingModel(), snapshot);
      const user = userFromActor(actor);
      const caller = { brand, user, portal };
      const request = { brand, portal, caller };
      const author = { id: actor.id, name: actor.displayName ?? displayName(actor.name, actor.username) };
      const id = brand.id;
      const template = String(req.params.templateId ?? '');
      const { editor, schema, preview, frames } = input;
      let result: unknown;
      switch (route.action) {
        case 'schemaTargets':
          result = await schema.schemaTargets(request);
          break;
        case 'contextSchema':
          result = await schema.contextSchema(request, req.query.recordType, req.query.stage, req.query.templateId);
          break;
        case 'previewFrame': {
          const html = frames.readEmailPreviewFrame(String(req.params.token), id, actor.id, req.sessionID);
          res.type('html').send(html);
          return;
        }
        case 'catalogue':
          result = { templates: await editor.catalogue(id) };
          break;
        case 'editor':
          result = await editor.getEditorState(id, template);
          break;
        case 'saveDraft': {
          const data = body(req);
          result = await editor.saveDraft(id, template, data.content as EmailAdminContent,
            data.expectedDraftRevision as number | null, author);
          break;
        }
        case 'discardDraft':
          result = await editor.discardDraft(id, template, body(req).expectedDraftRevision as number);
          break;
        case 'fromDefault':
          result = await editor.startDraftFromDefault(id, template, body(req).expectedDraftRevision as number | null, author);
          break;
        case 'validate': {
          const { blocking, diagnostics } = await schema.validate(request, template, () => body(req));
          if (blocking) {
            res.status(400).json({ error: { code: 'INVALID_TEMPLATE', message: 'Template validation failed.' }, diagnostics });
            return;
          }
          result = { diagnostics };
          break;
        }
        case 'preview': {
          const data = body(req);
          const rendered = await preview.preview(id, template, data.content as EmailAdminContent, data.context as string,
            data.source as 'default' | 'override' | undefined);
          if (rendered.diagnostics.length) {
            res.status(400).json({ error: { code: rendered.diagnostics[0].code, message: 'Template preview failed.' },
              diagnostics: rendered.diagnostics });
            return;
          }
          if (typeof rendered.html === 'string') {
            const token = frames.issueEmailPreviewFrame(id, actor.id, req.sessionID, rendered.html);
            const segments = [...input.rootContext.split('/'), brand.name, portal].filter(Boolean).map(encodeURIComponent);
            result = { ...rendered, frameUrl: '/' + segments.join('/') + '/app/email-templates/preview-frame/' + token };
          } else result = rendered;
          break;
        }
        case 'searchRecords':
          result = await preview.searchPreviewRecords(id, user, (req.query.q ?? '') as string,
            req.query.page === undefined ? 1 : Number(req.query.page));
          break;
        case 'recordContext':
          result = await preview.previewContextFromRecord(id, String(req.params.oid), user,
            typeof req.query.templateId === 'string' ? req.query.templateId : undefined);
          break;
        case 'publish': {
          const data = body(req);
          result = await editor.publish(id, template, data.expectedDraftRevision as number,
            data.expectedLiveToken as EmailAdminToken | null, author);
          break;
        }
        case 'reset':
          result = await editor.resetToDefault(id, template, body(req).expectedLiveToken as EmailAdminToken, author);
          break;
        case 'history':
          result = { versions: await editor.listHistory(id, template) };
          break;
        case 'historyVersion':
          result = await editor.getHistoryVersion(id, template, Number(req.params.version));
          break;
        case 'restore':
          result = await editor.restoreToDraft(id, template, Number(req.params.version),
            body(req).expectedDraftRevision as number | null, author);
          break;
      }
      res.json(result);
    }));
  }
  router.use((req, res, next) => {
    if (!emailAdminRequest(req)) return next();
    if (frameRequest(req)) return failure(req, res, new EmailTemplateError('PREVIEW_FRAME_UNAVAILABLE', 'Invalid frame.'));
    res.status(404).end();
  });
}
